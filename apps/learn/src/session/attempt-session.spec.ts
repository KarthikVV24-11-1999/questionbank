import { describe, expect, it } from 'vitest';
import { attemptDto, attemptWithLogDto, aRig, stored, type MemoryRecords } from '../testing/fakes.js';
import type { SessionRecord } from './persistence.js';
import { AttemptSession, OFFLINE_CHECK } from './attempt-session.js';

const START = {
  formId: 'form-1',
  attemptId: 'att-1',
  deviceRef: 'device-a',
  intervalCapMs: 90_000,
  deadline: '2026-10-21T11:30:00.000Z',
  serverNow: '2026-10-21T08:30:00.000Z',
};
const THREE_HOURS = 3 * 3_600_000;

function begin(overrides: Parameters<typeof aRig>[0] = {}, start = START) {
  const rig = aRig(overrides);
  return { ...rig, session: AttemptSession.begin(start, rig.ports) };
}

describe('beginning an attempt', () => {
  it('holds a fresh engine attempt: nothing answered, nothing unsent, the time the server left', async () => {
    const { session } = begin();
    const snapshot = session.getSnapshot();
    expect(snapshot).toMatchObject({ attemptId: 'att-1', phase: 'in_progress', currentSlot: null, pending: 0, rejected: 0, sync: 'idle', submission: null, result: null, submissionNote: null });
    expect(snapshot.remainingMs).toBe(THREE_HOURS);
    expect(snapshot.projection.slots).toEqual([]);
    expect(Object.isFrozen(snapshot)).toBe(true);
  });

  it('is told the cap and uses it: it is the one the projection runs under, and no other', async () => {
    const run = (intervalCapMs: number) => {
      const { session, clock } = begin({}, { ...START, intervalCapMs });
      session.goTo('q1');
      clock.advance(200_000);
      session.leave();
      return session.getSnapshot().projection.slots.find((slot) => slot.slot === 'q1')?.timeOnItemMs;
    };
    expect(run(90_000)).toBe(90_000);
    expect(run(150_000)).toBe(150_000);
    expect(run(500_000)).toBe(200_000);
    expect(begin().session.getSnapshot().intervalCapMs).toBe(90_000);
  });

  it('writes itself down at once, so a reload finds it', async () => {
    const rig = begin();
    expect(await stored(rig, 'att-1')).toMatchObject({ attemptId: 'att-1', deadline: START.deadline, intervalCapMs: 90_000, events: [], submissionReason: null });
  });
});

describe('what the learner does is the engine\'s log, and what is shown is derived from it', () => {
  it('records a visit and a leave as events, and knows the question on screen from the log alone', async () => {
    const { session } = begin();
    expect(session.getSnapshot().currentSlot).toBeNull();
    session.goTo('q1');
    expect(session.getSnapshot().currentSlot).toBe('q1');
    session.goTo('q1'); // already there: nothing recorded
    session.goTo('q2'); // leaves q1, visits q2
    expect(session.getSnapshot().currentSlot).toBe('q2');
    session.leave();
    expect(session.getSnapshot().currentSlot).toBeNull();
    session.leave(); // nothing open: nothing recorded
    const kinds = ((await loadRecordEvents(session)) as { kind: string; slot: string }[]).map((event) => `${event.kind}:${event.slot}`);
    expect(kinds).toEqual(['visit:q1', 'leave:q1', 'visit:q2', 'leave:q2']);
  });

  it('records the first answer as a select and a later one as a change, and clearing as a clear', async () => {
    const { session } = begin();
    session.goTo('q1');
    session.select('q1', 'a');
    session.select('q1', 'b');
    expect(session.getSnapshot().projection.slots.find((slot) => slot.slot === 'q1')).toMatchObject({ answer: 'b', answerChanges: 1 });
    session.clear('q1');
    expect(session.getSnapshot().projection.slots.find((slot) => slot.slot === 'q1')?.answer).toBeNull();
    session.select('q1', ['a', 'c']);
    expect(((await loadRecordEvents(session)) as { kind: string }[]).map((event) => event.kind)).toEqual(['visit', 'select', 'change', 'clear', 'select']);
    expect(session.getSnapshot().projection.slots.find((slot) => slot.slot === 'q1')?.answer).toEqual(['a', 'c']);
  });

  it('flags and unflags a question, and reads the flag from the log', async () => {
    const { session } = begin();
    expect(session.isFlagged('q1')).toBe(false);
    session.flag('q1', true);
    expect(session.isFlagged('q1')).toBe(true);
    session.flag('q1', false);
    expect(session.isFlagged('q1')).toBe(false);
  });

  it('records a skip as an event of its own, which is not an answer and is withdrawn by answering', async () => {
    const { session } = begin();
    session.goTo('q1');
    session.skip('q1');
    const slot = () => session.getSnapshot().projection.slots.find((entry) => entry.slot === 'q1');
    expect(slot()).toMatchObject({ skipped: true, answer: null });
    session.select('q1', 'a');
    expect(slot()).toMatchObject({ skipped: false, answer: 'a' });
    expect(((await loadRecordEvents(session)) as { kind: string }[]).map((event) => event.kind)).toEqual(['visit', 'skip', 'select']);
  });

  it('numbers events in the log\'s own order and stamps them with the monotonic reading, never a wall-clock time', async () => {
    const { session, clock } = begin();
    session.goTo('q1');
    clock.advance(2_500);
    session.select('q1', 'a');
    const events = (await loadRecordEvents(session)) as { sequence: number; monotonicMs: number; eventId: string }[];
    expect(events.map((event) => event.sequence)).toEqual([1, 2]);
    expect(events.map((event) => event.monotonicMs)).toEqual([1_000, 3_500]);
    expect(events.map((event) => event.eventId)).toEqual(['ev-1', 'ev-2']);
  });

  it('notifies its listeners of every change, and stops when told to', async () => {
    const { session } = begin();
    let calls = 0;
    const stop = session.subscribe(() => void (calls += 1));
    session.goTo('q1');
    session.select('q1', 'a');
    expect(calls).toBe(2);
    stop();
    session.goTo('q2');
    expect(calls).toBe(2);
  });

  it('gives the same snapshot until something changes', async () => {
    const { session } = begin();
    const first = session.getSnapshot();
    expect(session.getSnapshot()).toBe(first);
    session.goTo('q1');
    expect(session.getSnapshot()).not.toBe(first);
  });
});

