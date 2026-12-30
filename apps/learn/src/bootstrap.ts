import { GaveUpWaiting } from './api/within-time.js';
import type { AssessmentApi } from './api/assessment-api.js';
import { loadPackage, loadRunPackage, type PackageRefusal } from './package/load.js';
import type { Paper } from './package/types.js';
import { AttemptSession } from './session/attempt-session.js';
import { loadRecord } from './session/persistence.js';
import type { SessionPorts } from './session/ports.js';

/**
 * Brings the sitting up (M6-47, M6-48, M6-50, M7-56): the signed package, then the attempt — resumed if this device was already sitting it,
 * continued from the server's log if another device was (D68), created and started if neither.
 *
 * **The device is read first** (D67, DEC-M7-30, ADR-0055). What this device wrote down about the attempt survives an outage, so it is read before anything that needs the network:
 * it is the one thing the order of these calls must not make depend on the network being up. And **the package is verified before anything is created,
 * started or shown**, whatever the record says: an attempt must not begin on a paper nobody vouched for, and a record is carried on only against a
 * paper that verified and is of the form the record is. The package and its key come from the service worker's copy when the network is down; they are
 * verified from it as from the network.
 *
 * With the record and the package in hand the server is asked for the attempt, to take its deadline afresh so a reload never restarts the clock. If it
 * cannot be reached — the network is down, or the server is failing (5xx) — a record that says which form it is of and holds an offset to the server's
 * clock carries on from the device alone, against the deadline it wrote down. A refusal that is not an outage (the server answered and said no) is
 * not an outage and is not carried through — with one exception: a server that answers 404 for the record's attempt has never issued it (a device
 * carrying a record from another server, or from before a reset), the record cannot be reconciled with anything, and the sitting begins clean as it does for
 * a record of another form. If the record held events the server never had, the result says so (`discarded`, DEC-M7-34) and the screen tells the learner.
 */
export type BootResult =
  | { readonly kind: 'ready'; readonly session: AttemptSession; readonly form: Paper; readonly discarded?: DiscardedRecord; readonly grows?: boolean; readonly run?: RunKind }
  | { readonly kind: 'package-refused'; readonly refusal: PackageRefusal }
  | { readonly kind: 'cannot-start'; readonly reason: string };

/** What a practice run was asked to be, as the server says it: its strategy, and the topics it named. */
export interface RunKind {
  readonly strategy: string;
  readonly conceptIdentityIds: readonly string[];
}

/** A device record the server denied having an attempt for, and so was left behind (DEC-M7-34): what the learner could have lost by it. */
export interface DiscardedRecord {
  readonly attemptId: string;
  /** Events the device held that the server had neither acknowledged nor rejected. */
  readonly unsentEvents: number;
}

export interface BootParams {
  readonly api: AssessmentApi;
  readonly ports: SessionPorts;
  readonly formId: string;
  readonly sessionRef: string;
  readonly deviceRef: string;
  /** A key the student's tap on "begin" made, so a retried create returns the same attempt. */
  readonly idempotencyKey: string;
}

/** Whether a failure is the server being out of reach, as opposed to the server answering. `fetch` rejects with a `TypeError` when it cannot connect; a 5xx is a server that is down or failing. */
/** The server could not be reached or is failing, as against it having answered and refused: the connection is the reason, and the thing may be tried again. */
export function unreachable(error: unknown): boolean {
  if (error instanceof TypeError || error instanceof GaveUpWaiting) return true;
  const problem = error as { status?: unknown; problem?: { status?: unknown } };
  const status = problem.status ?? problem.problem?.status;
  return typeof status === 'number' && status >= 500;
}

/** Whether the server answered and does not have the attempt: 404 and nothing else, so a refusal (403), a conflict (409) or a failure (500) is still not this. */
function unknownToServer(error: unknown): boolean {
  const problem = error as { status?: unknown; problem?: { status?: unknown } };
  return (problem.status ?? problem.problem?.status) === 404;
}

