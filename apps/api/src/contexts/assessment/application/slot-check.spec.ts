import { describe, expect, it } from 'vitest';
import { DEFAULT_TIME_ON_ITEM_INTERVAL_CAP_MS } from '../../../platform/config/config.js';
import { KEY_BEARING_FIELDS } from '../../../fitness/content-rules.js';
import { expectError, expectValue } from '../../../testing/expect-result.js';
import { InMemoryAttempts, InMemoryResponses, InMemorySlotChecks, StubCorpus, StubJudge, StubPins } from '../../../testing/assessment-fakes.js';
import { TAG, anAttempt, id } from '../../../testing/assessment-fixtures.js';
import type { AssemblyCandidate } from '../domain/assembly.js';
import { startAttempt } from '../domain/attempt.js';
import { applicationError, type ApplicationError } from './authorization.js';
import { GetAttemptHandler, IngestResponseEventsHandler, StartAttemptHandler, SubmitAttemptHandler } from './handlers/attempt-handlers.js';
import { CreatePracticeAttemptHandler } from './handlers/practice-handlers.js';
import { CheckSlotHandler } from './handlers/slot-check-handler.js';
import type { ApplicationContext, AuditRecord, ResponseJudge } from './ports.js';

/**
 * Checking an answer: the one place a learner is told whether an answer was right while a run is open, and a surface of the key-free argument
 * (`docs/KEY-FREE.md`, row `practice-check`). What is served is the verdict on the learner's own answer, once it can no longer change, and the right answer; what is withheld is the
 * key, the rule and the marks, and the right answer is withheld from every response before a check. ADR-0066 (amending ADR-0050) sets out the line.
 */
const NOW = new Date('2026-10-27T09:00:00.000Z');
const learner = (n = 1): ApplicationContext => ({ principal: { kind: 'human', id: id(TAG.student, n), roleContext: ['learner'] }, correlationId: 'corr' });
const cand = (n: number): AssemblyCandidate => ({
  itemId: id(TAG.item, n), itemVersionId: id(TAG.itemVersion, n), itemType: 'SINGLE_CORRECT_MCQ', difficultyBand: 'moderate',
  conceptIdentityIds: [id(0xc0, n)], stimulusVersionId: null, isPublished: true, isAnchor: false, anchorExposureCap: null,
});

/** Every name that is key material somewhere in the system; the scan looks for each as a JSON key. */
const KEY_FIELD_NAMES = [...new Set(['correctOptionId', 'correctOptionIds', 'isCorrect', 'answerKey', 'expectedValue', 'finalAnswerAssertion', 'responseSpec', 'pairs', 'solution', 'stem', 'marksAwarded', 'ruleApplied', ...KEY_BEARING_FIELDS])];
const keyFieldsIn = (body: unknown): string[] => KEY_FIELD_NAMES.filter((field) => JSON.stringify(body).includes(`"${field}"`));

/** What the stub key says is right; no response before a check may carry it. */
const RIGHT_ANSWER_MARKER = 'the-right-option';

function rig(judge: StubJudge = new StubJudge()) {
  const attempts = new InMemoryAttempts();
  const responses = new InMemoryResponses(attempts);
  const checks = new InMemorySlotChecks(attempts);
  responses.checks = checks;
  let n = 0;
  const base = {
    attempts, responses, checks, judge, practicePins: new StubPins(), pins: new StubPins(), intervalCapMs: DEFAULT_TIME_ON_ITEM_INTERVAL_CAP_MS,
    corpus: new StubCorpus({ candidates: [cand(1), cand(2), cand(3)], exposure: new Map(), nearDuplicates: new Map(), unevaluated: [] }),
    clock: { now: () => NOW }, identifiers: { next: () => id(0xd0, (n += 1)) }, audit: { record: async (_e: AuditRecord) => undefined },
  };
  return { ...base, deps: base as never };
}