async function loadRecordEvents(session: AttemptSession): Promise<readonly unknown[]> {
  // the session persists after every change: what the disk holds, once the commits have landed, is the engine's log
  const holder = session as unknown as { ports: { records: MemoryRecords } };
  await holder.ports.records.settle();
  return holder.ports.records.peek('att-1')!.events;
}

describe('sending what was captured', () => {
  it('sends the queue in order, marks it acknowledged, and says it is synced — the engine\'s word for it', async () => {
    const { session, transport } = begin();
    session.goTo('q1');
    session.select('q1', 'a');
    expect(session.getSnapshot()).toMatchObject({ pending: 0, unsaved: 2 }); // on the screen and in the engine; not yet on the disk, so not yet to be sent
    await session.saved();
    expect(session.getSnapshot()).toMatchObject({ pending: 2, unsaved: 0, sync: 'pending' });
    await session.pump();
    expect(transport.sends).toEqual([['ev-1', 'ev-2']]);
    expect(session.getSnapshot()).toMatchObject({ pending: 0, sync: 'idle' });
  });

  it('holds everything through an outage, backs off calmly, and drains when the network returns', async () => {
    const { session, transport, clock } = begin();
    transport.online = false;
    session.goTo('q1');
    session.select('q1', 'a');
    await session.pump();
    expect(session.getSnapshot()).toMatchObject({ pending: 2, sync: 'backing_off', rejected: 0 });
    // nothing is sent while backing off, however often it is asked
    clock.advance(10);
    await session.pump();
    expect(transport.sends).toEqual([]);

    // answers keep being captured through the outage
    session.select('q1', 'b');
    session.goTo('q2');
    await session.saved();
    expect(session.getSnapshot().pending).toBe(5);

    transport.online = true;
    clock.advance(5_000);
    await session.pump();
    expect(transport.sends.flat()).toEqual(['ev-1', 'ev-2', 'ev-3', 'ev-4', 'ev-5']);
    expect(session.getSnapshot()).toMatchObject({ pending: 0, sync: 'idle' });
    expect([...transport.stored.keys()]).toEqual(['ev-1', 'ev-2', 'ev-3', 'ev-4', 'ev-5']);
  });

  it('sends at once when asked, forgetting the back-off', async () => {
    const { session, transport } = begin();
    transport.online = false;
    session.goTo('q1');
    await session.pump();
    expect(session.getSnapshot().sync).toBe('backing_off');
    transport.online = true;
    await session.syncNow();
    expect(session.getSnapshot()).toMatchObject({ pending: 0, sync: 'idle' });
  });

  it('suspends after enough failures in a row, and a person\'s retry wakes it', async () => {
    const { session, transport, clock } = begin({ syncPolicy: { batchSize: 10, baseDelayMs: 1, maxDelayMs: 1, maxConsecutiveFailures: 2 } });
    transport.online = false;
    session.goTo('q1');
    await session.pump();
    clock.advance(5);
    await session.pump();
    expect(session.getSnapshot().sync).toBe('suspended');
    transport.online = true;
    await session.syncNow();
    expect(session.getSnapshot().sync).toBe('idle');
  });

  it('does not retry an event the server refused for good, counts it, and does not let it block the rest', async () => {
    const { session, transport } = begin();
    transport.refuseEventIds = new Set(['ev-1']);
    session.goTo('q1');
    session.select('q1', 'a');
    await session.pump();
    expect(session.getSnapshot()).toMatchObject({ pending: 0, rejected: 1, sync: 'idle' });
    await session.pump();
    expect(transport.sends).toEqual([['ev-1', 'ev-2']]);
  });

  it('stops asking in a loop when the server says nothing about any of them', async () => {
    const { session, transport } = begin();
    transport.acknowledgeNothing = true;
    session.goTo('q1');
    await session.pump();
    expect(transport.sends).toHaveLength(1);
    expect(session.getSnapshot().pending).toBe(1);
  });

  it('does not run two sends at once', async () => {
    const { session, transport } = begin();
    session.goTo('q1');
    await Promise.all([session.pump(), session.pump(), session.syncNow()]);
    expect(transport.sends).toHaveLength(1);
  });
});

