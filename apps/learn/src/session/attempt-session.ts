import {
  acknowledge,
  advance,
  captureResponse,
  createAttempt,
  createSyncQueue,
  enqueue,
  logFromEvents,
  mergeLogs,
  nextBatch,
  projectAttempt,
  recordFailure,
  remainingMs,
  resumeSync,
  startAttempt,
  startTimer,
  submitAttempt,
  syncStatus,
  type Attempt,
  type AttemptTimer,
  type Projection,
  type ResponseAnswer,
  type ResponseEvent,
  type SubmissionReason,
  type SyncQueue,
  type SyncStatus,
} from '@questionbank/attempt-engine';
import type { AttemptWithLogDto, ResultDto, SlotCheckDto } from '../api/schemas.js';
import type { SessionRecord } from './persistence.js';
import { DEFAULT_DURABILITY_GRACE_MS, type SessionPorts } from './ports.js';
import { RecordWriter } from './record-writer.js';

/**
 * The learner's attempt on this device (M6-47): **the one place its state lives, and all of it is the engine's.**
 *
 * The response log, the attempt's state, the queue of what is still unsent and the timer are the attempt engine's values, held here
 * in private fields and changed only by calling the engine's functions. Nothing a screen shows about the attempt is kept anywhere
 * else: the answers are the engine's projection, the question on screen is the slot of the log's open visit, the time left is the
 * engine's timer read at the clock's moment, whether it is synced is the engine's `syncStatus`. A component reads a snapshot of
 * these and calls the actions below; it keeps no copy, so it cannot disagree with the engine and cannot lose what the engine holds.
 *
 * The projection uses `intervalCapMs` **as the server pinned it**, given at the start and never chosen here.
 *
 * Time is the clock port's monotonic reading, never the wall clock; the network is the transport port; the disk is the storage
 * port. `pump()` is how the outside world says "some time has passed": it advances the timer, submits at the deadline, and sends
 * what is due. Nothing in this class sets a timer of its own.
 */
/**
 * How long a submitted attempt's result is waited for, asking by itself with a growing gap (Track P, P-3), before the session stops and leaves it to the learner. Scoring is the server's and normally takes
 * seconds; a minute without it is a fault or an outage, which a button and a sentence say better than a screen that is still asking.
 */
export const RESULT_GIVE_UP_MS = 60_000;
/** The gap before the first ask and after it doubling, up to the longest. */
const RESULT_FIRST_GAP_MS = 1_000;
const RESULT_LONGEST_GAP_MS = 8_000;

/** What a learner is told when a question cannot be checked yet because the answer has not reached the server. */
export const OFFLINE_CHECK = 'Your answer is saved on this device. It can be checked when your connection is back.';

export type Phase = 'in_progress' | 'submitting' | 'submitted';

/**
 * **When an answer is on disk, and what is done until it is (M8-15).** An answer is in the engine's state and on the screen the moment it is given; the screen never waits for the disk.
 * Writing it down is handed to a writer (`record-writer.ts`) that keeps one commit in flight and puts everything that changed meanwhile in the next. An event goes on to be *sent* only once
 * the commit that holds it has resolved, which is when it is on disk (IndexedDB, strict durability): sent first, a kill before the commit would leave the server with an event the
 * device had forgotten, and the device would number its next event after the last it remembered. Until then it is `unsaved`, which the screen says in words and the snapshot counts.
 *
 * **If a write fails after the screen took the answer** (the disk is full, or the browser will not give a store) the answer is not lost and not held back: it stays in the engine's state,
 * the snapshot says `storageError`, the screen tells the learner this device is not keeping their answers and to keep the page open, and the events are sent as they are made. The server
 * is then the only other holder; sending is the safer of the two ways to be wrong. A write that later succeeds clears the note. **A submission does not wait for ever on a disk that
 * does not answer:** after `durabilityGraceMs` of the monotonic clock it goes with the answers it has sent, and the rest are sent as unsaved events.
 */

