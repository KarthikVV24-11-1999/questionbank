import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startAttempt, submitAttempt, type Attempt } from '../contexts/assessment/domain/attempt.js';
import { acceptResponseEvent, type ResponseEventDraft } from '../contexts/assessment/domain/response-event.js';
import { PostgresAttemptRepository } from '../contexts/assessment/infrastructure/attempt.repository.js';
import { PostgresResponseLog } from '../contexts/assessment/infrastructure/response-log.repository.js';
import { PostgresSlotChecks } from '../contexts/assessment/infrastructure/slot-check.repository.js';
import { TAG, anAttempt, id, slots } from './assessment-fixtures.js';
import { storeActiveForm } from './assessment-store.js';
import { connectTestDatabase, type TestDatabase } from './database.js';
import { expectError, expectValue } from './expect-result.js';

/**
 * Checking an answer makes it final (Track P, P-1, ADR-0066), against the real database. The refusal is the trigger's and the ordering is the attempt row's lock, so none of
 * this can be shown with a double: a handler that forgot the rule would still be stopped here, and a check that did not take the row would let an answer through.
 */
let database: TestDatabase;
let log: PostgresResponseLog;
let attempts: PostgresAttemptRepository;
let checks: PostgresSlotChecks;

const PRACTICE = id(TAG.attempt, 2);
const MOCK = id(TAG.attempt);
const slot = (n: number): string => id(TAG.slot, n);
const AT = '2026-10-21T09:05:00.000Z';
const PRACTICE_POLICY = { feedbackMode: 'immediate', pausable: true };

beforeAll(async () => {
  database = await connectTestDatabase();
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
  log = new PostgresResponseLog(database.pool);
  attempts = new PostgresAttemptRepository(database.pool);
  checks = new PostgresSlotChecks(database.pool);
});

afterAll(async () => {
  await clean();
  await database.revertMigrations();
  await database.close();
});

async function clean(): Promise<void> {
  await database.pool.query(
    'TRUNCATE assessment.exposure_ledger_entry, assessment.anchor_pool_member, assessment.slot_check, assessment.response_event, assessment.attempt_slot, assessment.attempt, assessment.form_slot, assessment.form_section, assessment.form_session, assessment.form CASCADE',
  );
}

beforeEach(async () => {
  await clean();
  await storeActiveForm(database.pool);
});

async function live(attempt: Attempt): Promise<Attempt> {
  expectValue(await attempts.create(attempt));
  const started = expectValue(startAttempt(attempt, '2026-10-21T09:00:00.000Z'));
  expectValue(await attempts.save(started, 'created'));
  return started;
}

const practiceRun = (): Promise<Attempt> =>
  live(anAttempt({ attemptId: PRACTICE, mode: 'practice', formId: null, sessionRef: null, shiftId: null, windowClosesAt: null, durationMs: null, slots: slots(3), deliveryPolicy: PRACTICE_POLICY }));

let sequence = 0;
const draftOf = (attempt: Attempt, slotNumber: number, kind: ResponseEventDraft['kind']): ResponseEventDraft => {
  sequence += 1;
  return {
    eventId: id(TAG.event, sequence),
    attemptId: attempt.attemptId,
    slotId: slot(slotNumber),
    sequence,
    kind,
    ...(kind === 'select' || kind === 'change' ? { answer: 'B' } : {}),
    clientMonotonicMs: 1000 * sequence,
    deviceRef: 'phone-1',
  };
};
const append = (attempt: Attempt, slotNumber: number, kind: ResponseEventDraft['kind']) => log.append(expectValue(acceptResponseEvent(attempt, draftOf(attempt, slotNumber, kind), AT)));