describe('time, and the deadline (M6-50)', () => {
  it('counts down against the monotonic clock only', async () => {
    const { session, clock } = begin();
    clock.advance(60_000);
    expect(session.getSnapshot().remainingMs).toBe(THREE_HOURS - 60_000);
    await session.pump();
    clock.advance(60_000);
    expect(session.getSnapshot().remainingMs).toBe(THREE_HOURS - 120_000);
  });

  it('submits at the deadline with the reason expiry — after sending what was unsent — and not before', async () => {
    const { session, clock, transport } = begin();
    session.goTo('q1');
    session.select('q1', 'a');
    clock.advance(THREE_HOURS - 1);
    await session.pump();
    expect(session.getSnapshot().phase).toBe('in_progress');
    transport.serverRemainingMs = 0; // the server's clock agrees that the time is up
    clock.advance(1);
    await session.pump();
    expect(session.getSnapshot()).toMatchObject({ phase: 'submitted', submission: { reason: 'expiry' }, pending: 0 });
    expect(transport.submissions).toEqual([{ reason: 'expiry', key: 'submission:att-1' }]);
    expect(transport.sends.flat()).toEqual(['ev-1', 'ev-2']);
  });

  it('refuses any more responses once submitted: the engine takes none, and the log is as it was', async () => {
    const { session } = begin();
    session.goTo('q1');
    await session.submit('manual');
    const before = session.getSnapshot().projection;
    session.select('q1', 'a');
    session.goTo('q2');
    session.clear('q1');
    expect(session.getSnapshot().projection).toEqual(before);
  });

  it('keeps the submission it started through an outage at the deadline, and finishes it when the network returns', async () => {
    const { session, clock, transport } = begin();
    session.goTo('q1');
    session.select('q1', 'a');
    transport.online = false;
    clock.advance(THREE_HOURS);
    await session.pump();
    expect(session.getSnapshot()).toMatchObject({ phase: 'submitting', submission: { reason: 'expiry' }, pending: 2 });

    transport.online = true;
    clock.advance(30_000);
    await session.pump();
    expect(session.getSnapshot()).toMatchObject({ phase: 'submitted', pending: 0 });
    expect(transport.submissions).toHaveLength(1);
  });

  it('tries again when the server is not yet willing to take an expiry, and says why meanwhile', async () => {
    const { session, clock, transport } = begin();
    transport.refuseSubmissionUntil = 1;
    transport.serverRemainingMs = 0;
    clock.advance(THREE_HOURS);
    await session.pump();
    expect(session.getSnapshot()).toMatchObject({ phase: 'submitting', submissionNote: expect.stringContaining('deadline') });
    await session.pump();
    expect(session.getSnapshot()).toMatchObject({ phase: 'submitted', submissionNote: null });
  });

  it('describes a refusal that is not an Error in words', async () => {
    const { session, transport } = begin();
    transport.submit = async () => {
      throw 'plain text';
    };
    await session.submit('manual');
    expect(session.getSnapshot().submissionNote).toBe('the submission has not reached the server yet');
  });

  it('submits manually on request, once: a second ask changes nothing and sends nothing more', async () => {
    const { session, transport } = begin();
    await session.submit('manual');
    await session.submit('manual');
    await session.submit('expiry');
    expect(transport.submissions).toEqual([{ reason: 'manual', key: 'submission:att-1' }]);
    expect(session.getSnapshot()).toMatchObject({ phase: 'submitted', submission: { reason: 'manual' } });
  });

  it('keeps trying a submission that is waiting on the queue, from a pump and from a retry', async () => {
    const { session, transport, clock } = begin();
    session.goTo('q1');
    transport.online = false;
    await session.submit('manual');
    expect(session.getSnapshot().phase).toBe('submitting');
    transport.online = true;
    await session.syncNow();
    expect(session.getSnapshot().phase).toBe('submitted');
    clock.advance(1);
    await session.pump();
    expect(transport.submissions).toHaveLength(1);
  });
});

