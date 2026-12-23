import type { PrincipalRef } from '@questionbank/domain-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectTestDatabase, type TestDatabase } from '../../../testing/database.js';
import { expectError, expectValue } from '../../../testing/expect-result.js';
import { itemOption, singleCorrectSpec, textBody } from '../../../testing/content-fixtures.js';
import type { Result } from '../domain/result.js';
import type { ApplicationError } from './authorization.js';
import { PostgresItemRepository } from '../infrastructure/item.repository.js';
import { PostgresSolutionRepository } from '../infrastructure/solution.repository.js';
import { PostgresFingerprintRepository } from '../infrastructure/review/fingerprint.repository.js';
import {
  describeImportDuplicateCheck,
  parseImportBatch,
  type ImportBatchHeader,
  type ImportItemRecord,
} from './import/import-batch.js';
import { ImportItemBatchHandler, type ImportDependencies } from './handlers/import-handlers.js';
import { InMemoryAuditRecorder, InMemoryIdempotencyStore, type ApplicationContext, type Clock, type IdentifierFactory } from './ports.js';

/**
 * FR-TCH-11 and FR-QM-10 against a real database. The criteria that carry the
 * task are that one bad record never fails a batch, that every imported record
 * lands in `draft`, and that the report names what failed precisely enough to
 * fix it.
 */

let database: TestDatabase;
let items: PostgresItemRepository;
let solutions: PostgresSolutionRepository;
let fingerprints: PostgresFingerprintRepository;

beforeAll(async () => {
  database = await connectTestDatabase();
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
  items = new PostgresItemRepository(database.pool);
  solutions = new PostgresSolutionRepository(database.pool);
  fingerprints = new PostgresFingerprintRepository(database.pool);
});

afterAll(async () => {
  await database.revertMigrations();
  await database.close();
});

let uuidSeed = 0;
function freshUuid(): string {
  uuidSeed += 1;
  return `00000000-0000-4000-b200-${uuidSeed.toString(16).padStart(12, '0')}`;
}

const OPS_ID = freshUuid();
const CONCEPT_ID = freshUuid();
const TAXONOMY_ID = freshUuid();

const contentOps: PrincipalRef = { kind: 'human', id: OPS_ID, roleContext: ['content_ops'] };
const physicsAuthor: PrincipalRef = {
  kind: 'human',
  id: freshUuid(),
  roleContext: ['author', 'subject:physics'],
};
const chemistryAuthor: PrincipalRef = {
  kind: 'human',
  id: freshUuid(),
  roleContext: ['author', 'subject:chemistry'],
};

const as = (principal: PrincipalRef): ApplicationContext => ({ principal, correlationId: 'c' });
type Refusal = Result<unknown, ApplicationError>;

const NOW = new Date('2026-08-11T09:00:00.000Z');
const clock: Clock = { now: () => NOW };
const identifiers: IdentifierFactory = { next: () => freshUuid() };

function bench(): ImportDependencies & { readonly audit: InMemoryAuditRecorder } {
  return { items, solutions, fingerprints, idempotency: new InMemoryIdempotencyStore(), clock, identifiers, audit: new InMemoryAuditRecorder() };
}

function header(overrides: Partial<ImportBatchHeader> = {}): ImportBatchHeader {
  return {
    kind: 'batch_header',
    batchId: freshUuid(),
    source: 'JEE Main 2019 Paper 1',
    subject: 'physics',
    licensing: { status: 'owned' },
    ...overrides,
  };
}

function itemRecord(overrides: Partial<ImportItemRecord> = {}): ImportItemRecord {
  return {
    kind: 'item',
    recordId: `src-${uuidSeed}`,
    itemType: 'SINGLE_CORRECT_MCQ',
    stem: textBody('A block slides down a frictionless ramp. What is its acceleration?'),
    responseSpec: singleCorrectSpec(),
    taxonomyTags: [
      { conceptIdentityId: CONCEPT_ID, taxonomyVersionId: TAXONOMY_ID, weight: 1, isPrimary: true },
    ],
    difficultyEstimate: 'moderate',
    sourceYear: 2019,
    ...overrides,
  };
}