async function startedRun(r: ReturnType<typeof rig>) {
  const created = expectValue(await new CreatePracticeAttemptHandler(r.deps).handle({ examProfileVersionId: id(TAG.profile), selectionStrategy: 'filtered', scopeFilter: { subject: 'physics' }, count: 3, idempotencyKey: 'k' }, learner()));
  const attemptId = created.attempt.attemptId;
  expectValue(await new StartAttemptHandler(r.deps).handle({ attemptId }, learner()));
  return { attemptId, slots: r.attempts.stored.get(attemptId)!.slots };
}
const answer = async (r: ReturnType<typeof rig>, attemptId: string, slotId: string, n: number, value: string) => {
  const event = { eventId: id(TAG.event, n), attemptId, slotId, sequence: n, kind: 'select' as const, answer: value, clientMonotonicMs: n * 10, deviceRef: 'd' };
  expectValue(await new IngestResponseEventsHandler(r.deps).handle({ attemptId, events: [event] }, learner()));
};

describe('checking an answer', () => {
  it('serves the verdict, the answer judged and the right answer of a checked slot, and nothing else', async () => {
    const r = rig();
    const { attemptId, slots } = await startedRun(r);
    await answer(r, attemptId, slots[0]!.slotId, 1, 'right');
    await answer(r, attemptId, slots[1]!.slotId, 2, 'wrong');
    const handler = new CheckSlotHandler(r.deps);
    const given = [
      expectValue(await handler.handle({ attemptId, slotId: slots[0]!.slotId }, learner())),
      expectValue(await handler.handle({ attemptId, slotId: slots[1]!.slotId }, learner())),
      expectValue(await handler.handle({ attemptId, slotId: slots[2]!.slotId }, learner())),
    ];
    expect(given.map((checked) => checked.outcome)).toEqual(['correct', 'incorrect', 'unattempted']);
    expect(given.map((checked) => checked.answer)).toEqual(['right', 'wrong', null]);
    for (const checked of given) {
      expect(Object.keys(checked)).toEqual(['attemptId', 'slotId', 'outcome', 'answer', 'correct']);
      expect(checked.correct).toEqual({ kind: 'options', optionIds: [RIGHT_ANSWER_MARKER] });
      expect(keyFieldsIn(checked)).toEqual([]);
    }
  });

  it('serves no key material and no right answer before a slot is checked', async () => {
    const r = rig();
    const { attemptId, slots } = await startedRun(r);
    const report = expectValue(await new IngestResponseEventsHandler(r.deps).handle({ attemptId, events: [{ eventId: id(TAG.event, 1), attemptId, slotId: slots[0]!.slotId, sequence: 1, kind: 'select', answer: 'right', clientMonotonicMs: 10, deviceRef: 'd' }] }, learner()));
    const attemptView = expectValue(await new GetAttemptHandler(r.deps).handle({ attemptId }, learner()));
    // what a learner can read while a question is answered and not checked: the run, its log and the report of the answer sent
    for (const surface of [attemptView, report]) {
      expect(keyFieldsIn(surface)).toEqual([]);
      expect(JSON.stringify(surface)).not.toContain(RIGHT_ANSWER_MARKER);
    }
    expect(attemptView.checkedSlotIds).toEqual([]);
    expect(r.judge.revealed).toEqual([]);
  });

  it('and that scan is not vacuous: it finds the right answer in the check, and the key fields wherever they are held', async () => {
    const r = rig();
    const { attemptId, slots } = await startedRun(r);
    await answer(r, attemptId, slots[0]!.slotId, 1, 'right');
    const checked = expectValue(await new CheckSlotHandler(r.deps).handle({ attemptId, slotId: slots[0]!.slotId }, learner()));
    expect(JSON.stringify(checked)).toContain(RIGHT_ANSWER_MARKER);
    expect(r.judge.revealed).toEqual([slots[0]!.slotId]);
    // once checked, the attempt says so, and still carries no right answer
    const after = expectValue(await new GetAttemptHandler(r.deps).handle({ attemptId }, learner()));
    expect(after.checkedSlotIds).toEqual([slots[0]!.slotId]);
    expect(JSON.stringify(after)).not.toContain(RIGHT_ANSWER_MARKER);
    expect(KEY_FIELD_NAMES.length).toBeGreaterThanOrEqual(12);
    for (const field of KEY_FIELD_NAMES) {
      expect(keyFieldsIn({ attemptId: 'a', slotId: 's', outcome: 'correct', [field]: 'B' }), field).toEqual([field]);
      expect(keyFieldsIn({ checks: [{ nested: { [field]: 1 } }] }), `${field} nested`).toEqual([field]);
    }
    expect(keyFieldsIn({ attemptId: 'a', slotId: 's', outcome: 'incorrect' })).toEqual([]);
  });

  it('turns anything the judge says that is not a verdict into "indeterminate", so a judge that leaks cannot be served', async () => {
    const leaking = Object.assign(new StubJudge(), { judge: async () => ({ ok: true as const, value: '{"answerKey":{"optionId":"B"}}' }) });
    const r = rig(leaking);
    const { attemptId, slots } = await startedRun(r);
    await answer(r, attemptId, slots[0]!.slotId, 1, 'right');
    const checked = expectValue(await new CheckSlotHandler(r.deps).handle({ attemptId, slotId: slots[0]!.slotId }, learner()));
    expect(checked.outcome).toBe('indeterminate');
    expect(keyFieldsIn(checked)).toEqual([]);
  });

  it('judges the answer that stands, the last change, and asks nothing of marking for an unanswered slot', async () => {
    const r = rig();
    const { attemptId, slots } = await startedRun(r);
    await answer(r, attemptId, slots[0]!.slotId, 1, 'wrong');
    const change = { eventId: id(TAG.event, 2), attemptId, slotId: slots[0]!.slotId, sequence: 2, kind: 'change' as const, answer: 'right', clientMonotonicMs: 20, deviceRef: 'd' };
    expectValue(await new IngestResponseEventsHandler(r.deps).handle({ attemptId, events: [change] }, learner()));
    const handler = new CheckSlotHandler(r.deps);
    expect(expectValue(await handler.handle({ attemptId, slotId: slots[0]!.slotId }, learner())).outcome).toBe('correct');
    expect(r.judge.asked.map((ask) => ask.answer)).toEqual(['right']);
    expect(expectValue(await handler.handle({ attemptId, slotId: slots[1]!.slotId }, learner())).outcome).toBe('unattempted');
    expect(r.judge.asked).toHaveLength(1);
  });

  it('makes the answer final: a change after the check is rejected with SLOT_ALREADY_CHECKED, the rest of the batch goes through, and reading and flagging are still taken', async () => {
    const r = rig();
    const { attemptId, slots } = await startedRun(r);
    await answer(r, attemptId, slots[0]!.slotId, 1, 'wrong');
    expectValue(await new CheckSlotHandler(r.deps).handle({ attemptId, slotId: slots[0]!.slotId }, learner()));
    const event = (n: number, slotId: string, kind: string, value?: string) => ({ eventId: id(TAG.event, n), attemptId, slotId, sequence: n, kind: kind as 'select', ...(value === undefined ? {} : { answer: value }), clientMonotonicMs: n * 10, deviceRef: 'd' });
    const report = expectValue(
      await new IngestResponseEventsHandler(r.deps).handle(
        {
          attemptId,
          events: [
            event(10, slots[0]!.slotId, 'change', 'right'),
            event(11, slots[0]!.slotId, 'clear'),
            event(12, slots[0]!.slotId, 'skip'),
            event(13, slots[0]!.slotId, 'select', 'right'),
            event(14, slots[0]!.slotId, 'visit'),
            event(15, slots[0]!.slotId, 'flag'),
            event(16, slots[1]!.slotId, 'select', 'right'),
          ],
        },
        learner(),
      ),
    );
    expect(report.results.map((result) => [result.outcome, result.code ?? null])).toEqual([
      ['rejected', 'SLOT_ALREADY_CHECKED'],
      ['rejected', 'SLOT_ALREADY_CHECKED'],
      ['rejected', 'SLOT_ALREADY_CHECKED'],
      ['rejected', 'SLOT_ALREADY_CHECKED'],
      ['accepted', null],
      ['accepted', null],
      ['accepted', null],
    ]);
    // a rejected event is not acknowledged, and the answer that stands is the one that was checked
    expect(report.acknowledged).toEqual([id(TAG.event, 14), id(TAG.event, 15), id(TAG.event, 16)]);
  });

  it('writes the check before it reads the log it judges, so no answer can come between the two', async () => {
    const r = rig();
    const { attemptId, slots } = await startedRun(r);
    await answer(r, attemptId, slots[0]!.slotId, 1, 'right');
    const seen: boolean[] = [];
    const read = r.responses.findByAttempt.bind(r.responses);
    r.responses.findByAttempt = async (id_: string) => (seen.push(r.checks.isChecked(id_, slots[0]!.slotId)), read(id_));
    expectValue(await new CheckSlotHandler(r.deps).handle({ attemptId, slotId: slots[0]!.slotId }, learner()));
    expect(seen).toEqual([true]);
  });

  it('sends the same answer again for a slot checked twice, and writes the check once', async () => {
    const r = rig();
    const { attemptId, slots } = await startedRun(r);
    await answer(r, attemptId, slots[0]!.slotId, 1, 'right');
    const handler = new CheckSlotHandler(r.deps);
    const first = expectValue(await handler.handle({ attemptId, slotId: slots[0]!.slotId }, learner()));
    const second = expectValue(await handler.handle({ attemptId, slotId: slots[0]!.slotId }, learner()));
    expect(second).toEqual(first);
    expect(expectValue(await r.checks.checkedSlotIds(attemptId))).toEqual([slots[0]!.slotId]);
  });

  it('is given for a run that pinned immediate feedback, and for nothing else: a mock is refused, whatever is asked, and nothing is written', async () => {
    const r = rig();
    const mock = expectValue(startAttempt(anAttempt({ studentId: id(TAG.student, 1) }), '2026-10-21T09:00:00.000Z'));
    r.attempts.stored.set(mock.attemptId, mock);
    const refused = await new CheckSlotHandler(r.deps).handle({ attemptId: mock.attemptId, slotId: mock.slots[0]!.slotId }, learner());
    expect(expectError(refused).code).toBe('FEEDBACK_NOT_IMMEDIATE');
    expect(expectValue(await r.checks.checkedSlotIds(mock.attemptId))).toEqual([]);
    expect(r.judge.revealed).toEqual([]);
  });

  it('is the learner\'s own: someone else\'s run is not found, an operator is refused, an unstarted run and an unknown slot say so', async () => {
    const r = rig();
    const created = expectValue(await new CreatePracticeAttemptHandler(r.deps).handle({ examProfileVersionId: id(TAG.profile), selectionStrategy: 'filtered', scopeFilter: { subject: 'physics' }, count: 3, idempotencyKey: 'k1' }, learner()));
    const attemptId = created.attempt.attemptId;
    const slotId = r.attempts.stored.get(attemptId)!.slots[0]!.slotId;
    const handler = new CheckSlotHandler(r.deps);
    expect(expectError(await handler.handle({ attemptId, slotId }, learner())).code).toBe('ATTEMPT_NOT_IN_PROGRESS');
    expect(expectError(await handler.handle({ attemptId, slotId }, learner(2))).kind).toBe('NotFound');
    const operator: ApplicationContext = { principal: { kind: 'human', id: id(TAG.student, 1), roleContext: ['content_ops'] }, correlationId: 'c' };
    expect(expectError(await handler.handle({ attemptId, slotId }, operator)).kind).toBe('Authorization');
    expectValue(await new StartAttemptHandler(r.deps).handle({ attemptId }, learner()));
    expect(expectError(await handler.handle({ attemptId, slotId: id(TAG.slot, 99) }, learner())).code).toBe('NOT_FOUND');
    expect(expectValue(await r.checks.checkedSlotIds(attemptId))).toEqual([]);
  });

  it('passes a failing judge\'s error on, as it is, while a run is open and after it is submitted', async () => {
    const failing = new StubJudge();
    failing.failWith = applicationError('PreconditionFailed', 'FEEDBACK_UNAVAILABLE', 'no key') as ApplicationError;
    const r = rig(failing);
    const { attemptId, slots } = await startedRun(r);
    await answer(r, attemptId, slots[0]!.slotId, 1, 'right');
    expect(expectError(await new CheckSlotHandler(r.deps).handle({ attemptId, slotId: slots[0]!.slotId }, learner())).code).toBe('FEEDBACK_UNAVAILABLE');
    expectValue(await new SubmitAttemptHandler(r.deps).handle({ attemptId, reason: 'manual', idempotencyKey: 's' } as never, learner()));
    expect(expectError(await new CheckSlotHandler(r.deps).handle({ attemptId, slotId: slots[1]!.slotId }, learner())).code).toBe('FEEDBACK_UNAVAILABLE');
  });

  it('refuses a starting check while it is sat, and reads a submitted run back without writing a check', async () => {
    const r = rig();
    const created = expectValue(await new CreatePracticeAttemptHandler(r.deps).handle({ examProfileVersionId: id(TAG.profile), selectionStrategy: 'breadth', scopeFilter: {}, count: 3, idempotencyKey: 'd' }, learner()));
    const attemptId = created.attempt.attemptId;
    expectValue(await new StartAttemptHandler(r.deps).handle({ attemptId }, learner()));
    const slots = r.attempts.stored.get(attemptId)!.slots;
    await answer(r, attemptId, slots[0]!.slotId, 1, 'wrong');
    const handler = new CheckSlotHandler(r.deps);
    expect(expectError(await handler.handle({ attemptId, slotId: slots[0]!.slotId }, learner())).code).toBe('FEEDBACK_NOT_IMMEDIATE');
    expect(r.judge.revealed).toEqual([]);
    expectValue(await new SubmitAttemptHandler(r.deps).handle({ attemptId, reason: 'manual', idempotencyKey: 's' } as never, learner()));
    const back = expectValue(await handler.handle({ attemptId, slotId: slots[0]!.slotId }, learner()));
    expect([back.outcome, back.answer]).toEqual(['incorrect', 'wrong']);
    expect(expectValue(await handler.handle({ attemptId, slotId: slots[1]!.slotId }, learner())).outcome).toBe('unattempted');
    expect(expectValue(await r.checks.checkedSlotIds(attemptId))).toEqual([]);
  });
});