export interface SessionSnapshot {
  readonly attemptId: string;
  readonly phase: Phase;
  /** The engine's projection of the log, over the cap the server pinned. */
  readonly projection: Projection;
  /** The slot with an open visit in the log, or `null` between questions. */
  readonly currentSlot: string | null;
  /** `null` for an untimed attempt, a practice run: there is no clock to show and none that submits it. */
  readonly remainingMs: number | null;
  /** The engine's own account of whether what was captured has been sent. */
  readonly sync: SyncStatus;
  readonly pending: number;
  /** Events the server refused for good; they stay in the log and are not sent again. */
  readonly rejected: number;
  /** Answers given and shown but not yet on the disk: not yet sent, either (M8-15). */
  readonly unsaved: number;
  /** Set while the device is failing to keep the log: its words, for the learner to be told. `null` while it is keeping it. */
  readonly storageError: string | null;
  readonly submission: { readonly reason: SubmissionReason } | null;
  readonly intervalCapMs: number;
  readonly result: ResultDto | null;
  /** The last thing that stopped a submission going through, for a person to read; `null` once it does. */
  readonly submissionNote: string | null;
  /**
   * The questions of a practice run that have been checked, by slot, and what the server said of each (ADR-0066). A checked question's answer is final: the session takes no further answer for it,
   * so what a screen locks is what is listed here. Empty for a paper, which is never checked.
   */
  readonly checks: Readonly<Record<string, SlotCheckDto>>;
  /** Slots the server says were checked (on another device, say) whose check this device has not yet fetched: locked all the same. */
  readonly locked: readonly string[];
  /** True once a submitted attempt's result has not come after {@link RESULT_GIVE_UP_MS}: the session stops asking, and the screen says so and offers to ask again. */
  readonly resultStopped: boolean;
}

export interface SessionStart {
  readonly attemptId: string;
  /** The form the attempt is of, or `null` for a practice run, which has none: written down, so a reopened app can tell with no server to ask whether its record is for the paper in front of it. */
  readonly formId: string | null;
  readonly deviceRef: string;
  /** From the attempt response — read, not chosen. */
  readonly intervalCapMs: number;
  /** The server's deadline and the server's reading of its clock when it said so: what is left is their difference. `null` for a practice run, which has none. */
  readonly deadline: string | null;
  readonly serverNow: string;
}

/** A record this device wrote with the two facts an offline resume needs: which paper it is of, and the offset to the server's clock. */
export type OfflineResumable = SessionRecord & { readonly formId: string | null; readonly serverOffsetMs: number };

/**
 * What an attempt is resumed from. Three ways, and one rule for all of them: **the log the session holds is the union (by event id) of what this
 * device wrote down and what the server holds**, built by the engine's own merge, and every number the session gives an event after that is read
 * from it.
 *
 *  - this device's record and a fresh read of the attempt: the deadline is the server's, so a reload resumes against it and does not restart it;
 *  - this device's record alone, the server unreachable (D67): the deadline is the one written down, read against this device's wall clock moved by the offset taken at the last contact;
 *  - no record, the server's read alone (D68): a second device, or this one after its storage was cleared, carries on from the server's log and its numbering.
 */
export type ResumeFromRecord =
  | { readonly record: SessionRecord; readonly server: AttemptWithLogDto }
  | { readonly record: OfflineResumable; readonly server: null }
  | { readonly record: null; readonly server: AttemptWithLogDto; readonly deviceRef: string };

/** A new attempt, started. The engine always starts a created one, so there is no refusal to handle. */
function freshAttempt(attemptId: string): Attempt {
  return (startAttempt(createAttempt(attemptId)) as { attempt: Attempt }).attempt;
}

function lastSequence(attempt: Attempt): number {
  return attempt.log.events.at(-1)?.sequence ?? 0;
}