function batch(lines: readonly unknown[], batchHeader: ImportBatchHeader = header()): string {
  return [batchHeader, ...lines].map((line) => JSON.stringify(line)).join('\n');
}

describe('the batch header', () => {
  it('refuses a batch that declares no licensing (FR-QM-10 rule 2)', async () => {
    const { licensing: _dropped, ...withoutLicensing } = header();
    const refused = await new ImportItemBatchHandler(bench()).handle(
      { contents: batch([itemRecord()], withoutLicensing as ImportBatchHeader) },
      as(contentOps),
    );
    const error = expectError(refused);
    expect(error.code).toBe('LICENSING_UNDECLARED');
    expect(error.location).toBe('batch.header.licensing');
  });

  it('refuses a batch whose first line is not a header', async () => {
    const contents = [itemRecord(), itemRecord()].map((line) => JSON.stringify(line)).join('\n');
    expect(expectError(parseImportBatch(contents)).code).toBe('HEADER_MISSING');
  });

  it('refuses a batch whose first line is not JSON at all', () => {
    expect(expectError(parseImportBatch('not json\n{}')).code).toBe('HEADER_NOT_JSON');
  });

  it('refuses an empty batch', () => {
    expect(expectError(parseImportBatch('   \n\n')).code).toBe('BATCH_EMPTY');
  });

  it.each([
    ['batchId', 'BATCH_ID_MISSING'],
    ['source', 'SOURCE_MISSING'],
    ['subject', 'SUBJECT_MISSING'],
  ] as const)('refuses a header with no %s', (field, code) => {
    const incomplete = { ...header(), [field]: '   ' };
    expect(expectError(parseImportBatch(JSON.stringify(incomplete))).code).toBe(code);
  });

  it('refuses a header whose licensing is not an object', () => {
    expect(
      expectError(parseImportBatch(JSON.stringify({ ...header(), licensing: 'owned' }))).code,
    ).toBe('LICENSING_UNDECLARED');
  });

  // FR-QM-10's actors include Author, so the scope check is the one that has
  // to hold: a Chemistry author holds the role and still may not import a
  // Physics corpus (FR-TCH-01 rule 1).
  it('refuses a batch outside the principal’s subject scope', async () => {
    const refused = await new ImportItemBatchHandler(bench()).handle(
      { contents: batch([itemRecord()], header({ subject: 'physics' })) },
      as(chemistryAuthor),
    );
    expect(expectError(refused).code).toBe('OUT_OF_SUBJECT_SCOPE');
  });

  it('permits an author importing inside their own subject', async () => {
    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        { contents: batch([itemRecord()], header({ subject: 'physics' })) },
        as(physicsAuthor),
      ),
    );
    expect(report.imported).toHaveLength(1);
  });
});