describe('a checked slot refuses every event that would change its answer', () => {
  it('refuses select, change, clear and skip with SLOT_ALREADY_CHECKED, and takes visit, leave, flag and unflag', async () => {
    const run = await practiceRun();
    expectValue(await append(run, 1, 'select'));
    expectValue(await checks.check(PRACTICE, slot(1)));
    for (const kind of ['select', 'change', 'clear', 'skip'] as const) {
      const refused = expectError(await append(run, 1, kind));
      expect(refused.message, kind).toMatch(/^assessment_slot_already_checked/u);
    }
    for (const kind of ['visit', 'leave', 'flag', 'unflag'] as const) expectValue(await append(run, 1, kind));
    // the check is of one slot: another slot of the same run still takes its answer
    expectValue(await append(run, 2, 'select'));
    const stored = expectValue(await log.findByAttempt(PRACTICE));
    expect(stored.filter((event) => event.slotId === slot(1)).map((event) => event.kind)).toEqual(['select', 'visit', 'leave', 'flag', 'unflag']);
  });

  it('refuses, in the table and not only in the handler, to check a mock, a run that did not pin immediate feedback, or one that is not in progress', async () => {
    const mock = await live(anAttempt({ attemptId: MOCK, slots: slots(2) }));
    const refusedMock = expectError(await checks.check(mock.attemptId, slot(1)));
    expect(refusedMock.message).toMatch(/^assessment_slot_check_refused/u);
    const deferred = await live(anAttempt({ attemptId: id(TAG.attempt, 3), mode: 'practice', formId: null, sessionRef: null, shiftId: null, windowClosesAt: null, durationMs: null, slots: slots(2), deliveryPolicy: { feedbackMode: 'deferred' } }));
    expect(expectError(await checks.check(deferred.attemptId, slot(1))).message).toMatch(/^assessment_slot_check_refused/u);
    const run = await practiceRun();
    const submitted = expectValue(submitAttempt(run, { reason: 'manual', idempotencyKey: 'k' }, '2026-10-21T10:00:00.000Z'));
    expectValue(await attempts.save(submitted, 'in_progress'));
    expect(expectError(await checks.check(PRACTICE, slot(1))).message).toMatch(/^assessment_slot_check_refused/u);
    // and the same through a raw insert, which no repository stands in front of
    await expect(database.pool.query('INSERT INTO assessment.slot_check (attempt_id, slot_id, item_version_id) SELECT attempt_id, slot_id, item_version_id FROM assessment.attempt_slot WHERE attempt_id = $1 LIMIT 1', [MOCK])).rejects.toThrow(/assessment_slot_check_refused/u);
    expect((await database.pool.query('SELECT count(*)::int AS n FROM assessment.slot_check')).rows[0]!.n).toBe(0);
  });

  it('writes one row however often it is checked, and the row cannot be changed or removed', async () => {
    await practiceRun();
    const first = expectValue(await checks.check(PRACTICE, slot(1)));
    const second = expectValue(await checks.check(PRACTICE, slot(1)));
    expect(second).toEqual(first);
    expect(first).toMatchObject({ attemptId: PRACTICE, slotId: slot(1), itemVersionId: id(TAG.itemVersion, 1) });
    expect(expectValue(await checks.checkedSlotIds(PRACTICE))).toEqual([slot(1)]);
    await expect(database.pool.query('UPDATE assessment.slot_check SET checked_at = now()')).rejects.toThrow();
    await expect(database.pool.query('DELETE FROM assessment.slot_check')).rejects.toThrow();
    expect(expectError(await checks.check(PRACTICE, slot(9))).code).toBe('NOT_FOUND');
  });
});

describe('a check and an answer are ordered by the attempt row, so no answer slips in between', () => {
  const wait = (ms: number) => new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), ms));
  const state = async <T>(promise: Promise<T>): Promise<'settled' | 'pending'> => Promise.race([promise.then(() => 'settled' as const, () => 'settled' as const), wait(300)]);

  it('makes a check wait for an answer that is being written, and then judges a log that holds it', async () => {
    const run = await practiceRun();
    const client = await database.pool.connect();
    try {
      await client.query('BEGIN');
      // an answer in flight: the classification trigger holds the attempt row FOR SHARE until this transaction ends
      await client.query(
        `INSERT INTO assessment.response_event (event_id, attempt_id, slot_id, item_version_id, sequence, kind, answer, client_monotonic_ms, server_received_at, device_ref)
         VALUES ($1, $2, $3, $4, 1, 'select', '"B"', 10, $5, 'phone-1')`,
        [id(TAG.event, 900), run.attemptId, slot(1), id(TAG.itemVersion, 1), AT],
      );
      const pending = checks.check(PRACTICE, slot(1));
      expect(await state(pending)).toBe('pending');
      await client.query('COMMIT');
      expectValue(await pending);
    } finally {
      client.release();
    }
    // the check came after the answer, so the log the caller reads next holds it
    expect(expectValue(await log.findByAttempt(PRACTICE)).map((event) => [event.kind, event.answer])).toEqual([['select', 'B']]);
  });

  it('makes an answer wait for a check that is being written, and then refuses it', async () => {
    const run = await practiceRun();
    const client = await database.pool.connect();
    let late: ReturnType<typeof append> | undefined;
    try {
      await client.query('BEGIN');
      // a check in flight: it holds the attempt row FOR UPDATE and has written its row, uncommitted
      await client.query('SELECT attempt_id FROM assessment.attempt WHERE attempt_id = $1 FOR UPDATE', [PRACTICE]);
      await client.query('INSERT INTO assessment.slot_check (attempt_id, slot_id, item_version_id) VALUES ($1, $2, $3)', [PRACTICE, slot(1), id(TAG.itemVersion, 1)]);
      late = append(run, 1, 'change');
      expect(await state(late)).toBe('pending');
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    expect(expectError(await late!).message).toMatch(/^assessment_slot_already_checked/u);
    expect(expectValue(await log.findByAttempt(PRACTICE))).toEqual([]);
  });

  it('holds when answers and a check race freely: every answer is either in the log the check judged or refused, never in between', async () => {
    const run = await practiceRun();
    const attempts_ = Array.from({ length: 12 }, (_, n) => append(run, 1, n % 2 === 0 ? 'select' : 'change'));
    const checking = checks.check(PRACTICE, slot(1));
    const results = await Promise.all(attempts_);
    expectValue(await checking);
    const stored = expectValue(await log.findByAttempt(PRACTICE)).filter((event) => event.slotId === slot(1));
    const accepted = results.filter((result) => result.ok).length;
    // what the log holds is exactly what was accepted, and once the check row exists nothing more arrives
    expect(stored).toHaveLength(accepted);
    expect(results.filter((result) => !result.ok).every((result) => !result.ok && /slot_already_checked/u.test(result.error.message))).toBe(true);
    expect(expectError(await append(run, 1, 'change')).message).toMatch(/^assessment_slot_already_checked/u);
    expect(expectValue(await log.findByAttempt(PRACTICE)).filter((event) => event.slotId === slot(1))).toHaveLength(accepted);
  });
});