describe('the result', () => {
  it('is fetched once submitted, and shown as the server gave it', async () => {
    const { session, transport } = begin();
    await session.refreshResult();
    expect(session.getSnapshot().result).toBeNull();
    await session.submit('manual');
    await session.refreshResult();
    expect(session.getSnapshot().result).toEqual({ attemptId: 'att-1', status: 'pending' });
    transport.resultAnswer = { attemptId: 'att-1', status: 'scored', score: { scoreRecordId: 's', attemptId: 'att-1', generation: 1, totalRaw: '10', totalMaxAvailable: '24', computedAt: 't', sectionScores: [], itemOutcomes: [] } };
    await session.refreshResult();
    expect(session.getSnapshot().result?.status).toBe('scored');
  });

  it('says nothing when it could not be fetched: the screen goes on saying pending', async () => {
    const { session, transport } = begin();
    await session.submit('manual');
    transport.resultAnswer = new Error('unreachable');
    await session.refreshResult();
    expect(session.getSnapshot().result).toBeNull();
  });
});

describe('resuming after a reload (M6-50)', () => {
  it('rebuilds the engine\'s state from what was written, and takes the deadline from the server, not from a restart', async () => {
    const first = begin();
    first.session.goTo('q1');
    first.session.select('q1', 'a');
    first.session.select('q1', 'b');
    await first.session.pump(); // all acknowledged

    // an hour later the app is opened again: a new run, a new monotonic origin, the same storage
    let later = 100;
    const reloaded = aRig({ records: first.records, newId: () => `after-reload-${(later += 1)}` });
    reloaded.clock.reading = 5;
    const record = (await stored(first, 'att-1'))!;
    const resumed = AttemptSession.resume({ record, server: attemptWithLogDto({ serverNow: '2026-10-21T09:30:00.000Z' }) }, reloaded.ports);
    await resumed.saved();
    const snapshot = resumed.getSnapshot();
    expect(snapshot.remainingMs).toBe(2 * 3_600_000);
    expect(snapshot.projection.slots.find((slot) => slot.slot === 'q1')).toMatchObject({ answer: 'b', answerChanges: 1 });
    expect(snapshot.currentSlot).toBe('q1');
    expect(snapshot).toMatchObject({ phase: 'in_progress', pending: 1, intervalCapMs: 90_000 }); // the revisit is the one thing unsent
    // and it carries on numbering where the log left off
    resumed.select('q1', 'c');
    // (the question that was open is visited again on resume — see the time-on-item spec — so the next event is the fifth)
    expect((await stored(first, 'att-1'))!.events.at(-1)).toMatchObject({ sequence: 5, kind: 'change', answer: 'c' });
  });

  it('does not send again what the server already has, and sends what it did not', async () => {
    const first = begin();
    first.session.goTo('q1');
    await first.session.pump();
    first.transport.online = false;
    first.session.select('q1', 'a'); // captured, never sent

    const reloaded = aRig({ records: first.records });
    const resumed = AttemptSession.resume({ record: (await stored(first, 'att-1'))!, server: attemptWithLogDto() }, reloaded.ports);
    expect(resumed.getSnapshot().pending).toBe(1);
    await resumed.pump();
    expect(reloaded.transport.sends).toEqual([['ev-2']]);
  });

  it('does not send again an event the server refused for good', async () => {
    const first = begin();
    first.transport.refuseEventIds = new Set(['ev-1']);
    first.session.goTo('q1');
    await first.session.pump();
    const reloaded = aRig({ records: first.records });
    const resumed = AttemptSession.resume({ record: (await stored(first, 'att-1'))!, server: attemptWithLogDto() }, reloaded.ports);
    expect(resumed.getSnapshot()).toMatchObject({ pending: 0, rejected: 1 });
  });

  it('resumes a submission that was started and not finished, and finishes it', async () => {
    const first = begin();
    first.session.goTo('q1');
    first.transport.online = false;
    await first.session.submit('manual');
    expect(first.session.getSnapshot().phase).toBe('submitting');

    const reloaded = aRig({ records: first.records });
    const resumed = AttemptSession.resume({ record: (await stored(first, 'att-1'))!, server: attemptWithLogDto() }, reloaded.ports);
    expect(resumed.getSnapshot()).toMatchObject({ phase: 'submitting', submission: { reason: 'manual' } });
    await resumed.pump();
    expect(resumed.getSnapshot().phase).toBe('submitted');
    expect(reloaded.transport.submissions).toEqual([{ reason: 'manual', key: 'submission:att-1' }]);
  });

  it('resumes into submitted when the server already has the submission, with what it recorded as the reason', async () => {
    const first = begin();
    const record = (await stored(first, 'att-1'))!;
    const server = attemptWithLogDto({ state: 'submitted', submission: { reason: 'expiry', submittedAt: 't', pastDeadline: true } });
    const resumed = AttemptSession.resume({ record, server }, aRig({ records: first.records }).ports);
    expect(resumed.getSnapshot()).toMatchObject({ phase: 'submitted', submission: { reason: 'expiry' } });
    const noSubmission = AttemptSession.resume({ record, server: attemptWithLogDto({ state: 'submitted' }) }, aRig({ records: first.records }).ports);
    expect(noSubmission.getSnapshot().submission).toEqual({ reason: 'manual' });
  });

  it('falls back to the record\'s deadline if the server reports none', async () => {
    const first = begin();
    const resumed = AttemptSession.resume({ record: (await stored(first, 'att-1'))!, server: attemptWithLogDto({ deadline: null, serverNow: '2026-10-21T10:30:00.000Z' }) }, aRig({ records: first.records }).ports);
    expect(resumed.getSnapshot().remainingMs).toBe(3_600_000);
  });

  it('refuses a stored log that does not rebuild, rather than carrying on from half of it', async () => {
    const first = begin();
    const record = (await stored(first, 'att-1'))!;
    const regressed = { ...record, events: [
      { eventId: 'x1', attemptId: 'att-1', slot: 'q1', sequence: 5, monotonicMs: 1, kind: 'visit' as const },
      { eventId: 'x2', attemptId: 'att-1', slot: 'q1', sequence: 3, monotonicMs: 2, kind: 'leave' as const },
    ] };
    expect(() => AttemptSession.resume({ record: regressed, server: attemptWithLogDto() }, aRig().ports)).toThrow('sequence_regression');
  });
});

