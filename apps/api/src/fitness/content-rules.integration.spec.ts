import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectTestDatabase, type TestDatabase } from '../testing/database.js';
import {
  checkJsonbVersionSiblings,
  checkNoTruncateGrant,
  checkNoWriteGrantOnAppendOnlyTable,
  type ColumnRow,
  type GrantRow,
} from './content-rules.js';

/**
 * The two M3 gates that can only be answered by the database (§5: real
 * Postgres, never a mock).
 *
 *   F5     — every content JSONB column has a sibling `*_schema_version`
 *   F7/F40 — no TRUNCATE grant on a published-version table
 *
 * The SQL lives here and the judgment lives in `content-rules.ts`, so the same
 * rule that runs against the real catalogue is the one the unit spec runs
 * against a planted violation.
 */
let database: TestDatabase;

beforeAll(async () => {
  database = await connectTestDatabase();
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
});

afterAll(async () => {
  await database.revertMigrations();
  await database.close();
});

const PUBLISHED_VERSION_TABLES = [
  'item_version',
  'item_option',
  'item_numeric_spec',
  'item_taxonomy_tag',
  'item_provenance',
  'stimulus_version',
  'solution_version',
  'solution_step',
  'media_asset_version',
];

// M4-21's extension of M0-24's closed table list — not a second one.
const APPEND_ONLY_CONTENT_TABLES = [
  'content.review_decision',
  'content.review_candidate_shown',
  'content.review_escalation',
];
const UPDATE_ONLY_CONTENT_TABLES = ['content.review_assignment', 'assessment.anchor_pool_member'];
/** The assessment response log, the slots an attempt pinned and the exposure ledger: written once, never changed (M6-12, M6-18). */
/** Views that state a rule over stored facts: the application reads them and writes nothing (M7-36). */
const READ_ONLY_ASSESSMENT_VIEWS = ['assessment.solution_release'];
const APPEND_ONLY_ASSESSMENT_TABLES = ['assessment.response_event', 'assessment.attempt_slot', 'assessment.exposure_ledger_entry', 'assessment.attempt', 'assessment.slot_check'];
// `assessment.attempt` is here because its UPDATE is not a table-level grant any more: the application role holds UPDATE on the seven lifecycle
// columns only (M7-25), which the F40 column allow-list reads, so the table itself is SELECT and INSERT.

/**
 * Every schema the application owns, read from the catalogue rather than
 * listed. A list of schemas is a list somebody must remember to extend: `ai`
 * was the first schema added after the rule was written, and the rule did not
 * cover it until a person noticed. Anything that is not the database's own is
 * the application's.
 */
const SYSTEM_SCHEMAS = ['pg_catalog', 'information_schema', 'pg_toast', 'public'];

describe('F5 — every JSONB column in every application schema has a version sibling', () => {
  const catalogue = () =>
    database.pool.query<ColumnRow & { schema: string }>(
      `SELECT table_schema AS "schema", table_schema || '.' || table_name AS "table",
              column_name AS "column", data_type AS "dataType"
         FROM information_schema.columns
        WHERE table_schema <> ALL ($1) AND table_schema NOT LIKE 'pg\_%'`,
      [SYSTEM_SCHEMAS],
    );

  it('holds across every schema, over a catalogue that is not empty', async () => {
    const { rows } = await catalogue();
    const jsonbBySchema = new Map<string, number>();
    for (const row of rows.filter((candidate) => candidate.dataType === 'jsonb')) {
      jsonbBySchema.set(row.schema, (jsonbBySchema.get(row.schema) ?? 0) + 1);
    }

    // Each schema that holds a document is in the count, so a schema the query
    // silently stopped reaching would shrink this, not pass.
    expect(Object.fromEntries([...jsonbBySchema].sort())).toEqual({
      ai: 3,
      assessment: 3,
      content: 11,
      curriculum: 9,
      learning: 1,
      platform: 1,
      scoring: 2,
    });
    expect(checkJsonbVersionSiblings(rows)).toEqual([]);
  });

  // The instrument, on the same shape of data, in a schema that is not `ai` and
  // is not the first one the rule covered: dropping a real sibling makes the
  // check fire, so a green result is a fact about the schema rather than about
  // the query returning nothing.
  it('fires when a real sibling is taken away, in each schema in turn', async () => {
    const { rows } = await catalogue();
    const siblings: Readonly<Record<string, string>> = {
      'content.item_version.stem_body': 'stem_body_schema_version',
      'curriculum.exam_profile_version.timing_policy': 'timing_policy_schema_version',
      'platform.outbox_message.payload': 'payload_schema_version',
      'scoring.item_outcome.response_snapshot': 'response_snapshot_schema_version',
      'ai.generation_candidate.body': 'body_schema_version',
    };

    for (const [subject, sibling] of Object.entries(siblings)) {
      const [table, column] = [subject.slice(0, subject.lastIndexOf('.')), subject.slice(subject.lastIndexOf('.') + 1)];
      expect(rows.some((row) => row.table === table && row.column === column), subject).toBe(true);
      const weakened = rows.filter((row) => !(row.table === table && row.column === sibling));

      expect(checkJsonbVersionSiblings(weakened).map((violation) => violation.subject), subject).toEqual([subject]);
    }
  });
});

