import { admitNewAttempt, isExpired, startAttempt, submitAttempt, type Attempt } from '../../domain/attempt.js';
import { createAttemptFromForm } from '../../domain/form.js';
import type { AttemptRepository, FormRepository, ResponseLog, SlotChecks } from '../../domain/repository-ports.js';
import type { AttemptSubmitted, PracticeAttemptSubmitted } from '../../domain/events/assessment-events.js';
import { acceptResponseEvent, type ResponseEvent } from '../../domain/response-event.js';
import { mergeIncoming } from '../../domain/response-log.js';
import { err, ok, type Result } from '../../domain/result.js';
import { applicationError, authorize, fromAssessment, type ApplicationError, type AuthorizationPolicy } from '../authorization.js';
import type { CreateAttempt, GetAttempt, GetAttemptResult, IngestResponseEvents, StartAttempt, SubmitAttempt } from '../commands/attempt-commands.js';
import type { Handler } from '../handler-registry.js';
import {
  CREATE_ATTEMPT_POLICY,
  GET_ATTEMPT_POLICY,
  GET_ATTEMPT_RESULT_POLICY,
  INGEST_RESPONSE_EVENTS_POLICY,
  START_ATTEMPT_POLICY,
  SUBMIT_ATTEMPT_POLICY,
} from '../policies.js';
import type { ApplicationContext, AttemptPinSource, AuditRecorder, Clock, IdentifierFactory } from '../ports.js';
import type { MockEvents } from '../mock-events.js';
import { toAttemptView, toAttemptWithLogView, type AttemptView, type AttemptWithLogView } from '../views.js';

/** What the result handler asks of scoring, in the shape assessment needs of it. */
export interface ScoreRecordReader {
  handle(query: { readonly attemptId: string; readonly ownerUserId: string }, context: ApplicationContext): Promise<Result<ResultScore, ApplicationError>>;
}

export interface AttemptDependencies {
  /** The score record read (M6-41); the scoring consumer writes it. */
  readonly scoreRecord: ScoreRecordReader;
  readonly forms: Pick<FormRepository, 'findById'>;
  readonly attempts: AttemptRepository;
  readonly responses: ResponseLog;
  /** Which slots of a run have been checked, for the attempt read. */
  readonly checks: Pick<SlotChecks, 'checkedSlotIds'>;
  readonly pins: AttemptPinSource;
  /** The one configured cap on a visit's time on item, pinned onto each attempt created (M6-37). */
  readonly intervalCapMs: number;
  readonly clock: Clock;
  readonly identifiers: IdentifierFactory;
  readonly audit: AuditRecorder;
  /** Where `mock.attempt_started` is said (M8-54). Absent where nothing listens. */
  readonly events?: MockEvents;
}

/** The constraint names the database reports, which is how a conflict says what it was. */
const ACTIVE_MOCK_INDEX = 'attempt_one_active_mock_per_student';

/**
 * The event a submission announces: `AttemptSubmitted` for an attempt on a form, `PracticeAttemptSubmitted` for a practice run, which has none (M8-25, closes D77).
 * The two are different types so that scoring's consumer for a mock never receives a run it would dereference a null form of; the relay tells them apart by type.
 */
export function attemptSubmittedEvent(
  attempt: Attempt,
  reason: 'manual' | 'expiry' | 'recovered',
  now: string,
  context: ApplicationContext,
): AttemptSubmitted | PracticeAttemptSubmitted {
  if (attempt.formId === null) {
    return {
      eventType: 'PracticeAttemptSubmitted',
      schemaVersion: 1,
      occurredAt: now,
      principal: { kind: context.principal.kind, id: context.principal.id },
      correlationId: context.correlationId,
      payload: {
        attemptId: attempt.attemptId,
        studentId: attempt.studentId,
        examProfileVersionId: attempt.examProfileVersionId,
        markingRuleSetHash: attempt.markingRuleSetHash,
        taxonomyVersionId: attempt.taxonomyVersionId,
        reason,
        submittedAt: now,
      },
    };
  }
  return {
    eventType: 'AttemptSubmitted',
    schemaVersion: 1,
    occurredAt: now,
    principal: { kind: context.principal.kind, id: context.principal.id },
    correlationId: context.correlationId,
    payload: {
      attemptId: attempt.attemptId,
      formId: attempt.formId,
      studentId: attempt.studentId,
      examProfileVersionId: attempt.examProfileVersionId,
      markingRuleSetHash: attempt.markingRuleSetHash,
      taxonomyVersionId: attempt.taxonomyVersionId,
      reason,
      submittedAt: now,
    },
  };
}