/** An event another device sent and the server holds, as the attempt route gives it. */
const held = (eventId: string, sequence: number, kind: 'visit' | 'leave' | 'select' | 'change', slot = 'q1', answer?: string) => ({
  eventId,
  attemptId: 'att-1',
  slot,
  sequence,
  monotonicMs: sequence * 10,
  kind,
  ...(answer === undefined ? {} : { answer }),
});

describe('carrying on from the server\'s log (D68)', () => {
  const other = [held('b1', 1, 'visit'), held('b2', 2, 'select', 'q1', 'c'), held('b3', 3, 'leave'), held('b4', 4, 'visit', 'q2')];

  it('a device with no record builds its log from the server\'s and numbers its next event after the last the server holds', async () => {
    const rig = aRig();
    const resumed = AttemptSession.resume({ record: null, deviceRef: 'device-b', server: attemptWithLogDto({ events: other }) }, rig.ports);
    // the open visit of q2 is closed by a visit again (the time the app was not running counts for nothing), so that is the fifth event
    expect((await stored(rig, 'att-1'))!.events.map((event) => event.sequence)).toEqual([1, 2, 3, 4, 5]);
    resumed.select('q2', 'd');
    expect((await stored(rig, 'att-1'))!.events.at(-1)).toMatchObject({ sequence: 6, kind: 'select', slot: 'q2', answer: 'd' });
    expect(resumed.getSnapshot().projection.slots.find((slot) => slot.slot === 'q1')).toMatchObject({ answer: 'c' });
    expect((await stored(rig, 'att-1'))).toMatchObject({ deviceRef: 'device-b' });
  });

  it('does not send back what the server holds, and sends only what this device made after', async () => {
    const rig = aRig();
    const resumed = AttemptSession.resume({ record: null, deviceRef: 'device-b', server: attemptWithLogDto({ events: other }) }, rig.ports);
    resumed.select('q2', 'd');
    await resumed.pump();
    expect(rig.transport.sends).toEqual([['ev-1', 'ev-2']]);
    expect(resumed.getSnapshot().sync).toBe('idle');
  });

  it('merges a device\'s own record with the log of another by event id: neither side\'s events are lost, and the next number is after both', async () => {
    const first = begin();
    first.session.goTo('q1');
    await first.session.pump(); // visit, acknowledged
    first.transport.online = false;
    first.session.select('q1', 'a'); // captured on this device, never sent
    const record = (await stored(first, 'att-1'))!;
    const elsewhere = [held('b1', 3, 'visit', 'q2'), held('b2', 4, 'select', 'q2', 'c')];
    const rig = aRig({ records: first.records, newId: () => `after-${Math.random()}` });
    const resumed = AttemptSession.resume({ record, server: attemptWithLogDto({ events: elsewhere }) }, rig.ports);
    const log = (await stored(first, 'att-1'))!.events;
    expect(log.map((event) => event.eventId).filter((id) => !id.startsWith('after-')).sort()).toEqual(['b1', 'b2', 'ev-1', 'ev-2']);
    expect(Math.max(...log.map((event) => event.sequence))).toBe(5);
    expect(resumed.getSnapshot().pending).toBe(2); // the answer it made, and the revisit; not the two the server already holds
    resumed.select('q1', 'z');
    expect((await stored(first, 'att-1'))!.events.at(-1)!.sequence).toBe(6);
  });

  it('takes a server log in which two devices used the same number, which a strict rebuild would refuse', async () => {
    const rig = aRig();
    const clash = [held('a1', 1, 'visit'), held('b1', 1, 'visit', 'q2'), held('a2', 2, 'select', 'q1', 'x')];
    const resumed = AttemptSession.resume({ record: null, deviceRef: 'device-b', server: attemptWithLogDto({ events: clash }) }, rig.ports);
    expect(resumed.getSnapshot().projection.slots.find((slot) => slot.slot === 'q1')).toMatchObject({ answer: 'x' });
  });

  it('refuses a server log that contradicts itself, and one that contradicts the device\'s record, rather than choosing a side', async () => {
    const rig = aRig();
    const twice = [held('a1', 1, 'visit'), { ...held('a1', 1, 'visit'), slot: 'q9' }];
    expect(() => AttemptSession.resume({ record: null, deviceRef: 'd', server: attemptWithLogDto({ events: twice }) }, rig.ports)).toThrow("the server's log does not rebuild: conflicting_event");

    const first = begin();
    first.session.goTo('q1');
    const record = (await stored(first, 'att-1'))!;
    const against = [{ ...held('ev-1', 1, 'visit'), slot: 'q9' }];
    expect(() => AttemptSession.resume({ record, server: attemptWithLogDto({ events: against }) }, aRig().ports)).toThrow("the stored log and the server's do not merge: conflicting_event");
  });

  it('comes up as submitted when the server says so, with the log the server holds', async () => {
    const rig = aRig();
    const resumed = AttemptSession.resume(
      { record: null, deviceRef: 'd', server: attemptWithLogDto({ events: other, state: 'submitted', submission: { reason: 'expiry', submittedAt: 't', pastDeadline: true } }) },
      rig.ports,
    );
    expect(resumed.getSnapshot()).toMatchObject({ phase: 'submitted', submission: { reason: 'expiry' } });
    expect(resumed.getSnapshot().projection.slots.find((slot) => slot.slot === 'q1')).toMatchObject({ answer: 'c' });
  });

  it('carries on a practice run, which is of no form, and writes down that it is of none', async () => {
    const rig = aRig();
    AttemptSession.resume({ record: null, deviceRef: 'd', server: attemptWithLogDto({ formId: null, mode: 'practice', events: other }) }, rig.ports);
    expect((await stored(rig, 'att-1'))).toMatchObject({ formId: null, serverOffsetMs: expect.any(Number) });
  });

  it('has nothing to resume against when there is neither a record nor a deadline from the server', async () => {
    expect(() => AttemptSession.resume({ record: null, deviceRef: 'd', server: attemptWithLogDto({ deadline: null }) }, aRig().ports)).toThrow('no deadline');
  });
});