/** What the engine's timer is given for an attempt with no deadline: longer than any sitting, so it never reaches zero. It is never shown (`remainingMs` is `null`) and never submits. */
const UNTIMED_MS = Number.MAX_SAFE_INTEGER;

export class AttemptSession {
  #attempt: Attempt;
  #queue: SyncQueue;
  #timer: AttemptTimer;
  #phase: Phase;
  #acknowledged = new Set<string>();
  #rejected = new Set<string>();
  #result: ResultDto | null = null;
  #note: string | null = null;
  #sending = false;
  #listeners = new Set<() => void>();
  #cached: SessionSnapshot | null = null;
  #serverOffsetMs: number | null;
  /** Events captured and not yet on disk, in the order they were captured. */
  #unsaved = new Map<string, ResponseEvent>();
  #storageError: string | null = null;
  #waitedFor: number | null = null;
  #checks = new Map<string, SlotCheckDto>();
  /** Checked on the server, not yet read here: the answer is final and the screen is locked, and the check is fetched when the server can be reached. */
  #unfetched = new Set<string>();
  /** The monotonic moment the result began to be waited for, and the one before which it is not asked again; `null` until the first ask is due. */
  #resultSince: number | null = null;
  #resultNextAt = 0;
  #resultGap = RESULT_FIRST_GAP_MS;
  #resultStopped = false;
  readonly #writer: RecordWriter;