export async function record(deps: Pick<AttemptDependencies, 'audit' | 'clock'>, context: ApplicationContext, action: string, attemptId: string): Promise<void> {
  await deps.audit.record({
    principal: context.principal,
    action,
    targetContext: 'assessment',
    targetType: 'attempt',
    targetId: attemptId,
    correlationId: context.correlationId,
    occurredAt: deps.clock.now(),
  });
}

/**
 * The attempt, if it is the caller's. Someone else's attempt is `NotFound`, the same answer as one that does not
 * exist, so the route does not disclose which ids are real.
 */
export async function ownAttempt(deps: { readonly attempts: Pick<AttemptRepository, 'findById'> }, attemptId: string, context: ApplicationContext): Promise<Result<Attempt, ApplicationError>> {
  const found = await deps.attempts.findById(attemptId);
  if (!found.ok) return err(fromAssessment(found.error));
  if (found.value.studentId !== context.principal.id) {
    return err(applicationError('NotFound', 'NOT_FOUND', `no attempt ${attemptId}`, 'attempt'));
  }
  return ok(found.value);
}

export function gate(policy: AuthorizationPolicy, context: ApplicationContext): ApplicationError | null {
  const permitted = authorize(policy, context);
  return permitted.ok ? null : permitted.error;
}

export interface CreatedAttempt {
  readonly attempt: AttemptView;
  /** True when this key had already created the attempt: a retry, answered with what it made. */
  readonly replayed: boolean;
}

/**
 * Creates an attempt on a form (M6-30).
 *
 * **Three refusals, each its own code**: the form is not active (`FORM_NOT_OPEN_FOR_ATTEMPTS`), its window is
 * not open at this moment (`FORM_WINDOW_NOT_YET_OPEN` / `FORM_WINDOW_CLOSED`), or it was not published for the
 * session named (`FORM_SESSION_NOT_PUBLISHED_FOR`) — decided by the domain here, at the route, and again by the
 * database's own constraints behind it.
 *
 * **Idempotent on the caller's key**: a retry returns the attempt the key already made and writes nothing; the
 * same key naming a different form or session is a conflict, not a replay. The duration, window and pins are
 * copied from the form and its exam profile; nothing a client sends can set one.
 */
export class CreateAttemptHandler implements Handler<CreateAttempt, CreatedAttempt> {
  readonly name = 'CreateAttempt';
  readonly policy = CREATE_ATTEMPT_POLICY;

  constructor(private readonly deps: AttemptDependencies) {}

  async handle(command: CreateAttempt, context: ApplicationContext): Promise<Result<CreatedAttempt, ApplicationError>> {
    const denied = gate(this.policy, context);
    if (denied !== null) return err(denied);

    const studentId = context.principal.id;
    const now = this.deps.clock.now().toISOString();

    const prior = await this.deps.attempts.findByCreationKey(studentId, command.idempotencyKey);
    if (!prior.ok) return err(fromAssessment(prior.error));
    if (prior.value !== undefined) return this.replay(prior.value, command, now);

    const form = await this.deps.forms.findById(command.formId);
    if (!form.ok) return err(fromAssessment(form.error));

    const pins = await this.deps.pins.pinsFor(form.value.examProfileVersionId, context);
    if (!pins.ok) return err(pins.error);

    const built = createAttemptFromForm(
      form.value,
      {
        attemptId: this.deps.identifiers.next(),
        studentId,
        taxonomyVersionId: pins.value.taxonomyVersionId,
        markingRuleSetHash: pins.value.markingRuleSetHash,
        deliveryPolicy: pins.value.deliveryPolicy,
        sessionRef: command.sessionRef,
        shiftId: command.shiftId ?? command.sessionRef,
        durationMs: pins.value.durationMs,
        intervalCapMs: this.deps.intervalCapMs,
        createdAt: now,
      },
      now,
    );
    if (!built.ok) return err(fromAssessment(built.error));

    // The friendly answer first: it names the attempt in the way. The index below is what actually decides.
    const active = await this.deps.attempts.findActiveMock(studentId);
    if (!active.ok) return err(fromAssessment(active.error));
    const admitted = admitNewAttempt(built.value.mode, active.value === undefined ? [] : [active.value]);
    if (!admitted.ok) {
      // The "active mock" in the way may be the very attempt this key made a moment ago, in a request racing this one: that is a replay.
      const raced = await this.deps.attempts.findByCreationKey(studentId, command.idempotencyKey);
      if (raced.ok && raced.value !== undefined) return this.replay(raced.value, command, now);
      return err(fromAssessment(admitted.error));
    }

    const created = await this.deps.attempts.create(built.value, command.idempotencyKey);
    if (!created.ok) return this.afterRefusedCreate(created.error, studentId, command, now);

    await record(this.deps, context, 'CreateAttempt', created.value.attemptId);
    return ok(Object.freeze({ attempt: toAttemptView(created.value, now), replayed: false }));
  }