describe('resuming with no server to ask (D67)', () => {
  /** A device whose wall clock was five minutes behind the server\'s when it last made contact. */
  const sittingThenClosed = async () => {
    const first = aRig();
    first.wall.reading = Date.parse('2026-10-21T08:25:00.000Z');
    const session = AttemptSession.begin(START, first.ports);
    session.goTo('q1');
    session.select('q1', 'b');
    return { first, record: (await stored(first, 'att-1'))! };
  };
  const offline = (record: SessionRecord | null) => record as NonNullable<typeof record> & { formId: string; serverOffsetMs: number };

  it('writes down the offset to the server\'s clock when it begins, and the form it is of', async () => {
    const { record } = await sittingThenClosed();
    expect(record).toMatchObject({ formId: 'form-1', serverOffsetMs: 5 * 60_000 });
  });

  it('stands in for the server with this device\'s wall clock moved by that offset, and carries the answers', async () => {
    const { first, record } = await sittingThenClosed();
    const reopened = aRig({ records: first.records });
    reopened.wall.reading = Date.parse('2026-10-21T09:25:00.000Z'); // an hour later by this device's clock; 09:30 by the server's
    const resumed = AttemptSession.resume({ record: offline(record), server: null }, reopened.ports);
    expect(resumed.getSnapshot().remainingMs).toBe(2 * 3_600_000);
    expect(resumed.getSnapshot().projection.slots.find((slot) => slot.slot === 'q1')).toMatchObject({ answer: 'b' });
    expect(resumed.getSnapshot()).toMatchObject({ phase: 'in_progress', intervalCapMs: 90_000 });
  });

  it('keeps what was unsent and sends it when the network returns, and does not make up a submission it never made', async () => {
    const { first, record } = await sittingThenClosed();
    const reopened = aRig({ records: first.records });
    const resumed = AttemptSession.resume({ record: offline(record), server: null }, reopened.ports);
    expect(resumed.getSnapshot().pending).toBeGreaterThan(0);
    await resumed.pump();
    expect(reopened.transport.sends.flat()).toContain('ev-2');
    expect(reopened.transport.submissions).toEqual([]);
    expect(resumed.getSnapshot().phase).toBe('in_progress');
  });

  it('takes the offset afresh whenever the server is asked, so the next reopen stands in with the latest', async () => {
    const { first } = await sittingThenClosed();
    first.transport.serverRemainingMs = 3_600_000; // the server says an hour is left, when its own clock reads 10:30
    first.clock.advance(3 * 3_600_000);
    const session = AttemptSession.begin({ ...START, attemptId: 'att-1' }, first.ports);
    first.wall.reading = Date.parse('2026-10-21T10:00:00.000Z');
    first.clock.advance(3 * 3_600_000);
    await session.pump(); // the local timer is out; the server is asked and says time remains
    expect((await stored(first, 'att-1'))!.serverOffsetMs).toBe(Date.parse('2026-10-21T10:30:00.000Z') - Date.parse('2026-10-21T10:00:00.000Z'));
  });
});