export async function boot(params: BootParams): Promise<BootResult> {
  const { api, ports } = params;
  // A disk that cannot be read is a disk with nothing on it: the sitting begins from the server, which is the authority on the attempt (and the screen says if the disk then cannot be written).
  const activeId = await ports.records.active().catch(() => null);
  const record = activeId === null ? null : await loadRecord(ports.records, activeId).catch(() => null);

  const [response, key] = await Promise.all([api.getPackage(params.formId), api.getSigningKey()]);
  const loaded = await loadPackage(response, key);
  if (!loaded.ok) return { kind: 'package-refused', refusal: loaded.refusal };
  const formId = loaded.form.form.formId;

  let discarded: DiscardedRecord | undefined;
  if (record !== null) {
    let server: Awaited<ReturnType<AssessmentApi['getAttempt']>> | null = null;
    try {
      server = await api.getAttempt(record.attemptId);
    } catch (error) {
      // The server answered and has never heard of the attempt this device wrote down: the record cannot be reconciled with anything, so it is left behind
      // and a clean attempt begins below, as for a record of another form. What it held that the server never had is reported, not dropped silently.
      if (unknownToServer(error)) {
        const unsent = record.events.filter((event) => !record.acknowledgedIds.includes(event.eventId) && !record.rejectedIds.includes(event.eventId)).length;
        if (unsent > 0) discarded = { attemptId: record.attemptId, unsentEvents: unsent };
      } else if (unreachable(error) && record.formId === formId && record.serverOffsetMs !== null) {
        return { kind: 'ready', session: AttemptSession.resume({ record: { ...record, formId, serverOffsetMs: record.serverOffsetMs }, server: null }, ports), form: loaded.form };
      } else {
        throw error;
      }
    }
    if (server !== null && server.formId === formId && (server.state === 'in_progress' || server.state === 'submitted')) {
      return { kind: 'ready', session: AttemptSession.resume({ record, server }, ports), form: loaded.form };
    }
  }

  const created = await api.createAttempt(params.formId, params.sessionRef, params.idempotencyKey);
  const started = await api.startAttempt(created.attemptId);
  if (started.deadline === null) return { kind: 'cannot-start', reason: 'the server did not give a deadline' };
  // An attempt that already has a log — this is a second device, or this one after its storage was cleared — carries on from it and its numbering (D68).
  const held = await api.getAttempt(started.attemptId);
  if (held.events.length > 0) {
    return { kind: 'ready', session: AttemptSession.resume({ record: null, server: held, deviceRef: params.deviceRef }, ports), form: loaded.form, ...(discarded === undefined ? {} : { discarded }) };
  }
  return {
    kind: 'ready',
    session: AttemptSession.begin(
      { attemptId: started.attemptId, formId, deviceRef: params.deviceRef, intervalCapMs: started.intervalCapMs, deadline: started.deadline, serverNow: started.serverNow },
      ports,
    ),
    form: loaded.form,
    ...(discarded === undefined ? {} : { discarded }),
  };
}

export interface BootPracticeParams {
  readonly api: AssessmentApi;
  readonly ports: SessionPorts;
  readonly attemptId: string;
  readonly deviceRef: string;
}

/**
 * Brings a practice run up to be sat (M8-24, closes D87; ADR-0061, DEC-M8-15 in docs/IMPLEMENTATION-DECISIONS.md): the signed package of the run, then the attempt, resumed if this device was already sitting it.
 *
 * It is the same order as a paper's and for the same reasons. **The device is read first**, because what it wrote down survives an outage; **the package is verified before anything is shown or started**, and
 * it must be this run's; and then the server is asked for the attempt. A run has no deadline and no window, so there is nothing to resume a clock against: it is carried on from this device's log and the server's,
 * joined by event id, whichever has more. If the server cannot be reached and this device holds a record of this run, it carries on from the record alone, and what it sends waits for the connection; a run begun online
 * and finished with the connection gone loses no answer for the same reason a paper does, and by the same code (D107 and the response log's writer are not rebuilt here). A run the server has never heard of, or that is someone
 * else's, is not started: the server answers 404 for both, and the screen says so.
 */
export async function bootPractice(params: BootPracticeParams): Promise<BootResult> {
  const { api, ports, attemptId } = params;
  const stored = await loadRecord(ports.records, attemptId).catch(() => null);
  // a record of a practice run has no form; one that names a form is another thing under the same id, and is not carried on
  const record = stored !== null && stored.formId === null ? stored : null;

  const [response, key] = await Promise.all([api.getPracticePackage(attemptId), api.getSigningKey()]);
  const loaded = await loadRunPackage(response, key, attemptId);
  if (!loaded.ok) return { kind: 'package-refused', refusal: loaded.refusal };

  let server: Awaited<ReturnType<AssessmentApi['getAttempt']>>;
  try {
    server = await api.getAttempt(attemptId);
  } catch (error) {
    if (unreachable(error) && record !== null && record.serverOffsetMs !== null) {
      // the strategy is the server's word and it could not be asked: a run is not offered more questions on a guess (adding needs the connection in any case)
      return { kind: 'ready', session: AttemptSession.resume({ record: { ...record, serverOffsetMs: record.serverOffsetMs }, server: null }, ports), form: loaded.paper, grows: false };
    }
    if (unknownToServer(error)) return { kind: 'cannot-start', reason: 'there is no such run' };
    throw error;
  }
  if (server.mode !== 'practice') return { kind: 'cannot-start', reason: 'that is not a practice run' };
  if (server.state === 'created') {
    await api.startAttempt(attemptId);
    server = await api.getAttempt(attemptId);
  }
  if (server.state !== 'in_progress' && server.state !== 'submitted') return { kind: 'cannot-start', reason: `the run is ${server.state.replace('_', ' ')}` };
  const session = record !== null ? AttemptSession.resume({ record, server }, ports) : AttemptSession.resume({ record: null, server, deviceRef: params.deviceRef }, ports);
  // Only a run the server says is of a strategy that can be added to is offered more questions: the diagnostic (`breadth`) is a fixed length (FR-STU-03 rule 1), and a server that does not say is not guessed at.
  const strategy = server.selectionStrategy;
  return { kind: 'ready', session, form: loaded.paper, grows: strategy !== null && strategy !== 'breadth', ...(strategy === null ? {} : { run: { strategy, conceptIdentityIds: server.conceptIdentityIds } }) };
}