  private replay(prior: Attempt, command: CreateAttempt, now: string): Result<CreatedAttempt, ApplicationError> {
    if (prior.formId !== command.formId || prior.sessionRef !== command.sessionRef) {
      return err(applicationError('Conflict', 'IDEMPOTENCY_KEY_REUSED', 'that idempotency key already created an attempt for a different form or session', 'idempotencyKey'));
    }
    return ok(Object.freeze({ attempt: toAttemptView(prior, now), replayed: true }));
  }

  /** The store refused the write. Say which rule did, in terms an operator or a client can act on. */
  private async afterRefusedCreate(
    error: { readonly kind: string; readonly code: string; readonly message: string; readonly location?: string },
    studentId: string,
    command: CreateAttempt,
    now: string,
  ): Promise<Result<CreatedAttempt, ApplicationError>> {
    if (error.code === 'CONFLICT') {
      // A concurrent create under the same key already won: that is a replay, not a conflict.
      const raced = await this.deps.attempts.findByCreationKey(studentId, command.idempotencyKey);
      if (raced.ok && raced.value !== undefined) return this.replay(raced.value, command, now);
      if (error.location === ACTIVE_MOCK_INDEX) {
        const blocking = await this.deps.attempts.findActiveMock(studentId);
        const named = blocking.ok && blocking.value !== undefined ? ` (attempt ${blocking.value.attemptId})` : '';
        return err(applicationError('Conflict', 'ACTIVE_MOCK_ATTEMPT_EXISTS', `the student already has an active mock attempt${named}; submit or abandon it first`, 'attemptId', { constraint: ACTIVE_MOCK_INDEX }));
      }
    }
    return err(fromAssessment(error as Parameters<typeof fromAssessment>[0]));
  }
}

/**
 * Starts the attempt and anchors its deadline — fixed here from the server's clock and the sitting's length, never
 * recomputed and never taken from the client. Idempotent: starting a started attempt returns it as it is.
 */
export class StartAttemptHandler implements Handler<StartAttempt, AttemptView> {
  readonly name = 'StartAttempt';
  readonly policy = START_ATTEMPT_POLICY;

  constructor(private readonly deps: AttemptDependencies) {}

  async handle(command: StartAttempt, context: ApplicationContext): Promise<Result<AttemptView, ApplicationError>> {
    const denied = gate(this.policy, context);
    if (denied !== null) return err(denied);

    const owned = await ownAttempt(this.deps, command.attemptId, context);
    if (!owned.ok) return owned;
    const now = this.deps.clock.now().toISOString();
    if (owned.value.state === 'in_progress') return ok(toAttemptView(owned.value, now));

    const started = startAttempt(owned.value, now);
    if (!started.ok) return err(fromAssessment(started.error));

    const saved = await this.deps.attempts.save(started.value, 'created');
    if (!saved.ok) {
      // Another start won the race: what it made is the answer.
      const current = await ownAttempt(this.deps, command.attemptId, context);
      if (current.ok && current.value.state === 'in_progress') return ok(toAttemptView(current.value, now));
      return err(fromAssessment(saved.error));
    }
    await record(this.deps, context, 'StartAttempt', saved.value.attemptId);
    // an attempt on a form is the mock whose completion rate is counted (M8-54); a practice run says its own events
    if (saved.value.formId !== null) {
      await this.deps.events?.emit({
        name: 'mock.attempt_started',
        factKey: saved.value.attemptId,
        occurredAt: now, // the moment `startAttempt` was given: the attempt's own start
        actor: saved.value.studentId,
        context: { attempt_id: saved.value.attemptId },
        payload: { form_id: saved.value.formId, profile_version_id: saved.value.examProfileVersionId, is_offline: false },
      });
    }
    return ok(toAttemptView(saved.value, now));
  }
}