describe('a mixed batch imports the valid and reports the invalid', () => {
  it('does not let one bad record fail the batch', async () => {
    const good = itemRecord({ recordId: 'good-1' });
    const alsoGood = itemRecord({ recordId: 'good-2' });
    const noTags = itemRecord({ recordId: 'bad-tags', taxonomyTags: [] });

    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        { contents: batch([good, noTags, alsoGood]) },
        as(contentOps),
      ),
    );

    expect(report.totalRecords).toBe(3);
    expect(report.imported.map((entry) => entry.recordId)).toEqual(['good-1', 'good-2']);
    expect(report.rejected.map((entry) => entry.recordId)).toEqual(['bad-tags']);

    // The records before *and after* the failure are both there — the batch is
    // transactional per record, not per file.
    for (const entry of report.imported) {
      const stored = expectValue(await items.findById(entry.itemId));
      expect(stored.lifecycleState).toBe('draft');
    }
  });

  it('names the line, the record, the code and the location of each rejection', async () => {
    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        { contents: batch([itemRecord({ recordId: 'bad', taxonomyTags: [] })]) },
        as(contentOps),
      ),
    );

    expect(report.rejected[0]).toMatchObject({
      lineNumber: 2,
      recordId: 'bad',
      code: 'TAGS_REQUIRED',
    });
    expect(report.rejected[0]!.location).toContain('taxonomyTags');
  });

  it('reports a line that is not JSON without reading the rest of the file differently', async () => {
    const contents = [
      JSON.stringify(header()),
      '{ this is not json',
      JSON.stringify(itemRecord({ recordId: 'after-the-garbage' })),
    ].join('\n');

    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle({ contents }, as(contentOps)),
    );
    expect(report.rejected[0]).toMatchObject({ lineNumber: 2, code: 'RECORD_NOT_JSON' });
    expect(report.imported.map((entry) => entry.recordId)).toEqual(['after-the-garbage']);
  });

  it('reports a record of an unknown kind, a record with no id, and a record missing fields', async () => {
    const contents = [
      JSON.stringify(header()),
      JSON.stringify({ kind: 'stimulus', recordId: 'wrong-kind' }),
      JSON.stringify({ kind: 'stimulus' }),
      JSON.stringify({ kind: 'item' }),
      JSON.stringify({ kind: 'item', recordId: 'sparse' }),
    ].join('\n');

    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle({ contents }, as(contentOps)),
    );
    expect(report.rejected.map((entry) => entry.code)).toEqual([
      'RECORD_KIND_UNKNOWN',
      'RECORD_KIND_UNKNOWN',
      'RECORD_ID_MISSING',
      'RECORD_FIELD_MISSING',
    ]);
    // A record of an unknown kind may not even name itself.
    expect(report.rejected[1]!.recordId).toBe('');
    expect(report.rejected[3]!.message).toContain('itemType');
    // A line that never parsed has no location inside it to point at.
    expect(report.rejected[0]!.location).toBeUndefined();
  });

  it.each([
    ['a duplicate option id', { responseSpec: singleCorrectSpec({ options: [itemOption('a', 1), itemOption('a', 2)] }) }, 'OPTION_ID_DUPLICATE'],
    ['an unknown item type', { itemType: 'ESSAY' as never }, 'ITEM_TYPE_MISMATCH'],
    ['a correct option nobody defined', { responseSpec: singleCorrectSpec({ correctOptionId: 'z' }) }, 'CORRECT_OPTION_UNKNOWN'],
    ['a difficulty band outside the vocabulary', { difficultyEstimate: 'impossible' as never }, 'DIFFICULTY_BAND_UNKNOWN'],
  ])('rejects %s with the domain’s own code', async (_name, overrides, code) => {
    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        { contents: batch([itemRecord({ recordId: 'bad', ...overrides })]) },
        as(contentOps),
      ),
    );
    expect(report.rejected[0]!.code).toBe(code);
    expect(report.imported).toHaveLength(0);
  });

  it('rejects a record whose own licensing is incomplete rather than inheriting past it', async () => {
    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        {
          contents: batch([
            itemRecord({ recordId: 'bad-licence', licensing: { status: 'licensed' } }),
          ]),
        },
        as(contentOps),
      ),
    );
    expect(report.rejected[0]!.code).toBe('LICENSE_REF_REQUIRED');
  });
});