describe('F7/F40 — no TRUNCATE grant on a published-version table', () => {
  /**
   * The role the deployed application connects as. **It now exists on a
   * local instance** (M0-24, closes D9) — the migration creates it — so this
   * test is rewritten to assert the real thing rather than left recording an
   * absence that stopped being true. Leaving it asserting a falsehood would
   * be worse than having no test (DEC-M0-14 rule 3).
   */
  const APP_ROLE = 'questionbank_app';

  it('exists, locally, as the migration creates it', async () => {
    const { rows } = await database.pool.query<{ exists: boolean; canLogin: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS exists,
              (SELECT rolcanlogin FROM pg_roles WHERE rolname = $1) AS "canLogin"`,
      [APP_ROLE],
    );
    expect(rows[0]?.exists).toBe(true);
    // NOLOGIN locally — no password in source (F39); the deployed credential
    // is set out of band, from Secrets Manager, never by this migration.
    expect(rows[0]?.canLogin).toBe(false);
  });

  it('holds exactly the expected privilege set — SELECT/INSERT/UPDATE/DELETE on content/curriculum/scoring, SELECT/INSERT only on platform, ai and the assessment log', async () => {
    const { rows } = await database.pool.query<GrantRow & { schema: string }>(
      `SELECT table_schema AS "schema", table_name AS "table", privilege_type AS "privilege", grantee AS "grantee"
         FROM information_schema.role_table_grants
        WHERE grantee = $1 AND table_schema IN ('content', 'curriculum', 'scoring', 'platform', 'ai', 'assessment')`,
      [APP_ROLE],
    );

    expect(rows.length).toBeGreaterThan(0);

    const byTable = new Map<string, Set<string>>();
    for (const row of rows) {
      const key = `${row.schema}.${row.table}`;
      const set = byTable.get(key) ?? new Set<string>();
      set.add(row.privilege);
      byTable.set(key, set);
    }

    for (const [table, privileges] of byTable) {
      expect(privileges.has('TRUNCATE'), table).toBe(false);
      if (READ_ONLY_ASSESSMENT_VIEWS.includes(table)) {
        expect([...privileges], table).toEqual(['SELECT']);
      } else if (table === 'ai.generation_job') {
        // where a run's background work has got to: it moves from working to ready or failed, and nothing deletes it
        expect([...privileges].sort(), table).toEqual(['INSERT', 'SELECT', 'UPDATE']);
      } else if (
        table.startsWith('platform.') ||
        table.startsWith('ai.') ||
        APPEND_ONLY_CONTENT_TABLES.includes(table) ||
        APPEND_ONLY_ASSESSMENT_TABLES.includes(table)
      ) {
        expect([...privileges].sort(), table).toEqual(['INSERT', 'SELECT']);
      } else if (UPDATE_ONLY_CONTENT_TABLES.includes(table)) {
        // review_assignment (M4-21): claimed, released, reassigned and
        // escalated by design — UPDATE stays, but nothing legitimately
        // deletes one, so DELETE does not.
        expect([...privileges].sort(), table).toEqual(['INSERT', 'SELECT', 'UPDATE']);
      } else {
        expect(privileges.has('SELECT'), table).toBe(true);
        expect(privileges.has('INSERT'), table).toBe(true);
        expect(privileges.has('UPDATE'), table).toBe(true);
        expect(privileges.has('DELETE'), table).toBe(true);
      }
    }
  });

  it('finds no TRUNCATE held by the application role', async () => {
    const { rows } = await database.pool.query<GrantRow>(
      `SELECT table_name AS "table", privilege_type AS "privilege", grantee AS "grantee"
         FROM information_schema.role_table_grants
        WHERE table_schema = 'content' AND table_name = ANY($1)`,
      [PUBLISHED_VERSION_TABLES],
    );

    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.table)).size).toBe(PUBLISHED_VERSION_TABLES.length);
    expect(checkNoTruncateGrant(rows, [APP_ROLE])).toEqual([]);
  });

  // A real result about a role that now really exists (M0-24) — so the check
  // is also shown to fire on the same catalogue shape with the grant present,
  // the first time F7/F40 has ever fired against a real role rather than a
  // planted row alone.
  it('fires when the application role does hold TRUNCATE', () => {
    const violations = checkNoTruncateGrant(
      [
        { table: 'item_version', privilege: 'TRUNCATE', grantee: APP_ROLE },
        { table: 'item_version', privilege: 'UPDATE', grantee: APP_ROLE },
      ],
      [APP_ROLE],
    );
    expect(violations).toEqual([
      {
        rule: 'F7_WRITE_GRANT_ON_A_PUBLISHED_VERSION_TABLE',
        subject: 'item_version',
        detail: `${APP_ROLE} holds TRUNCATE`,
      },
    ]);
  });

  // UPDATE and DELETE are deliberately *kept*: a content version is editable
  // while a draft and frozen from publication, which is what the draft state is
  // for. The trigger holds INV-03 for rows; the grant is the control only for
  // TRUNCATE, which a row trigger cannot see (M3-20).
  it('does not object to the row privileges drafts need', () => {
    expect(
      checkNoTruncateGrant(
        [
          { table: 'item_version', privilege: 'UPDATE', grantee: APP_ROLE },
          { table: 'item_version', privilege: 'DELETE', grantee: APP_ROLE },
        ],
        [APP_ROLE],
      ),
    ).toEqual([]);
  });
});

describe('F40 — no UPDATE/DELETE/TRUNCATE on an append-only platform table', () => {
  const APP_ROLE = 'questionbank_app';

  it('finds none held on platform.audit_record, against the real catalogue', async () => {
    const { rows } = await database.pool.query<GrantRow>(
      `SELECT table_name AS "table", privilege_type AS "privilege", grantee AS "grantee"
         FROM information_schema.role_table_grants
        WHERE table_schema = 'platform' AND table_name = 'audit_record'`,
    );

    expect(rows.length).toBeGreaterThan(0);
    expect(checkNoWriteGrantOnAppendOnlyTable(rows, [APP_ROLE])).toEqual([]);
  });

  it('fires when the application role holds UPDATE on platform.audit_record', () => {
    const violations = checkNoWriteGrantOnAppendOnlyTable(
      [{ table: 'audit_record', privilege: 'UPDATE', grantee: APP_ROLE }],
      [APP_ROLE],
    );
    expect(violations).toEqual([
      { rule: 'F40_WRITE_GRANT_ON_AN_APPEND_ONLY_TABLE', subject: 'audit_record', detail: `${APP_ROLE} holds UPDATE` },
    ]);
  });
});

describe('review-table immutability & grants (M4-21, F7/F40)', () => {
  async function rejects(query: string, params: readonly unknown[] = []): Promise<string> {
    try {
      await database.pool.query(query, [...params]);
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error(`expected the database to refuse: ${query}`);
  }

  let uuidSeed = 0;
  function freshUuid(): string {
    uuidSeed += 1;
    return `00000000-0000-4000-d000-${uuidSeed.toString(16).padStart(12, '0')}`;
  }

  async function seedItemVersion(): Promise<{ itemId: string; itemVersionId: string }> {
    const itemId = freshUuid();
    const itemVersionId = freshUuid();
    await database.pool.query(
      `INSERT INTO content.item (item_id, item_type, lifecycle_state, authoring_subject) VALUES ($1, 'SINGLE_CORRECT_MCQ', 'in_review', 'physics')`,
      [itemId],
    );
    await database.pool.query(
      `INSERT INTO content.item_version
         (item_version_id, item_id, version_no, item_type, stem_body, stem_plain_text, difficulty_estimate,
          authored_by_kind, authored_by_id)
       VALUES ($1, $2, 1, 'SINGLE_CORRECT_MCQ', '{}'::jsonb, 's', 'moderate', 'human', $3)`,
      [itemVersionId, itemId, freshUuid()],
    );
    return { itemId, itemVersionId };
  }

  async function seedAssignment(): Promise<string> {
    const { itemId, itemVersionId } = await seedItemVersion();
    const assignmentId = freshUuid();
    await database.pool.query(
      `INSERT INTO content.review_assignment
         (assignment_id, item_id, item_version_id, subject, reviewer_kind, reviewer_id, kind, state,
          claimed_at, lease_expires_at)
       VALUES ($1, $2, $3, 'physics', 'human', $4, 'claimed', 'claimed', now(), now() + interval '1 hour')`,
      [assignmentId, itemId, itemVersionId, freshUuid()],
    );
    return assignmentId;
  }

  it('rejects UPDATE and DELETE on review_decision', async () => {
    const decisionId = freshUuid();
    await database.pool.query(
      `INSERT INTO content.review_decision (review_decision_id, owner_type, owner_version_id, reviewer_kind, reviewer_id, outcome, decided_at)
       VALUES ($1, 'item_version', $2, 'human', $3, 'approve', now())`,
      [decisionId, freshUuid(), freshUuid()],
    );
    expect(
      await rejects(`UPDATE content.review_decision SET outcome = 'reject' WHERE review_decision_id = $1`, [
        decisionId,
      ]),
    ).toContain('append_only');
    expect(
      await rejects(`DELETE FROM content.review_decision WHERE review_decision_id = $1`, [decisionId]),
    ).toContain('append_only');
  });

  it('rejects UPDATE and DELETE on review_candidate_shown', async () => {
    const decisionId = freshUuid();
    const candidateId = freshUuid();
    await database.pool.query(
      `INSERT INTO content.review_decision (review_decision_id, owner_type, owner_version_id, reviewer_kind, reviewer_id, outcome, decided_at)
       VALUES ($1, 'item_version', $2, 'human', $3, 'approve', now())`,
      [decisionId, freshUuid(), freshUuid()],
    );
    await database.pool.query(
      `INSERT INTO content.review_candidate_shown (review_decision_id, candidate_item_id) VALUES ($1, $2)`,
      [decisionId, candidateId],
    );
    expect(
      await rejects(
        `UPDATE content.review_candidate_shown SET candidate_item_id = $1 WHERE review_decision_id = $2`,
        [freshUuid(), decisionId],
      ),
    ).toContain('append_only');
    expect(
      await rejects(`DELETE FROM content.review_candidate_shown WHERE review_decision_id = $1`, [decisionId]),
    ).toContain('append_only');
  });

  it('rejects UPDATE and DELETE on review_escalation', async () => {
    const { itemId, itemVersionId } = await seedItemVersion();
    const escalationId = freshUuid();
    await database.pool.query(
      `INSERT INTO content.review_escalation (escalation_id, item_id, item_version_id, reason, escalated_at)
       VALUES ($1, $2, $3, 'aged_out', now())`,
      [escalationId, itemId, itemVersionId],
    );
    expect(
      await rejects(`UPDATE content.review_escalation SET reason = 'other' WHERE escalation_id = $1`, [
        escalationId,
      ]),
    ).toContain('append_only');
    expect(
      await rejects(`DELETE FROM content.review_escalation WHERE escalation_id = $1`, [escalationId]),
    ).toContain('append_only');
  });

  it('permits the state changes review_assignment’s own machine names', async () => {
    const assignmentId = await seedAssignment();
    await database.pool.query(
      `UPDATE content.review_assignment
          SET state = 'released', released_at = now(), aggregate_version = aggregate_version + 1
        WHERE assignment_id = $1`,
      [assignmentId],
    );
    const found = await database.pool.query<{ state: string }>(
      `SELECT state FROM content.review_assignment WHERE assignment_id = $1`,
      [assignmentId],
    );
    expect(found.rows[0]!.state).toBe('released');
  });

  it('rejects a review_assignment transition its machine does not name', async () => {
    // released -> claimed: never one of the machine's named transitions, and
    // unaffected by M4-27's lease-extension carve-out, which applies only to
    // claimed -> claimed.
    const assignmentId = await seedAssignment();
    await database.pool.query(
      `UPDATE content.review_assignment
          SET state = 'released', released_at = now(), aggregate_version = aggregate_version + 1
        WHERE assignment_id = $1`,
      [assignmentId],
    );
    expect(
      await rejects(
        `UPDATE content.review_assignment
            SET state = 'claimed', released_at = NULL, aggregate_version = aggregate_version + 1
          WHERE assignment_id = $1`,
        [assignmentId],
      ),
    ).toContain('transition_not_permitted');
  });

  /**
   * M4-27. `claimed -> claimed` is no longer an unconditionally-unnamed
   * transition — it is how a lease extension is written. But a
   * `claimed -> claimed` update that does not actually move the lease
   * forward is still refused, just with a more specific reason: the machine
   * distinguishes "not a transition at all" from "an extension that isn't
   * one," and this is the second.
   */
  it('rejects a claimed -> claimed update that does not extend the lease', async () => {
    const assignmentId = await seedAssignment();
    expect(
      await rejects(
        `UPDATE content.review_assignment SET aggregate_version = aggregate_version + 1 WHERE assignment_id = $1`,
        [assignmentId],
      ),
    ).toContain('lease_extension_must_move_forward');
  });

  it('permits a claimed -> claimed update that extends the lease forward, and only that', async () => {
    const assignmentId = await seedAssignment();
    await database.pool.query(
      `UPDATE content.review_assignment
          SET lease_expires_at = lease_expires_at + interval '1 hour', aggregate_version = aggregate_version + 1
        WHERE assignment_id = $1`,
      [assignmentId],
    );
    const found = await database.pool.query<{ state: string }>(
      `SELECT state FROM content.review_assignment WHERE assignment_id = $1`,
      [assignmentId],
    );
    expect(found.rows[0]!.state).toBe('claimed');
  });

  it('rejects a claimed -> claimed update that shortens the lease', async () => {
    const assignmentId = await seedAssignment();
    expect(
      await rejects(
        `UPDATE content.review_assignment
            SET lease_expires_at = lease_expires_at - interval '1 minute', aggregate_version = aggregate_version + 1
          WHERE assignment_id = $1`,
        [assignmentId],
      ),
    ).toContain('lease_extension_must_move_forward');
  });

  it('rejects a lease extension that also touches a column outside the state machine', async () => {
    const assignmentId = await seedAssignment();
    expect(
      await rejects(
        `UPDATE content.review_assignment
            SET lease_expires_at = lease_expires_at + interval '1 hour', subject = 'chemistry',
                aggregate_version = aggregate_version + 1
          WHERE assignment_id = $1`,
        [assignmentId],
      ),
    ).toContain('only_the_state_machine_may_change');
  });

  it('rejects a state transition that also moves the lease', async () => {
    const assignmentId = await seedAssignment();
    expect(
      await rejects(
        `UPDATE content.review_assignment
            SET state = 'released', released_at = now(), lease_expires_at = lease_expires_at + interval '1 hour',
                aggregate_version = aggregate_version + 1
          WHERE assignment_id = $1`,
        [assignmentId],
      ),
    ).toContain('only_the_state_machine_may_change');
  });

  it('rejects a review_assignment update that touches a column outside the state machine', async () => {
    const assignmentId = await seedAssignment();
    expect(
      await rejects(`UPDATE content.review_assignment SET subject = 'chemistry' WHERE assignment_id = $1`, [
        assignmentId,
      ]),
    ).toContain('only_the_state_machine_may_change');
  });

  it('never permits deleting a review_assignment', async () => {
    const assignmentId = await seedAssignment();
    expect(await rejects(`DELETE FROM content.review_assignment WHERE assignment_id = $1`, [assignmentId])).toContain(
      'is_never_deleted',
    );
  });

  it('a granted UPDATE inside a rolled-back transaction still makes the trigger fire', async () => {
    const decisionId = freshUuid();
    await database.pool.query(
      `INSERT INTO content.review_decision (review_decision_id, owner_type, owner_version_id, reviewer_kind, reviewer_id, outcome, decided_at)
       VALUES ($1, 'item_version', $2, 'human', $3, 'approve', now())`,
      [decisionId, freshUuid(), freshUuid()],
    );
    const client = await database.pool.connect();
    try {
      await client.query('BEGIN');
      await expect(
        client.query(`UPDATE content.review_decision SET outcome = 'reject' WHERE review_decision_id = $1`, [
          decisionId,
        ]),
      ).rejects.toThrow(/append_only/);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('the privilege set extended in this file holds no UPDATE/DELETE/TRUNCATE on the three append-only review tables', async () => {
    const { rows } = await database.pool.query<GrantRow>(
      `SELECT table_name AS "table", privilege_type AS "privilege", grantee AS "grantee"
         FROM information_schema.role_table_grants
        WHERE table_schema = 'content' AND grantee = 'questionbank_app'
          AND table_name IN ('review_decision', 'review_candidate_shown', 'review_escalation')`,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(checkNoWriteGrantOnAppendOnlyTable(rows, ['questionbank_app'])).toEqual([]);
  });
});