/** The learner's own attempt with the log of what has been done in it (D68), so a device with no record of the attempt can carry on from the server's. */
export class GetAttemptHandler implements Handler<GetAttempt, AttemptWithLogView> {
  readonly name = 'GetAttempt';
  readonly policy = GET_ATTEMPT_POLICY;

  constructor(private readonly deps: AttemptDependencies) {}

  async handle(query: GetAttempt, context: ApplicationContext): Promise<Result<AttemptWithLogView, ApplicationError>> {
    const denied = gate(this.policy, context);
    if (denied !== null) return err(denied);
    const owned = await ownAttempt(this.deps, query.attemptId, context);
    if (!owned.ok) return owned;
    const events = await this.deps.responses.findByAttempt(owned.value.attemptId);
    if (!events.ok) return err(fromAssessment(events.error));
    const checked = await this.deps.checks.checkedSlotIds(owned.value.attemptId);
    if (!checked.ok) return err(fromAssessment(checked.error));
    return ok(toAttemptWithLogView(toAttemptView(owned.value, this.deps.clock.now().toISOString()), events.value, checked.value));
  }
}

export type EventOutcome = 'accepted' | 'late' | 'replayed' | 'rejected';

export interface EventResult {
  readonly eventId: string;
  readonly outcome: EventOutcome;
  /** For a rejection: why. Never present otherwise. */
  readonly code?: string;
  readonly message?: string;
}

export interface IngestReport {
  readonly attemptId: string;
  readonly state: string;
  /** One per event sent, in the order sent. A per-event answer, never all-or-nothing (a bad event must not reject a three-hour log). */
  readonly results: readonly EventResult[];
  /** The ids a device may drop from its queue: recorded, recorded late, or already held. A rejected event is not acknowledged. */
  readonly acknowledged: readonly string[];
}

export const MAX_EVENTS_PER_BATCH = 200;

/**
 * Takes events from a device (M6-32): append-only, idempotent on `event_id`, and answering each one.
 *
 *  - **`accepted`** — new, recorded, counts;
 *  - **`late`** — new, recorded, but the attempt was already submitted: kept and excluded from scoring (§4);
 *  - **`replayed`** — already held, same content: nothing changes;
 *  - **`rejected`** — refused, with the reason (it is not silently dropped, and it is not acknowledged).
 *
 * Which events are new and which are replays is **the attempt engine's merge** (REL-06, ADR-0035), not a
 * second implementation here, so order and repetition cannot change the log: delivery in any order, any number
 * of times, converges to one set. An attempt that is not in progress or submitted takes none, and says so.
 */
export class IngestResponseEventsHandler implements Handler<IngestResponseEvents, IngestReport> {
  readonly name = 'IngestResponseEvents';
  readonly policy = INGEST_RESPONSE_EVENTS_POLICY;

  constructor(private readonly deps: AttemptDependencies) {}