describe('governance is not bypassed (FR-TCH-11 rule 1)', () => {
  it('lands every imported record in draft', async () => {
    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        { contents: batch([itemRecord(), itemRecord(), itemRecord()]) },
        as(contentOps),
      ),
    );

    expect(report.imported).toHaveLength(3);
    for (const entry of report.imported) {
      const stored = expectValue(await items.findById(entry.itemId));
      expect(stored.lifecycleState).toBe('draft');
      expect(stored.currentPublishedVersionId).toBeUndefined();
      expect(stored.versions).toHaveLength(1);
    }
  });

  // The state is not checked; it is unreachable. `createItem` starts at draft
  // and this handler calls no transition at all.
  it('has no transition to call — asserted over the handler’s own source', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const source = readFileSync(
      fileURLToPath(new URL('./handlers/import-handlers.ts', import.meta.url)),
      'utf8',
    );
    expect(source).not.toMatch(/\btransitionItem\b|\bpublishVersion\b/u);
  });

  it('carries provenance naming the batch and the source (rule 3)', async () => {
    const batchHeader = header({ source: 'NEET 2021 Paper' });
    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        { contents: batch([itemRecord({ sourceYear: 2021 })], batchHeader) },
        as(contentOps),
      ),
    );

    const stored = expectValue(await items.findById(report.imported[0]!.itemId));
    expect(stored.versions[0]!.provenance).toMatchObject({
      sourceType: 'previous_year',
      sourceExam: 'NEET 2021 Paper',
      sourceYear: 2021,
      importBatchId: batchHeader.batchId,
    });
  });

  it('inherits the batch licensing where a record states none', async () => {
    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        {
          contents: batch(
            [itemRecord()],
            header({ licensing: { status: 'licensed', licenseRef: 'NTA-2019', attribution: 'NTA' } }),
          ),
        },
        as(contentOps),
      ),
    );

    const stored = expectValue(await items.findById(report.imported[0]!.itemId));
    expect(stored.versions[0]!.licensing).toMatchObject({
      status: 'licensed',
      licenseRef: 'NTA-2019',
      attribution: 'NTA',
    });
  });

  it('lets a record override the batch declaration', async () => {
    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        { contents: batch([itemRecord({ licensing: { status: 'public_domain' } })]) },
        as(contentOps),
      ),
    );
    const stored = expectValue(await items.findById(report.imported[0]!.itemId));
    expect(stored.versions[0]!.licensing.status).toBe('public_domain');
  });
});

describe('the duplicate check the report does not claim to have run (DEC-7)', () => {
  it('reports deferred, and says so in words', async () => {
    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        { contents: batch([itemRecord()]) },
        as(contentOps),
      ),
    );
    expect(report.duplicateCheckState).toBe('deferred');
    expect(describeImportDuplicateCheck()).toContain('has not run');
    // The wording matters as much as the flag: a report saying "no duplicates
    // found" when the check never ran is a claim a reviewer acts on.
    expect(describeImportDuplicateCheck()).not.toMatch(/none|no duplicates/iu);
  });
});

describe('the import is audited and gated', () => {
  it('writes one audit record naming the batch and the outcome', async () => {
    const deps = bench();
    const batchHeader = header();
    const report = expectValue(
      await new ImportItemBatchHandler(deps).handle(
        { contents: batch([itemRecord(), itemRecord({ recordId: 'bad', taxonomyTags: [] })], batchHeader) },
        as(contentOps),
      ),
    );

    expect(deps.audit.entriesFor(batchHeader.batchId)).toHaveLength(1);
    expect(deps.audit.entries[0]!.justification).toBe(
      `${report.imported.length} imported, ${report.rejected.length} rejected from ${batchHeader.source}`,
    );
  });

  it('refuses a principal holding no authoring role', async () => {
    const refusals: readonly Refusal[] = [
      await new ImportItemBatchHandler(bench()).handle(
        { contents: batch([itemRecord()]) },
        as({ kind: 'human', id: freshUuid(), roleContext: ['learner'] }),
      ),
      await new ImportItemBatchHandler(bench()).handle(
        { contents: batch([itemRecord()]) },
        as({ kind: 'human', id: freshUuid(), roleContext: ['reviewer'] }),
      ),
    ];
    for (const refused of refusals) {
      expect(expectError(refused).code).toBe('NOT_PERMITTED');
    }
  });
});

describe('a record the database refuses is reported, not lost silently', () => {
  it('rejects a record whose tag identifiers are not storable', async () => {
    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        {
          contents: batch([
            itemRecord({
              recordId: 'unstorable',
              taxonomyTags: [
                { conceptIdentityId: 'not-a-uuid', taxonomyVersionId: 'also-not', weight: 1, isPrimary: true },
              ],
            }),
            itemRecord({ recordId: 'fine' }),
          ]),
        },
        as(contentOps),
      ),
    );

    expect(report.rejected[0]).toMatchObject({ recordId: 'unstorable', code: 'PERSISTENCE_REJECTED' });
    // And the record after it still landed.
    expect(report.imported.map((entry) => entry.recordId)).toEqual(['fine']);
  });
});

