import type { Page, Route } from 'playwright-core';
import { attemptWithLogDto } from '../../../apps/learn/src/testing/fakes.js';
import { aRunDocument, aSigner, encode, slotIds } from '../../../apps/learn/src/testing/signed-package.js';

/**
 * A practice run for the browser to sit, served by the test (Track Q): the signed package, the attempt, the events, the check of each answer, its solution and, once it is handed in, its result. The page is the real
 * one, built; this stands where the server stands, answering what the page asks in the shapes the server answers in, and keeping the one thing a server keeps for a check: the answer it was sent.
 *
 * The first question carries what makes a phone screen difficult, so that a screen that fits it is a screen that fits the rest: an equation that cannot be broken and is wider than 360 pixels, and a table of long words wider than that. The right answer to
 * every question is `b`; the solution says why `c` tempts.
 */
const signer = aSigner();
const text = (value: string) => ({ schemaVersion: 1, blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value, marks: [] }] }] });
const LONG_SUM = Array.from({ length: 24 }, (_, index) => `\\frac{a_{${index + 1}}}{b}`).join('');
const WIDE = ['Quantity', 'Symbol', 'Unit', 'Dimension', 'Typical-value', 'Range', 'Source', 'Note'].map((cell) => `${cell}-of-the-measurement`);

function document(): unknown {
  const run = aRunDocument('run-1');
  const [first, ...rest] = run.slots as unknown as Array<{ item: Record<string, unknown> }>;
  const stem = {
    schemaVersion: 1,
    blocks: [
      { kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value: 'A body moves so that its position is the sum below. Which statement about the sum is right?', marks: [] }] },
      { kind: 'MATH_BLOCK', latex: `x = ${LONG_SUM}`, textAlternative: 'x equals the displacement' },
      { kind: 'TABLE', header: WIDE.map((cell) => [{ kind: 'TEXT', value: cell, marks: [] }]), rows: [WIDE.map((cell) => [{ kind: 'TEXT', value: `${cell} value`, marks: [] }])] },
    ],
  };
  const withOptions = { ...first!.item, stem, options: ['a', 'b', 'c', 'd'].map((optionId, i) => ({ optionId, ordinal: i + 1, body: text(`Option ${optionId.toUpperCase()}: a statement that is long enough to wrap onto a second line on a phone`) })) };
  return { ...run, slots: [{ ...first, item: withOptions }, ...rest] };
}

const bytes = encode(document());
const signed = signer.sign(bytes);

const solution = (slotId: string) => ({
  attemptId: 'run-1',
  slotId,
  itemVersionId: 'v',
  solutionVersionId: 's',
  depth: 'full',
  sections: [
    { kind: 'why_wrong', analyses: [{ optionId: 'c', explanation: text('It is tempting to add the terms where the question asks for the sum of them all, which is what option C does.') }, { optionId: 'd', explanation: text('The units were dropped.') }] },
    { kind: 'method', steps: [{ ordinal: 1, body: text('Write the position as the sum of its terms.'), conceptRefs: [] }, { ordinal: 2, body: text('Add them, and compare with each option.'), conceptRefs: [] }] },
    { kind: 'alternate', label: 'By symmetry', steps: [{ ordinal: 1, body: text('Pair the first term with the last.'), conceptRefs: [] }] },
  ],
});

/** What the "server" of one page holds: the answer sent for each slot, and whether the run was handed in. */
export interface RunState {
  readonly answers: Map<string, string>;
  submitted: boolean;
}
export const newRunState = (): RunState => ({ answers: new Map(), submitted: false });

const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: status >= 400 ? 'application/problem+json' : 'application/json', body: JSON.stringify(body) });