  async handle(command: IngestResponseEvents, context: ApplicationContext): Promise<Result<IngestReport, ApplicationError>> {
    const denied = gate(this.policy, context);
    if (denied !== null) return err(denied);

    if (command.events.length === 0 || command.events.length > MAX_EVENTS_PER_BATCH) {
      return err(applicationError('Validation', 'EVENT_BATCH_SIZE_INVALID', `a batch carries between 1 and ${MAX_EVENTS_PER_BATCH} events`, 'events'));
    }
    const owned = await ownAttempt(this.deps, command.attemptId, context);
    if (!owned.ok) return owned;
    const attempt = owned.value;
    if (attempt.state !== 'in_progress' && attempt.state !== 'submitted') {
      return err(applicationError('RuleViolation', 'ATTEMPT_NOT_ACCEPTING_RESPONSES', `a ${attempt.state} attempt takes no responses`, 'state'));
    }

    const receivedAt = this.deps.clock.now().toISOString();
    const results: (EventResult | undefined)[] = command.events.map(() => undefined);
    const accepted: { readonly index: number; readonly event: ResponseEvent }[] = [];
    command.events.forEach((draft, index) => {
      const event = acceptResponseEvent(attempt, draft, receivedAt);
      if (event.ok) accepted.push({ index, event: event.value });
      else results[index] = { eventId: String(draft.eventId), outcome: 'rejected', code: event.error.code, message: event.error.message };
    });

    const stored = await this.deps.responses.findByAttempt(attempt.attemptId);
    if (!stored.ok) return err(fromAssessment(stored.error));

    // The engine's union decides what is new, what is a replay and what reuses an id; an offender is refused alone.
    let live = accepted;
    let merged = mergeIncoming(attempt.attemptId, stored.value, live.map((entry) => entry.event));
    while (!merged.ok) {
      const offender = merged.error.eventId;
      for (const entry of live.filter((candidate) => candidate.event.eventId === offender)) {
        results[entry.index] = { eventId: offender, outcome: 'rejected', code: merged.error.code, message: merged.error.message };
      }
      live = live.filter((candidate) => candidate.event.eventId !== offender);
      merged = mergeIncoming(attempt.attemptId, stored.value, live.map((entry) => entry.event));
    }

    const appended = new Map<string, EventResult>();
    for (const event of merged.value.fresh) {
      const written = await this.deps.responses.append(event);
      if (written.ok) {
        appended.set(event.eventId, { eventId: event.eventId, outcome: written.value.afterSubmission ? 'late' : 'accepted' });
      } else if (written.error.code === 'CONFLICT') {
        appended.set(event.eventId, { eventId: event.eventId, outcome: 'rejected', code: 'EVENT_ID_REUSED_WITH_DIFFERENT_CONTENT', message: written.error.message });
      } else if (written.error.message.startsWith('assessment_slot_already_checked')) {
        appended.set(event.eventId, { eventId: event.eventId, outcome: 'rejected', code: 'SLOT_ALREADY_CHECKED', message: 'this question was checked, and a checked answer is final' });
      } else if (written.error.message.startsWith('assessment_attempt_not_accepting_responses')) {
        appended.set(event.eventId, { eventId: event.eventId, outcome: 'rejected', code: 'ATTEMPT_NOT_ACCEPTING_RESPONSES', message: 'the attempt stopped taking responses while this batch was in flight' });
      } else {
        // The store is failing, not the event: the device resends the whole batch, which is safe because it is idempotent.
        return err(fromAssessment(written.error));
      }
    }

    const firstSeen = new Set<string>();
    for (const entry of live) {
      const id = entry.event.eventId;
      const fresh = appended.get(id);
      if (fresh !== undefined && !firstSeen.has(id)) results[entry.index] = fresh;
      else results[entry.index] = { eventId: id, outcome: 'replayed' };
      firstSeen.add(id);
    }

    const final = results as readonly EventResult[];
    const acknowledged = [...new Set(final.filter((result) => result.outcome !== 'rejected').map((result) => result.eventId))];
    return ok(Object.freeze({ attemptId: attempt.attemptId, state: attempt.state, results: Object.freeze(final), acknowledged: Object.freeze(acknowledged) }));
  }
}

/**
 * Submits the attempt (M6-34), idempotent on the caller's key: the same key again returns the submission that exists
 * and changes nothing; a different key on a submitted attempt is a conflict.
 *
 * The reason is the caller's and is **never relabelled**. An `expiry` is true only if the deadline has passed, so one
 * sent before it is refused; a `manual` submission that arrives after the deadline is recorded as `manual`, with
 * `pastDeadline` set so the lateness is visible — not silently turned into an expiry, and not lost.
 *
 * The submission and the `AttemptSubmitted` event are one transaction, and a retry writes neither again (D60, closed).
 */
export class SubmitAttemptHandler implements Handler<SubmitAttempt, AttemptView> {
  readonly name = 'SubmitAttempt';
  readonly policy = SUBMIT_ATTEMPT_POLICY;

  constructor(private readonly deps: AttemptDependencies) {}