  private constructor(
    private readonly init: { readonly attemptId: string; readonly formId: string | null; readonly deviceRef: string; readonly intervalCapMs: number; readonly deadline: string | null },
    serverOffsetMs: number | null,
    private readonly ports: SessionPorts,
    attempt: Attempt,
    timer: AttemptTimer,
    phase: Phase,
  ) {
    this.#attempt = attempt;
    this.#serverOffsetMs = serverOffsetMs;
    this.#timer = timer;
    this.#phase = phase;
    this.#queue = createSyncQueue(init.attemptId, ports.syncPolicy);
    this.#writer = new RecordWriter(ports.records, {
      onDurable: (ids) => this.#savedToDisk(ids),
      onFailure: (error) => this.#failedToSave(error),
      onRecovered: () => {
        this.#storageError = null;
        this.#changed(false);
      },
    });
  }

  /** A new attempt that has just been started on the server. */
  static begin(start: SessionStart, ports: SessionPorts): AttemptSession {
    const session = new AttemptSession(
      { attemptId: start.attemptId, formId: start.formId, deviceRef: start.deviceRef, intervalCapMs: start.intervalCapMs, deadline: start.deadline },
      Date.parse(start.serverNow) - ports.wall.now(),
      ports,
      freshAttempt(start.attemptId),
      AttemptSession.timerFor(start.deadline, start.serverNow, ports),
      'in_progress',
    );
    session.#persist();
    return session;
  }

  /**
   * An attempt carried on from what was written down, from the server's log, or both (`ResumeFromRecord`). **The deadline is the server's whenever the
   * server could be asked**, and the time left is the difference between it and the server's own reading of its clock — so a reload resumes against the
   * same deadline and never restarts it, however long the app was closed. When it could not be asked the stand-in is the device's wall clock moved by the
   * offset taken at the last contact (D67): it is read once, here, and the timer runs on the monotonic clock from then on, so it can only be wrong by what
   * the wall clock did in between, and the server decides at submission whatever it said.
   */
  static resume(source: ResumeFromRecord, ports: SessionPorts): AttemptSession {
    const { record, server } = source;
    const attemptId = record === null ? server.attemptId : record.attemptId;
    let current = freshAttempt(attemptId);
    for (const event of record?.events ?? []) {
      const captured = captureResponse(current, event);
      if (!captured.ok) throw new Error(`the stored log does not rebuild: ${captured.reason}`);
      current = captured.attempt;
    }
    // The server's log joins the device's by the engine's merge (REL-06): set union by event id, in the canonical order, so the last sequence of the
    // result is the last number either of them used and the next event is numbered after it.
    // The wire's event is the engine's, field for field (`attemptWithLogSchema`); the cast is the one place the two are said to be the same.
    const held = logFromEvents(attemptId, (server?.events ?? []) as readonly ResponseEvent[]);
    if (!held.ok) throw new Error(`the server's log does not rebuild: ${held.reason}`);
    const merged = mergeLogs(current.log, held.log);
    if (!merged.ok) throw new Error(`the stored log and the server's do not merge: ${merged.reason}`);
    current = { ...current, log: merged.log };

    const submitted = (record?.submissionReason ?? null) !== null || server?.state === 'submitted';
    if (submitted) {
      const reason = record?.submissionReason ?? server?.submission?.reason ?? 'manual';
      // An in-progress attempt with no submission always takes one, so the result is the attempt.
      current = (submitAttempt(current, { reason, idempotencyKey: `submission:${attemptId}` }) as { attempt: Attempt }).attempt;
    }
    // A practice run has no deadline because it has no duration, and that is said by the attempt (`durationMs: null`) or by the record that wrote it down (`deadline: null`). It is not the same as a
    // timed attempt the server reports no deadline for, which falls back to the record's, or to nothing and cannot be resumed.
    const untimed = server === null ? record.deadline === null : server.durationMs === null;
    const deadline = untimed ? null : (server?.deadline ?? record?.deadline);
    if (deadline === undefined) throw new Error('the attempt has no deadline to resume against');
    const offset = server === null ? record.serverOffsetMs : Date.parse(server.serverNow) - ports.wall.now();
    const session = new AttemptSession(
      { attemptId, formId: record?.formId ?? server?.formId ?? null, deviceRef: record === null ? source.deviceRef : record.deviceRef, intervalCapMs: server === null ? record.intervalCapMs : server.intervalCapMs, deadline },
      offset,
      ports,
      current,
      server === null ? AttemptSession.timerAgainstWall(deadline, offset, ports) : AttemptSession.timerFor(deadline, server.serverNow, ports),
      server?.state === 'submitted' ? 'submitted' : submitted ? 'submitting' : 'in_progress',
    );
    session.#acknowledged = new Set([...(record?.acknowledgedIds ?? []), ...(server?.events ?? []).map((event) => event.eventId)]);
    session.#rejected = new Set(record?.rejectedIds ?? []);
    for (const check of record?.checks ?? []) session.#checks.set(check.slotId, check);
    for (const slotId of server?.checkedSlotIds ?? []) if (!session.#checks.has(slotId)) session.#unfetched.add(slotId);
    // what was read from the disk is on it: the writer writes only what differs from that, and these events may be sent at once
    if (record !== null) session.#writer.adopt(record);
    for (const event of current.log.events) {
      if (!session.#acknowledged.has(event.eventId) && !session.#rejected.has(event.eventId)) session.#enqueue(event);
    }
    // The app died or was closed with a question open. Its clock's origin has moved, so the old visit can be measured against nothing:
    // visiting again closes it the way the engine defines (a second visit with no leave counts the first as nothing), and the time
    // the app was not running is never counted towards the item, whatever the cap.
    const open = session.#openVisit();
    if (open !== null && session.#phase === 'in_progress') session.#record('visit', open);
    session.#persist();
    return session;
  }

  /** The time left against the device's wall clock moved by an offset taken earlier: the stand-in for the server's reading when there is none to ask. */
  private static timerAgainstWall(deadline: string | null, offsetMs: number, ports: SessionPorts): AttemptTimer {
    if (deadline === null) return startTimer(UNTIMED_MS, ports.clock.now());
    const left = Date.parse(deadline) - (ports.wall.now() + offsetMs);
    return startTimer(left, ports.clock.now());
  }

  private static timerFor(deadline: string | null, serverNow: string, ports: SessionPorts): AttemptTimer {
    if (deadline === null) return startTimer(UNTIMED_MS, ports.clock.now());
    const left = Math.max(0, Date.parse(deadline) - Date.parse(serverNow));
    return startTimer(left, ports.clock.now());
  }

  /* ---------------------------------------------------------------- reading */

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  /** Stable between changes, so a React store can compare it by identity. Everything in it is derived from the engine's values. */
  getSnapshot(): SessionSnapshot {
    if (this.#cached === null) this.#cached = this.#derive();
    return this.#cached;
  }

  #derive(): SessionSnapshot {
    const now = this.ports.clock.now();
    return Object.freeze({
      attemptId: this.init.attemptId,
      phase: this.#phase,
      projection: projectAttempt(this.#attempt, { intervalCapMs: this.init.intervalCapMs }),
      currentSlot: this.#openVisit(),
      remainingMs: this.init.deadline === null ? null : remainingMs(this.#timer, now),
      sync: syncStatus(this.#queue, now),
      pending: this.#queue.pending.length,
      rejected: this.#rejected.size,
      unsaved: this.#unsaved.size,
      storageError: this.#storageError,
      submission: this.#attempt.submission === null ? null : Object.freeze({ reason: this.#attempt.submission.reason }),
      intervalCapMs: this.init.intervalCapMs,
      result: this.#result,
      submissionNote: this.#note,
      checks: Object.freeze(Object.fromEntries(this.#checks)),
      locked: Object.freeze([...this.#unfetched]),
      resultStopped: this.#resultStopped,
    });
  }

  /** Whether a slot is flagged, from the log: the last flag or unflag for it. */
  isFlagged(slot: string): boolean {
    return this.getSnapshot().projection.slots.find((entry) => entry.slot === slot)?.flagged ?? false;
  }

  /** The slot of the log's last visit, if no leave has followed it. */
  #openVisit(): string | null {
    for (let index = this.#attempt.log.events.length - 1; index >= 0; index -= 1) {
      const event = this.#attempt.log.events[index]!;
      if (event.kind === 'leave') return null;
      if (event.kind === 'visit') return event.slot;
    }
    return null;
  }

  /* ---------------------------------------------------------------- acting */

  /** Moves to a question: leaving the one on screen and visiting the next, as two events, so time on item is the engine's to compute. */
  goTo(slot: string): void {
    const open = this.#openVisit();
    if (open === slot) return;
    if (open !== null) this.#record('leave', open);
    this.#record('visit', slot);
  }

  /** Leaves the question on screen without visiting another: the learner went to the palette, or put the app away. */
  leave(): void {
    const open = this.#openVisit();
    if (open !== null) this.#record('leave', open);
  }

  /** Records an answer: the first for a slot is a `select`, a later one a `change`, as the engine's projection defines them. */
  select(slot: string, answer: ResponseAnswer): void {
    if (this.#final(slot)) return;
    const existing = this.getSnapshot().projection.slots.find((entry) => entry.slot === slot);
    this.#record(existing === undefined || existing.answer === null ? 'select' : 'change', slot, answer);
  }

  clear(slot: string): void {
    if (this.#final(slot)) return;
    this.#record('clear', slot);
  }

  /** Gives up on a question: a `skip`, which carries no answer and releases the question's solution (FRS 277) without being a response. */
  skip(slot: string): void {
    if (this.#final(slot)) return;
    this.#record('skip', slot);
  }

  /** Whether a slot's answer can no longer change: it was checked, here or where the server says (ADR-0066). The server refuses the event too; this is so none is made. */
  #final(slot: string): boolean {
    return this.#checks.has(slot) || this.#unfetched.has(slot);
  }

  /**
   * Checks a question of a practice run (ADR-0066), which makes its answer final. **Every answer is sent first**: the server judges what its log holds, and an answer it has not been given
   * is not judged. With no connection the answer stays saved and nothing is locked; the words say so and that it can be checked when the connection is back. A question already checked is not asked again.
   */
  async check(slot: string): Promise<SlotCheckDto> {
    const held = this.#checks.get(slot);
    if (held !== undefined) return held;
    if (this.#phase !== 'in_progress') throw new Error('This run is finished, so a question cannot be checked.');
    // a person asked: forget any back-off from an earlier failure and try now
    this.#queue = resumeSync(this.#queue);
    await this.#writer.idle();
    await this.#send();
    if (this.#unsaved.size > 0 || this.#queue.pending.length > 0) throw new Error(OFFLINE_CHECK);
    let told: SlotCheckDto;
    try {
      told = await this.ports.transport.checkSlot(this.init.attemptId, slot);
    } catch (error) {
      const status = (error as { status?: unknown; problem?: { status?: unknown } }).status ?? (error as { problem?: { status?: unknown } }).problem?.status;
      if (error instanceof TypeError || (typeof status === 'number' && status >= 500)) throw new Error(OFFLINE_CHECK);
      throw error instanceof Error ? error : new Error('This question could not be checked.');
    }
    this.#checks.set(slot, told);
    this.#unfetched.delete(slot);
    this.#changed();
    return told;
  }

  /** Reads the checks the server holds that this device does not: asked again at every pump until it has them, and then not at all. */
  async #fetchChecks(): Promise<void> {
    for (const slot of [...this.#unfetched]) {
      try {
        this.#checks.set(slot, await this.ports.transport.checkSlot(this.init.attemptId, slot));
        this.#unfetched.delete(slot);
        this.#changed();
      } catch {
        return; // out of reach: the slot stays locked, and the next pump asks again
      }
    }
  }

  flag(slot: string, on: boolean): void {
    this.#record(on ? 'flag' : 'unflag', slot);
  }

  #record(kind: ResponseEvent['kind'], slot: string, answer?: ResponseAnswer): void {
    const base = {
      eventId: this.ports.newId(),
      attemptId: this.init.attemptId,
      slot,
      sequence: lastSequence(this.#attempt) + 1,
      monotonicMs: Math.round(this.ports.clock.now()),
    };
    const event = (answer === undefined ? { ...base, kind } : { ...base, kind, answer }) as ResponseEvent;
    const captured = captureResponse(this.#attempt, event);
    if (!captured.ok) return; // not in progress: the engine takes no response, and says so by taking none
    this.#attempt = captured.attempt;
    // on the screen now; sent once it is on disk (`#savedToDisk`), or at once if the disk is failing (`#storageError`)
    if (this.#storageError === null) this.#unsaved.set(event.eventId, event);
    else this.#enqueue(event);
    this.#changed();
  }

  #savedToDisk(ids: readonly string[]): void {
    for (const id of ids) {
      const event = this.#unsaved.get(id);
      if (event === undefined) continue;
      this.#unsaved.delete(id);
      this.#enqueue(event);
    }
    this.#changed(false);
  }

  #failedToSave(error: unknown): void {
    this.#storageError = error instanceof Error && error.message !== '' ? error.message : 'this device could not keep the answers';
    this.#sendUnsaved();
    this.#changed(false);
  }

  /** The disk is not keeping the log, so the answers it has not kept are sent as they are: the server is then their only other holder, and holding them back would lose them. */
  #sendUnsaved(): void {
    for (const event of this.#unsaved.values()) this.#enqueue(event);
    this.#unsaved.clear();
  }

  /** Resolves once everything the session has taken is on disk, or the disk has said it cannot. For a caller that is about to leave, and for tests. */
  async saved(): Promise<void> {
    await this.#writer.idle();
  }

  #enqueue(event: ResponseEvent): void {
    const queued = enqueue(this.#queue, event);
    if (queued.ok) this.#queue = queued.queue;
  }

  /* ---------------------------------------------------------------- time passing */

  /**
   * "Some time has passed." Advances the timer, submits at the deadline, and sends what is due. The learner's device may have been
   * asleep, backgrounded or reloaded: none of that extends the deadline, which is the server's and is re-read on resume.
   */
  async pump(): Promise<void> {
    this.#writer.kick(); // a commit that failed is tried again at every pump
    const now = this.ports.clock.now();
    this.#timer = advance(this.#timer, now);
    this.#changed(false);
    if (this.#phase === 'in_progress' && remainingMs(this.#timer, now) === 0) {
      // The local timer says time is up; the server's clock decides. If the server can be asked and says time remains — this clock ran
      // ahead of it, or jumped — the timer is set to what the server says is left and the learner carries on.
      const left = await this.#serverRemainingMs();
      if (left !== null && left > 0) {
        this.#timer = startTimer(left, this.ports.clock.now());
        this.#changed(false);
        await this.#sendWhatIsSaved();
        return;
      }
      await this.submit('expiry');
      return;
    }
    if (this.#phase === 'submitting') await this.#finishSubmission();
    else if (this.#phase === 'submitted') await this.#waitForResult();
    else {
      await this.#sendWhatIsSaved();
      if (this.#phase === 'in_progress' && this.#unfetched.size > 0) await this.#fetchChecks();
    }
  }

  /**
   * Sends what is due, after the commit in flight lands, so that what that commit holds is due too. Waiting on the disk here holds up only this send: the timer was advanced before it,
   * and the next pump runs whether or not this one has returned.
   */
  async #sendWhatIsSaved(): Promise<void> {
    await this.#writer.idle();
    await this.#send();
  }

  /**
   * How long the server says is left, from its own reading of its own clock: `null` when it cannot be asked, or has no deadline for this
   * attempt, in which case the local timer stands (the stricter of the two governs, and the server re-validates at submission).
   */
  async #serverRemainingMs(): Promise<number | null> {
    try {
      const server = await this.ports.transport.getAttempt(this.init.attemptId);
      if (server.state !== 'in_progress' || server.deadline === null) return null;
      // A contact: the offset between the two clocks is taken afresh, so a reopen with no server to ask stands in for it with the latest.
      this.#serverOffsetMs = Date.parse(server.serverNow) - this.ports.wall.now();
      this.#persist();
      return Date.parse(server.deadline) - Date.parse(server.serverNow);
    } catch {
      return null;
    }
  }

  /** A person asked, or the network came back: forget the back-off and try now. */
  async syncNow(): Promise<void> {
    this.#queue = resumeSync(this.#queue);
    this.#changed(false);
    if (this.#phase === 'submitting') await this.#finishSubmission();
    else await this.#sendWhatIsSaved();
  }

  async #send(): Promise<void> {
    if (this.#sending) return;
    this.#sending = true;
    try {
      for (;;) {
        const now = this.ports.clock.now();
        const batch = nextBatch(this.#queue, now);
        if (batch.length === 0) return;
        try {
          const answered = await this.ports.transport.sendEvents(this.init.attemptId, this.init.deviceRef, batch);
          // A refused event is final: the verdict does not change by asking again. It stays in the log; it leaves the queue.
          for (const id of answered.rejected) this.#rejected.add(id);
          for (const id of answered.acknowledged) this.#acknowledged.add(id);
          this.#queue = acknowledge(this.#queue, [...answered.acknowledged, ...answered.rejected]);
          this.#changed();
          if (answered.acknowledged.length + answered.rejected.length === 0) return;
        } catch {
          this.#queue = recordFailure(this.#queue, this.ports.clock.now());
          this.#changed();
          return;
        }
      }
    } finally {
      this.#sending = false;
    }
  }

  /* ---------------------------------------------------------------- submitting */

  /**
   * Submits. The engine takes the submission first, so nothing more is captured; then what is unsent is sent; then the server is told.
   * The reason is the caller's and goes through as it is: `expiry` for the deadline, `manual` for the learner's own.
   */
  async submit(reason: SubmissionReason): Promise<void> {
    if (this.#phase === 'submitted') return;
    if (this.#attempt.submission === null) {
      // An attempt with no submission is in progress (a submitted one has one), and an in-progress attempt always takes it.
      this.#attempt = (submitAttempt(this.#attempt, { reason, idempotencyKey: `submission:${this.init.attemptId}` }) as { attempt: Attempt }).attempt;
      this.#phase = 'submitting';
      this.#changed();
    }
    await this.#writer.idle();
    await this.#finishSubmission();
  }

  async #finishSubmission(): Promise<void> {
    if (this.#unsaved.size > 0) {
      // Answers not yet on disk are not yet sent, and a paper is not handed in with answers behind it. A disk that never answers cannot hold it in for ever.
      const now = this.ports.clock.now();
      this.#waitedFor ??= now;
      if (now - this.#waitedFor < (this.ports.durabilityGraceMs ?? DEFAULT_DURABILITY_GRACE_MS)) return;
      this.#sendUnsaved();
    }
    await this.#send();
    if (this.#queue.pending.length > 0) return; // still offline or backing off: tried again at the next pump
    // Only reached with a submission in hand: `submit` takes it first, and a resumed attempt is rebuilt with it.
    const submission = this.#attempt.submission as NonNullable<Attempt['submission']>;
    try {
      await this.ports.transport.submit(this.init.attemptId, submission.reason, submission.idempotencyKey);
      this.#phase = 'submitted';
      this.#note = null;
      this.#changed();
    } catch (error) {
      // Not final: an expiry sent a hair before the server's own deadline is refused, and offline it simply does not arrive. Tried again.
      this.#note = error instanceof Error ? error.message : 'the submission has not reached the server yet';
      this.#changed();
    }
  }

  /** A person asked: the wait begins again, and the result is asked for at once. */
  async refreshResult(): Promise<void> {
    if (this.#phase !== 'submitted') return;
    this.#resultSince = this.ports.clock.now();
    this.#resultNextAt = 0;
    this.#resultGap = RESULT_FIRST_GAP_MS;
    this.#resultStopped = false;
    await this.#waitForResult();
  }

  /**
   * Asks for the result of a submitted attempt by itself, from the pump, with a gap that doubles up to a longest one, until it is scored. After {@link RESULT_GIVE_UP_MS} it stops and the snapshot says so,
   * and does not ask again until a person does (`refreshResult`). A result that is there is not asked for again.
   */
  async #waitForResult(): Promise<void> {
    if (this.#result?.status === 'scored' || this.#resultStopped) return;
    const now = this.ports.clock.now();
    this.#resultSince ??= now;
    if (now - this.#resultSince >= RESULT_GIVE_UP_MS) {
      this.#resultStopped = true;
      this.#changed(false);
      return;
    }
    if (now < this.#resultNextAt) return;
    this.#resultNextAt = now + this.#resultGap;
    this.#resultGap = Math.min(this.#resultGap * 2, RESULT_LONGEST_GAP_MS);
    try {
      this.#result = await this.ports.transport.getResult(this.init.attemptId);
      this.#changed(false);
    } catch {
      // not ready, or not reachable: asked again after the gap
    }
  }

  /* ---------------------------------------------------------------- bookkeeping */

  #record_(): SessionRecord {
    return {
      version: 1,
      attemptId: this.init.attemptId,
      deviceRef: this.init.deviceRef,
      intervalCapMs: this.init.intervalCapMs,
      deadline: this.init.deadline,
      formId: this.init.formId,
      serverOffsetMs: this.#serverOffsetMs,
      submissionReason: this.#attempt.submission?.reason ?? null,
      events: this.#attempt.log.events,
      acknowledgedIds: [...this.#acknowledged],
      rejectedIds: [...this.#rejected],
      ...(this.#checks.size === 0 ? {} : { checks: [...this.#checks.values()] }),
    };
  }

  #persist(): void {
    const record = this.#record_();
    this.ports.observe?.(record);
    this.#writer.write(record);
  }

  #changed(persist = true): void {
    this.#cached = null;
    if (persist) this.#persist();
    for (const listener of this.#listeners) listener();
  }
}