/**
 * DEC-7's own rule: **import cannot create a draft the editor would refuse.**
 * The parser turns bytes into records and asserts nothing about their shape,
 * so every authored body goes back through `createContentBody` — without which
 * a JSON document could carry an equation with a blank `textAlternative`,
 * which the editor refuses and ACC-02 forbids. Found by M3-45's corpus, where
 * exactly that record imported cleanly.
 */
describe('every authored body is reconstructed through the domain constructor', () => {
  async function importOne(record: unknown) {
    return expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        { contents: batch([record]) },
        as(contentOps),
      ),
    );
  }

  it('refuses notation with no authored alternative', async () => {
    const report = await importOne({
      ...itemRecord({ recordId: 'blank-alternative' }),
      stem: { schemaVersion: 1, blocks: [{ kind: 'MATH_BLOCK', latex: 'F = ma', textAlternative: '' }] },
    });

    expect(report.imported).toHaveLength(0);
    expect(report.rejected[0]?.code).toBe('TEXT_ALTERNATIVE_REQUIRED');
  });

  it('refuses a stem that is not a document at all', async () => {
    const report = await importOne({ ...itemRecord({ recordId: 'stem-not-a-body' }), stem: 5 });

    expect(report.rejected[0]?.code).toBe('CONTENT_BODY_INVALID');
    expect(report.rejected[0]?.location).toBe('version.stem');
  });

  // An option body is a `ContentBody` too — an option routinely *is* an
  // equation (M3-07), so the same reconstruction has to reach inside the spec.
  it('refuses an option body that is not a document', async () => {
    const report = await importOne({
      ...itemRecord({ recordId: 'option-not-a-body' }),
      responseSpec: {
        itemType: 'SINGLE_CORRECT_MCQ',
        options: [
          itemOption('a', 1),
          { optionId: 'b', ordinal: 2, body: 'just a string' },
        ],
        correctOptionId: 'a',
      },
    });

    expect(report.rejected[0]?.code).toBe('CONTENT_BODY_INVALID');
    expect(report.rejected[0]?.location).toBe('version.responseSpec.options[1].body');
  });

  it('refuses an option body carrying rendered markup, exactly as the editor would', async () => {
    const report = await importOne({
      ...itemRecord({ recordId: 'markup-in-an-option' }),
      responseSpec: {
        itemType: 'SINGLE_CORRECT_MCQ',
        options: [
          itemOption('a', 1),
          {
            optionId: 'b',
            ordinal: 2,
            body: {
              schemaVersion: 1,
              blocks: [
                { kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value: 'x<sup>2</sup>', marks: [] }] },
              ],
            },
          },
        ],
        correctOptionId: 'a',
      },
    });

    expect(report.imported).toHaveLength(0);
    expect(report.rejected).toHaveLength(1);
  });

  it('accepts a well-formed body, so the reconstruction is not refusing everything', async () => {
    const report = await importOne(itemRecord({ recordId: 'well-formed' }));
    expect(report.imported).toHaveLength(1);
    expect(report.rejected.map((one) => one.message)).toEqual([]);
  });
});