describe('checking a question of a practice run (Track P, ADR-0066)', () => {
  const answered = async () => {
    const rig = begin();
    rig.session.goTo('q1');
    rig.session.select('q1', 'c');
    await rig.session.saved();
    return rig;
  };

  it('sends every answer first, then asks for the check, locks the question and keeps the check with the record', async () => {
    const rig = await answered();
    rig.transport.verdicts.set('q1', 'incorrect');
    const told = await rig.session.check('q1');
    expect(told).toMatchObject({ slotId: 'q1', outcome: 'incorrect', answer: 'c', correct: { kind: 'options', optionIds: ['b'] } });
    expect(rig.transport.sends.flat().length).toBeGreaterThan(0);
    expect(rig.session.getSnapshot().checks['q1']).toEqual(told);
    await rig.session.saved();
    expect((await stored(rig, 'att-1'))!.checks).toEqual([told]);
  });

  it('takes no further answer, clearing or skip for a checked question, and still takes a visit and a flag', async () => {
    const rig = await answered();
    await rig.session.check('q1');
    const before = rig.session.getSnapshot().projection.slots.find((slot) => slot.slot === 'q1')!.answerChanges;
    rig.session.select('q1', 'a');
    rig.session.clear('q1');
    rig.session.skip('q1');
    expect(rig.session.getSnapshot().projection.slots.find((slot) => slot.slot === 'q1')).toMatchObject({ answer: 'c', answerChanges: before });
    rig.session.flag('q1', true);
    expect(rig.session.isFlagged('q1')).toBe(true);
  });

  it('is not asked twice: a checked question gives back what it was told', async () => {
    const rig = await answered();
    const first = await rig.session.check('q1');
    const calls = rig.transport.checked.size;
    expect(await rig.session.check('q1')).toBe(first);
    expect(rig.transport.checked.size).toBe(calls);
  });

  it('with the answer not yet sent, says it is saved and locks nothing: nothing is asked of the server', async () => {
    const rig = await answered();
    rig.transport.online = false;
    await expect(rig.session.check('q1')).rejects.toThrow(OFFLINE_CHECK);
    expect(rig.session.getSnapshot().checks).toEqual({});
    rig.session.select('q1', 'a');
    expect(rig.session.getSnapshot().projection.slots.find((slot) => slot.slot === 'q1')?.answer).toBe('a');
  });

  it('does not ask the server to judge an answer it was not given: it is never checked while sends are not getting through, though the check itself would be', async () => {
    const rig = await answered();
    rig.transport.acknowledgeNothing = true;
    await expect(rig.session.check('q1')).rejects.toThrow(OFFLINE_CHECK);
    expect(rig.transport.checked.size).toBe(0);
    expect(rig.session.getSnapshot().checks).toEqual({});
  });

  it('says the same when the server cannot be reached for the check itself, or is failing, and gives the server\'s own words when it refuses', async () => {
    const rig = await answered();
    rig.transport.checkFailures.push(new TypeError('Failed to fetch'));
    await expect(rig.session.check('q1')).rejects.toThrow(OFFLINE_CHECK);
    rig.transport.checkFailures.push(Object.assign(new Error('bad gateway'), { status: 502 }));
    await expect(rig.session.check('q1')).rejects.toThrow(OFFLINE_CHECK);
    rig.transport.checkFailures.push(Object.assign(new Error('the run is a mock'), { problem: { status: 422 } }));
    await expect(rig.session.check('q1')).rejects.toThrow('the run is a mock');
    rig.transport.checkFailures.push('not an error' as unknown as Error);
    await expect(rig.session.check('q1')).rejects.toThrow('This question could not be checked.');
    expect(rig.session.getSnapshot().checks).toEqual({});
  });

  it('refuses to check once the run is finished', async () => {
    const rig = await answered();
    await rig.session.submit('manual');
    await expect(rig.session.check('q1')).rejects.toThrow('This run is finished');
  });

  it('knows a question the server says was checked elsewhere is final, fetches the check when it can, and until then keeps it locked', async () => {
    const first = await answered();
    await first.session.check('q1');
    await first.session.saved();
    const record = (await stored(first, 'att-1'))!;
    const bare = { ...record, checks: undefined } as unknown as SessionRecord;
    const reloaded = aRig();
    reloaded.transport.checked.set('q1', record.checks![0]!);
    reloaded.transport.online = false;
    const resumed = AttemptSession.resume({ record: bare, server: attemptWithLogDto({ checkedSlotIds: ['q1'] }) }, reloaded.ports);
    expect(resumed.getSnapshot().locked).toEqual(['q1']);
    resumed.select('q1', 'a');
    expect(resumed.getSnapshot().projection.slots.find((slot) => slot.slot === 'q1')?.answer).toBe('c');
    await resumed.pump();
    expect(resumed.getSnapshot().locked).toEqual(['q1']);
    reloaded.transport.online = true;
    await resumed.pump();
    expect(resumed.getSnapshot()).toMatchObject({ locked: [], checks: { q1: record.checks![0] } });
  });

  it('resumes a record with its checks, locked, and with no server to ask', async () => {
    const first = await answered();
    const told = await first.session.check('q1');
    await first.session.saved();
    const record = (await stored(first, 'att-1'))!;
    const reloaded = aRig();
    const resumed = AttemptSession.resume({ record: { ...record, serverOffsetMs: 0 }, server: null }, reloaded.ports);
    expect(resumed.getSnapshot().checks['q1']).toEqual(told);
    resumed.clear('q1');
    expect(resumed.getSnapshot().projection.slots.find((slot) => slot.slot === 'q1')?.answer).toBe('c');
  });
});