describe('pause and resume, with no deadline', () => {
  it('leaves an untimed run exactly as it was however long it is put down, and takes responses and a submission on return', async () => {
    const r = rig();
    const { attemptId, slots } = await startedRun(r);
    await answer(r, attemptId, slots[0]!.slotId, 1, 'right');
    const asLater = (iso: string) => ({ ...(r.deps as object), clock: { now: () => new Date(iso) } }) as never;
    const later = asLater('2026-12-31T09:00:00.000Z');
    const view = expectValue(await new GetAttemptHandler(later).handle({ attemptId }, learner()));
    expect([view.state, view.deadline, view.windowClosesAt, view.durationMs]).toEqual(['in_progress', null, null, null]);
    expect(expectValue(await r.attempts.findExpired('2099-01-01T00:00:00.000Z', 10))).toEqual([]);
    expect(expectValue(await r.attempts.findAbandonable('2099-01-01T00:00:00.000Z', 10))).toEqual([]);
    const accepted = expectValue(await new IngestResponseEventsHandler(later).handle({ attemptId, events: [{ eventId: id(TAG.event, 5), attemptId, slotId: slots[1]!.slotId, sequence: 5, kind: 'select', answer: 'right', clientMonotonicMs: 50, deviceRef: 'd' }] }, learner()));
    expect(accepted.results[0]!.outcome).toBe('accepted');
    const submitted = expectValue(await new SubmitAttemptHandler(later).handle({ attemptId, reason: 'manual', idempotencyKey: 's' }, learner()));
    expect(submitted.state).toBe('submitted');
    expect(submitted.submission?.pastDeadline).toBe(false);
  });

  it('refuses an expiry submission, since there is no deadline for it to be true of', async () => {
    const r = rig();
    const { attemptId } = await startedRun(r);
    expect(expectError(await new SubmitAttemptHandler(r.deps).handle({ attemptId, reason: 'expiry', idempotencyKey: 's' }, learner())).code).toBe('SUBMISSION_EXPIRY_BEFORE_DEADLINE');
  });

  it('announces a practice submission as its own event, with no form in it: a consumer written for mocks never receives it (M8-25)', async () => {
    const r = rig();
    const { attemptId } = await startedRun(r);
    expectValue(await new SubmitAttemptHandler(r.deps).handle({ attemptId, reason: 'manual', idempotencyKey: 's' }, learner()));
    expect(r.attempts.events).toHaveLength(1);
    const [event] = r.attempts.events as Array<{ eventType: string; schemaVersion: number; payload: Record<string, unknown> }>;
    expect(event).toMatchObject({ eventType: 'PracticeAttemptSubmitted', schemaVersion: 1, payload: { attemptId, reason: 'manual' } });
    expect(Object.keys(event!.payload).sort()).toEqual(['attemptId', 'examProfileVersionId', 'markingRuleSetHash', 'reason', 'studentId', 'submittedAt', 'taxonomyVersionId']);
  });
});