describe('the shapes a record may or may not carry', () => {
  // The path exists to migrate previous-year corpora, so a record that does
  // not name its year is rejected rather than imported with the year missing —
  // an item nobody can attribute to a paper is one nobody can defend.
  it('rejects a record that does not name its source year', async () => {
    const { sourceYear: _dropped, ...bare } = itemRecord({ recordId: 'bare' });
    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle({ contents: batch([bare]) }, as(contentOps)),
    );
    expect(report.imported).toHaveLength(0);
    expect(report.rejected[0]).toMatchObject({ recordId: 'bare', code: 'SOURCE_YEAR_REQUIRED' });
  });

  it('imports a record with a year and no session', async () => {
    const { sourceSession: _none, ...withoutSession } = itemRecord({ recordId: 'no-session' });
    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        { contents: batch([withoutSession]) },
        as(contentOps),
      ),
    );
    const stored = expectValue(await items.findById(report.imported[0]!.itemId));
    expect(stored.versions[0]!.provenance).not.toHaveProperty('sourceSession');
  });

  it('carries a session and an exam the record states for itself', async () => {
    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        {
          contents: batch([
            itemRecord({ recordId: 'sessioned', sourceExam: 'JEE Advanced', sourceSession: 'Shift 2' }),
          ]),
        },
        as(contentOps),
      ),
    );
    const stored = expectValue(await items.findById(report.imported[0]!.itemId));
    expect(stored.versions[0]!.provenance).toMatchObject({
      sourceExam: 'JEE Advanced',
      sourceSession: 'Shift 2',
    });
  });

  it('pins a stimulus version a record names', async () => {
    const stimulusVersionId = freshUuid();
    await database.pool.query(
      `INSERT INTO content.stimulus (stimulus_id, stimulus_type) VALUES ($1, 'passage')`,
      [stimulusVersionId],
    );
    await database.pool.query(
      `INSERT INTO content.stimulus_version
         (stimulus_version_id, stimulus_id, version_no, body, body_plain_text,
          authored_by_kind, authored_by_id)
       VALUES ($1, $1, 1, '{"schemaVersion":1,"blocks":[]}'::jsonb, 'a passage', 'human', $2)`,
      [stimulusVersionId, OPS_ID],
    );

    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle(
        { contents: batch([itemRecord({ recordId: 'linked', stimulusVersionRef: stimulusVersionId })]) },
        as(contentOps),
      ),
    );
    const stored = expectValue(await items.findById(report.imported[0]!.itemId));
    expect(stored.versions[0]!.stimulusVersionRef).toBe(stimulusVersionId);
  });

  it('reports a line that parses as JSON but is not an object', async () => {
    const contents = [JSON.stringify(header()), '[1, 2, 3]'].join('\n');
    const report = expectValue(
      await new ImportItemBatchHandler(bench()).handle({ contents }, as(contentOps)),
    );
    expect(report.rejected[0]).toMatchObject({ code: 'RECORD_NOT_JSON' });
  });
});