  async handle(command: SubmitAttempt, context: ApplicationContext): Promise<Result<AttemptView, ApplicationError>> {
    const denied = gate(this.policy, context);
    if (denied !== null) return err(denied);

    const owned = await ownAttempt(this.deps, command.attemptId, context);
    if (!owned.ok) return owned;
    const now = this.deps.clock.now().toISOString();

    if (owned.value.submission === null && command.reason === 'expiry' && !isExpired(owned.value, now)) {
      return err(applicationError('RuleViolation', 'SUBMISSION_EXPIRY_BEFORE_DEADLINE', 'an expiry submission is for an attempt whose deadline has passed', 'reason'));
    }

    const submitted = submitAttempt(owned.value, { reason: command.reason, idempotencyKey: command.idempotencyKey }, now);
    if (!submitted.ok) return err(fromAssessment(submitted.error));
    if (owned.value.submission !== null) return ok(toAttemptView(submitted.value, now)); // a replay: nothing to write

    // The state change and the event are one transaction: an attempt submitted is an attempt scoring will hear of (D60).
    const event = attemptSubmittedEvent(submitted.value, command.reason, now, context);
    const saved = await this.deps.attempts.save(submitted.value, 'in_progress', event);
    if (!saved.ok) {
      // A concurrent submit under the same key won: what it made is the answer.
      const current = await ownAttempt(this.deps, command.attemptId, context);
      if (current.ok) {
        const again = submitAttempt(current.value, { reason: command.reason, idempotencyKey: command.idempotencyKey }, now);
        if (again.ok && current.value.submission !== null) return ok(toAttemptView(again.value, now));
        if (!again.ok) return err(fromAssessment(again.error));
      }
      return err(fromAssessment(saved.error));
    }
    await record(this.deps, context, 'SubmitAttempt', saved.value.attemptId);
    return ok(toAttemptView(saved.value, now));
  }
}

/**
 * A score as the student sees it. Built from scoring's own read model, which carries no answer key, no correct option and no solution
 * — a score is explained by naming the rule that produced it, never by showing what the answer was — and marks as decimal text.
 */
export interface ResultScore {
  readonly scoreRecordId: string;
  readonly attemptId: string;
  readonly generation: number;
  readonly totalRaw: string;
  readonly totalMaxAvailable: string;
  readonly computedAt: string;
  readonly sectionScores: readonly unknown[];
  readonly itemOutcomes: readonly unknown[];
}

export interface AttemptResult {
  readonly attemptId: string;
  /** `pending` until a score record exists — including when scoring is failing and an operator has yet to look. */
  readonly status: 'pending' | 'scored';
  readonly score?: ResultScore;
}

/**
 * The student's own result (M6-41). The attempt must be theirs (someone else's is `404`) and submitted (otherwise `412`: there is
 * nothing to score). Scoring is asynchronous, so a submitted attempt with no score record is `pending`, not an error.
 */
export class GetAttemptResultHandler implements Handler<GetAttemptResult, AttemptResult> {
  readonly name = 'GetAttemptResult';
  readonly policy = GET_ATTEMPT_RESULT_POLICY;

  constructor(private readonly deps: Pick<AttemptDependencies, 'attempts' | 'scoreRecord'>) {}

  async handle(query: GetAttemptResult, context: ApplicationContext): Promise<Result<AttemptResult, ApplicationError>> {
    const denied = gate(this.policy, context);
    if (denied !== null) return err(denied);

    const owned = await ownAttempt(this.deps as AttemptDependencies, query.attemptId, context);
    if (!owned.ok) return owned;
    if (owned.value.state !== 'submitted') {
      return err(applicationError('PreconditionFailed', 'ATTEMPT_NOT_SUBMITTED', `a ${owned.value.state} attempt has no result`, 'state'));
    }

    const record = await this.deps.scoreRecord.handle({ attemptId: owned.value.attemptId, ownerUserId: owned.value.studentId }, context);
    if (record.ok) return ok(Object.freeze({ attemptId: owned.value.attemptId, status: 'scored' as const, score: record.value }));
    if (record.error.kind === 'NotFound') return ok(Object.freeze({ attemptId: owned.value.attemptId, status: 'pending' as const }));
    return err(record.error);
  }
}