/** Answers the calls of a practice run; hands anything else on. */
export async function practiceAnswer(route: Route, state: RunState, otherwise: (route: Route) => Promise<void>): Promise<void> {
  const request = route.request();
  const path = new URL(request.url()).pathname;
  const method = request.method();
  if (path === '/v1/assessment/practice-attempts/run-1/package') {
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'x-package-signature': signed.signature, 'x-package-digest': signed.digest, 'x-package-key-id': signer.keyId }, body: Buffer.from(bytes) });
  }
  if (path === '/v1/assessment/package-signing-key') return json(route, 200, { algorithm: 'Ed25519', keyId: signer.keyId, publicKey: signer.publicKey });
  const attempt = {
    ...attemptWithLogDto({ attemptId: 'run-1', mode: 'practice', formId: null, sessionRef: null, shiftId: null, durationMs: null, windowClosesAt: null, deadline: null, state: state.submitted ? 'submitted' : 'in_progress', slotCount: 3, selectionStrategy: 'filtered' }),
    ...(state.submitted ? { submission: { reason: 'manual', submittedAt: '2026-10-21T08:40:00.000Z', pastDeadline: false } } : {}),
  };
  if (path === '/v1/assessment/attempts/run-1' && method === 'GET') return json(route, 200, attempt);
  if (path === '/v1/assessment/attempts/run-1/events') {
    const { events } = JSON.parse(request.postData() ?? '{}') as { events: Array<{ eventId: string; slot?: string; kind: string; answer?: string }> };
    for (const event of events) if (event.slot !== undefined && (event.kind === 'select' || event.kind === 'change') && typeof event.answer === 'string') state.answers.set(event.slot, event.answer);
    return json(route, 200, { attemptId: 'run-1', state: 'in_progress', results: events.map((event) => ({ eventId: event.eventId, outcome: 'accepted' })), acknowledged: events.map((event) => event.eventId) });
  }
  const check = /^\/v1\/assessment\/attempts\/run-1\/slots\/([^/]+)\/check$/u.exec(path);
  if (check !== null && method === 'POST') {
    const answer = state.answers.get(check[1] as string) ?? null;
    return json(route, 200, { attemptId: 'run-1', slotId: check[1], outcome: answer === null ? 'unattempted' : answer === 'b' ? 'correct' : 'incorrect', answer, correct: { kind: 'options', optionIds: ['b'] } });
  }
  const solved = /^\/v1\/assessment\/attempts\/run-1\/slots\/([^/]+)\/solution$/u.exec(path);
  if (solved !== null) return json(route, 200, solution(solved[1] as string));
  if (path === '/v1/assessment/attempts/run-1/submission') {
    state.submitted = true;
    return json(route, 200, { ...attempt, state: 'submitted', submission: { reason: 'manual', submittedAt: '2026-10-21T08:40:00.000Z', pastDeadline: false } });
  }
  if (path === '/v1/assessment/attempts/run-1/result') {
    const outcome = (slotId: string) => {
      const answer = state.answers.get(slotId);
      return { slotId, correctness: answer === undefined ? 'unattempted' : answer === 'b' ? 'correct' : 'incorrect', marksAwarded: '0', marksAvailable: '0', ruleAppliedId: 'r' };
    };
    return json(route, 200, { attemptId: 'run-1', status: 'scored', score: { scoreRecordId: 's', attemptId: 'run-1', generation: 1, totalRaw: '0', totalMaxAvailable: '0', computedAt: '2026-10-21T08:41:00.000Z', sectionScores: [], itemOutcomes: slotIds.map(outcome) } });
  }
  return otherwise(route);
}

/** The page that sits the run, opened and ready on its first question. */
export async function openRun(page: Page, origin: string): Promise<void> {
  await page.goto(`${origin}/?practice=run-1`);
  await page.getByRole('region', { name: 'Question 1' }).waitFor({ timeout: 8000 }).catch(async (error: unknown) => {
    throw new Error(`the run did not open: ${(await page.locator('body').innerText()).slice(0, 300)} / ${String(error).slice(0, 80)}`);
  });
}