describe('an author\'s own questions, with their solutions (the Studio\'s upload)', () => {
  const solutionFor = (optionId = 'b') => ({ finalAnswerAssertion: { kind: 'OPTION', optionId }, steps: [{ ordinal: 1, body: textBody('Use v = gt.'), conceptRefs: [] }] });
  const own = (overrides: Partial<ImportItemRecord> = {}): ImportItemRecord => itemRecord({ solution: solutionFor() as never, sourceYear: undefined as never, ...overrides });
  const ownHeader = (overrides: Partial<ImportBatchHeader> = {}): ImportBatchHeader => header({ origin: 'authored', source: 'My own questions', ...overrides });
  const stemOf = (text: string) => ({ stem: textBody(text) });

  it('keeps each question as the author\'s own draft with its solution, the batch named in its provenance, and one audit row for the batch', async () => {
    const deps = bench();
    const mine = ownHeader();
    const report = expectValue(await new ImportItemBatchHandler(deps).handle({ contents: batch([own({ recordId: 'row-2', ...stemOf('First own question about a ramp?') }), own({ recordId: 'row-3', ...stemOf('Second own question about a lift?') })], mine) }, as(physicsAuthor)));
    expect(report.imported.map((one) => one.recordId)).toEqual(['row-2', 'row-3']);
    expect(report.duplicateCheckState).toBe('checked');
    const kept = expectValue(await items.findById(report.imported[0]!.itemId));
    expect(kept).toMatchObject({ lifecycleState: 'draft', authoringSubject: 'physics' });
    expect(kept.versions[0]!.authoredBy.id).toBe(physicsAuthor.id);
    expect(kept.versions[0]!.provenance).toMatchObject({ sourceType: 'original', importBatchId: mine.batchId });
    const solved = await database.pool.query(`SELECT count(*)::int AS n FROM content.solution WHERE item_id = $1`, [kept.itemId]);
    expect(solved.rows[0].n).toBe(1);
    expect(deps.audit.entries.filter((entry) => entry.action === 'ImportItemBatch')).toHaveLength(1);
  });

  it('records licensed work as licensed, with the licence the batch declared', async () => {
    const mine = ownHeader({ licensing: { status: 'licensed', licenseRef: 'Publisher letter 2026', attribution: 'Pearson Education' } as never });
    const report = expectValue(await new ImportItemBatchHandler(bench()).handle({ contents: batch([own({ recordId: 'l-1', ...stemOf('A licensed question about heat?') })], mine) }, as(physicsAuthor)));
    expect(report.rejected.map((one) => one.message)).toEqual([]);
    const kept = expectValue(await items.findById(report.imported[0]!.itemId));
    expect(kept.versions[0]!.provenance).toMatchObject({ sourceType: 'licensed', authorRef: 'Pearson Education' });
    expect(kept.versions[0]!.licensing).toMatchObject({ status: 'licensed' });
  });

  it('leaves out a question the bank already holds, says which and whether it came from this batch, and adds it only when told to', async () => {
    const mine = ownHeader();
    const record = own({ recordId: 'once', ...stemOf('A question that is uploaded twice about optics?') });
    const first = expectValue(await new ImportItemBatchHandler(bench()).handle({ contents: batch([record], mine) }, as(physicsAuthor)));
    expect(first.imported).toHaveLength(1);
    const again = expectValue(await new ImportItemBatchHandler(bench()).handle({ contents: batch([record], mine) }, as(physicsAuthor)));
    expect(again.imported).toEqual([]);
    expect(again.alreadyInBank).toEqual([{ lineNumber: 2, recordId: 'once', itemId: first.imported[0]!.itemId, inThisBatch: true }]);
    const elsewhere = expectValue(await new ImportItemBatchHandler(bench()).handle({ contents: batch([record], ownHeader()) }, as(physicsAuthor)));
    expect(elsewhere.alreadyInBank[0]).toMatchObject({ inThisBatch: false });
    const chosen = expectValue(await new ImportItemBatchHandler(bench()).handle({ contents: batch([{ ...record, allowCopy: true }], ownHeader()) }, as(physicsAuthor)));
    expect(chosen.imported).toHaveLength(1);
  });

  it('refuses a solution that disagrees with the key, and takes its question with it so that no half stays behind', async () => {
    const wrongHeader = ownHeader();
    const report = expectValue(await new ImportItemBatchHandler(bench()).handle({ contents: batch([own({ recordId: 'wrong', ...stemOf('A question whose solution says another answer?'), solution: solutionFor('c') as never })], wrongHeader) }, as(physicsAuthor)));
    expect(report.imported).toEqual([]);
    expect(report.rejected[0]).toMatchObject({ recordId: 'wrong' });
    const left = await database.pool.query(`SELECT count(*)::int AS n FROM content.item i JOIN content.item_version v ON v.item_id = i.item_id JOIN content.item_provenance p ON p.item_version_id = v.item_version_id WHERE i.deleted_at IS NULL AND p.import_batch_id = $1`, [wrongHeader.batchId]);
    expect(left.rows[0].n).toBe(0);
  });

  it('judges each row on its own: a bad row does not stop the good ones', async () => {
    const report = expectValue(await new ImportItemBatchHandler(bench()).handle({ contents: batch([own({ recordId: 'ok-1', ...stemOf('An independent first row about waves?') }), own({ recordId: 'bad', ...stemOf('An independent bad row?'), taxonomyTags: [] }), own({ recordId: 'ok-2', ...stemOf('An independent third row about sound?') })], ownHeader()) }, as(physicsAuthor)));
    expect(report.imported.map((one) => one.recordId)).toEqual(['ok-1', 'ok-2']);
    expect(report.rejected.map((one) => one.recordId)).toEqual(['bad']);
  });

  it('checks a batch exactly as it would keep it, and keeps nothing and writes no audit row', async () => {
    const deps = bench();
    const held = expectValue(await new ImportItemBatchHandler(bench()).handle({ contents: batch([own({ recordId: 'held', ...stemOf('A question already in the bank about gravity?') })], ownHeader()) }, as(physicsAuthor)));
    const checking = ownHeader({ checkOnly: true });
    const before = (await database.pool.query(`SELECT count(*)::int AS n FROM content.item`)).rows[0].n;
    const report = expectValue(await new ImportItemBatchHandler(deps).handle({ contents: batch([own({ recordId: 'fine', ...stemOf('A question that is fine about tides?') }), own({ recordId: 'held', ...stemOf('A question already in the bank about gravity?') }), own({ recordId: 'disagrees', ...stemOf('A question whose solution disagrees about tides?'), solution: solutionFor('d') as never }), own({ recordId: 'no-topic', ...stemOf('A question with no topic about tides?'), taxonomyTags: [] })], checking) }, as(physicsAuthor)));
    expect(report.valid).toEqual(['fine']);
    expect(report.imported).toEqual([]);
    expect(report.alreadyInBank.map((one) => one.recordId)).toEqual(['held']);
    expect(report.alreadyInBank[0]!.itemId).toBe(held.imported[0]!.itemId);
    expect(report.rejected.map((one) => one.recordId).sort()).toEqual(['disagrees', 'no-topic']);
    expect((await database.pool.query(`SELECT count(*)::int AS n FROM content.item`)).rows[0].n).toBe(before);
    expect(deps.audit.entries).toEqual([]);
  });

  it('asks for the solution of every authored row, names a batch kind it does not know, and holds to the subject rule', async () => {
    const { solution: _dropped, ...without } = own({ recordId: 'no-solution' });
    const report = expectValue(await new ImportItemBatchHandler(bench()).handle({ contents: batch([without], ownHeader()) }, as(physicsAuthor)));
    expect(report.rejected[0]).toMatchObject({ code: 'RECORD_FIELD_MISSING' });
    expect(expectError(parseImportBatch(JSON.stringify({ ...ownHeader(), origin: 'stolen' }))).code).toBe('ORIGIN_UNKNOWN');
    expect(expectError(await new ImportItemBatchHandler(bench()).handle({ contents: batch([own()], ownHeader()) }, as(chemistryAuthor))).kind).toBe('Authorization');
  });

  it('checks a previous-year batch too, with nothing kept, and reports a failed look at the bank as a failure of that row alone', async () => {
    const deps = bench();
    const checked = expectValue(await new ImportItemBatchHandler(deps).handle({ contents: batch([itemRecord({ recordId: 'py-1', ...stemOf('A previous year question about orbits?') })], header({ checkOnly: true })) }, as(physicsAuthor)));
    expect(checked.imported).toEqual([]);
    expect(deps.audit.entries).toEqual([]);

    // a solution that cannot be built at all (no steps) is refused in the check, as it would be on keeping
    const stepless = expectValue(await new ImportItemBatchHandler(bench()).handle({ contents: batch([own({ recordId: 'no-steps', ...stemOf('A question with an empty solution about orbits?'), solution: { finalAnswerAssertion: { kind: 'OPTION', optionId: 'b' }, steps: [] } as never })], ownHeader({ checkOnly: true })) }, as(physicsAuthor)));
    expect(stepless.valid).toEqual([]);
    expect(stepless.rejected.map((one) => one.recordId)).toEqual(['no-steps']);

    const failing = { ...bench(), fingerprints: { ...fingerprints, findByExactHash: async () => ({ ok: false as const, error: { kind: 'Internal', code: 'STORE_DOWN', message: 'the store is down', location: 'test' } }) } } as unknown as ImportDependencies;
    const report = expectValue(await new ImportItemBatchHandler(failing).handle({ contents: batch([own({ recordId: 'down', ...stemOf('A question while the store is down?') })], ownHeader()) }, as(physicsAuthor)));
    expect(report.imported).toEqual([]);
    expect(report.rejected[0]).toMatchObject({ recordId: 'down', code: 'STORE_DOWN' });
  });
});
