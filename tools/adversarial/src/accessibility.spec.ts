import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import type { Page, Route } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conceptMap, concept, evidence, mapped, pace, plan, report, scheduled, TAXONOMY, TOPICS } from '../../../apps/learn/src/testing/learning-fixtures.js';
import { slotIds } from '../../../apps/learn/src/testing/signed-package.js';
import { chosenProfile, emptyProfile, EXAM_CHOICES, SCOPE_OPTIONS, scopedProfile } from '../../../apps/learn/src/testing/profile-fakes.js';
import { clearCarriedOver, freshChrome, newProfileDir, type RunEnvironment } from './browser-run.js';
import { newRunState, openRun, practiceAnswer, type RunState } from './practice-run.js';
import { StubServer } from './stub-server.js';

/**
 * Every learner screen, in each state it can show, checked by axe in a real Chrome against the built bundle (M8-49): WCAG 2.0, 2.1 and 2.2 at levels A and AA, as axe implements them.
 *
 * **What a green run is worth.** It is a gate on what a machine can see: colour contrast as the browser renders it (the part jsdom cannot do), accessible names, roles, labels, form
 * fields without labels, landmarks, duplicate ids, link purpose where it is in the text, a name for every control, target size. It is **not** a claim that the product is accessible. A
 * machine cannot tell whether the reading order makes sense, whether an error is announced when it happens (a `role="alert"` is checked for existing, not for being heard), whether a
 * focus move after a navigation lands somewhere useful, whether the diagnostic can be sat with a screen reader from the first question to the last, or whether the words are plain. axe's own
 * documentation puts what it finds at about a third of the problems a person would. The manual half is an obligation that stays open (D127 in docs/DEBT.md), and M9 wants a third-party audit.
 *
 * **How the states are made.** The built bundle is served by the stub server, and the calls to `/v1/` are answered by the test with a fixture (the same ones the screens' own specs use), a
 * refusal, or no answer at all: *loaded*, *empty* (the server answers with nothing in it), *failed* (503) and *loading* (the request is held). A screen that has no state of one of the kinds
 * is not listed under it. The paper being sat is the exception, and is run against the stub server's own attempt.
 */
const require = createRequire(import.meta.url);
const AXE = require.resolve('axe-core/axe.min.js');
const environment: RunEnvironment = { distDir: resolve(import.meta.dirname, '../../../apps/learn/dist'), chrome: { current: null, profileDir: newProfileDir() } };
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

interface Reply {
  readonly status: number;
  readonly body?: unknown;
}
type Answer = 'hang' | Reply;
const ok = (body: unknown): Reply => ({ status: 200, body });
const problem = (status: number, code: string, detail: string): Reply => ({ status, body: { type: 'about:blank', title: detail, status, detail, code, retryable: status >= 500, correlationId: 'c' } });
const unavailable = problem(503, 'Unavailable', 'The service is unavailable. Try again shortly.');
const SIGNED_IN = ok({ signedIn: true, endedBy: null });
const SIGNED_OUT = ok({ signedIn: false, endedBy: null });

interface Screen {
  readonly screen: string;
  readonly state: 'loading' | 'loaded' | 'empty' | 'failed';
  /** What the screen is asked of the server, by path; anything not named is a 404. */
  readonly answers: Readonly<Record<string, Answer>>;
  readonly path: string;
  /** What shows the state has been reached: waited for before axe looks. */
  readonly ready: (page: Page) => Promise<unknown>;
  /** What a person does to bring the screen to the state, if it is not there on arrival. */
  readonly act?: (page: Page) => Promise<void>;
  /** The page sits a practice run, which the test serves (`practice-run.ts`) over what `answers` holds for the rest. */
  readonly practice?: true;
}

const text = (value: string | RegExp) => (page: Page) => page.getByText(value).first().waitFor();
const heading = (name: string | RegExp) => (page: Page) => page.getByRole('heading', { name }).first().waitFor();
const alert = (page: Page) => page.getByRole('alert').first().waitFor();
const LOGIN = '/v1/identity/login';
const WEAK = { kind: 'asserted', state: 'weak', confidence: 0.6 } as const;
const MAP = conceptMap([mapped(1, WEAK), mapped(2, { kind: 'tentative', leaning: 'weak', answersNeeded: 8 }, { evidenceCount: 3 }), mapped(3, { kind: 'asserted', state: 'strong', confidence: 0.8 })]);
const HOME_BASE = { '/v1/identity/session': SIGNED_IN, '/v1/learning/review-plan': ok(plan()), '/v1/learning/profile': ok(scopedProfile()) };
const ONBOARD = (next: 'exam' | 'class' | 'coverage' | null) =>
  next === 'exam' ? emptyProfile() : next === 'class' ? { ...chosenProfile(), currentClass: null, onboarding: { steps: [], next, skipped: false } } : next === 'coverage' ? { ...chosenProfile(), onboarding: { steps: [], next, skipped: false } } : scopedProfile();

const PRACTICE_BASE = { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(scopedProfile()), '/v1/learning/review-plan': ok(plan()) } as const;

const SCREENS: readonly Screen[] = [
  // the gate and the way in
  { screen: 'opening', state: 'loading', path: '/', answers: { '/v1/identity/session': 'hang' }, ready: text('Opening…') },
  { screen: 'sign in', state: 'loaded', path: '/', answers: { '/v1/identity/session': SIGNED_OUT }, ready: heading('Sign in') },
  { screen: 'sign in, password changed', state: 'loaded', path: '/?auth=signin&changed=1', answers: { '/v1/identity/session': SIGNED_OUT }, ready: text(/Your password is changed/u) },
  { screen: 'sign in, ended by another sign-in', state: 'loaded', path: '/', answers: { '/v1/identity/session': ok({ signedIn: false, endedBy: 'another_sign_in' }) }, ready: text(/signed in on another device/u) },
  {
    screen: 'sign in',
    state: 'failed',
    path: '/',
    answers: { '/v1/identity/session': SIGNED_OUT, [LOGIN]: problem(401, 'Authentication', 'The email or password is not right.') },
    ready: alert,
    act: async (page) => {
      await page.getByLabel('Email address').fill('asha@example.com');
      await page.getByLabel('Password').fill('not the password');
      await page.getByRole('button', { name: 'Sign in' }).click();
    },
  },
  { screen: 'create an account', state: 'loaded', path: '/?auth=register', answers: { '/v1/identity/session': SIGNED_OUT }, ready: heading('Create an account') },
  {
    screen: 'create an account',
    state: 'failed',
    path: '/?auth=register',
    answers: { '/v1/identity/session': SIGNED_OUT, '/v1/identity/register': problem(400, 'Validation', 'That password is not acceptable: use at least 12 characters.') },
    ready: alert,
    act: async (page) => {
      await page.getByLabel('Email address').fill('asha@example.com');
      await page.getByLabel('Choose a password').fill('twelve chars!!');
      await page.getByRole('button', { name: 'Create account' }).click();
    },
  },
  { screen: 'check your mail', state: 'loaded', path: '/?auth=sent', answers: {}, ready: heading('Check your mail') },
  { screen: 'check your mail, sent again', state: 'loaded', path: '/?auth=sent&again=1', answers: {}, ready: text('We have sent it again.') },
  {
    screen: 'check your mail',
    state: 'failed',
    path: '/?auth=sent',
    answers: { '/v1/identity/email/verification': problem(503, 'Unavailable', 'The message could not be sent just now. Try again shortly.') },
    ready: alert,
    act: (page) => page.getByRole('button', { name: 'Send it again' }).click(),
  },
  { screen: 'recover your password', state: 'loaded', path: '/?auth=recover', answers: { '/v1/identity/session': SIGNED_OUT }, ready: heading('Forgotten your password?') },
  { screen: 'recover your password, asked', state: 'loaded', path: '/?auth=recover&asked=1', answers: { '/v1/identity/session': SIGNED_OUT }, ready: text(/a message is on its way/u) },
  {
    screen: 'recover your password',
    state: 'failed',
    path: '/?auth=recover',
    answers: { '/v1/identity/session': SIGNED_OUT, '/v1/identity/password/recovery': problem(429, 'RateLimited', 'Too many requests. Try again later.') },
    ready: alert,
    act: async (page) => {
      await page.getByLabel('Email address').fill('asha@example.com');
      await page.getByRole('button', { name: 'Send the link' }).click();
    },
  },
  { screen: 'confirm an address', state: 'loading', path: '/#verify=abcdefgh12345678', answers: { '/v1/identity/email/verify': 'hang' }, ready: text('Confirming your address…') },
  { screen: 'confirm an address', state: 'loaded', path: '/#verify=abcdefgh12345678', answers: { '/v1/identity/email/verify': ok({ verified: true }) }, ready: heading('Your address is confirmed') },
  { screen: 'confirm an address', state: 'failed', path: '/#verify=abcdefgh12345678', answers: { '/v1/identity/email/verify': problem(400, 'Validation', 'That link is not valid any longer.') }, ready: heading('That link did not work') },
  { screen: 'choose a new password', state: 'loaded', path: '/#reset=abcdefgh12345678', answers: {}, ready: heading('Choose a new password') },
  {
    screen: 'choose a new password',
    state: 'failed',
    path: '/#reset=abcdefgh12345678',
    answers: { '/v1/identity/password/reset': problem(400, 'Validation', 'That link is not valid any longer.') },
    ready: alert,
    act: async (page) => {
      await page.getByLabel('New password', { exact: true }).fill('a long and ordinary passphrase');
      await page.getByRole('button', { name: 'Save the new password' }).click();
    },
  },
  // home
  { screen: 'what to do next', state: 'loading', path: '/', answers: { ...HOME_BASE, '/v1/learning/review-plan': 'hang' }, ready: text(/./u) },
  { screen: 'what to do next, invitation to say who you are', state: 'empty', path: '/', answers: { ...HOME_BASE, '/v1/learning/profile': ok(emptyProfile()) }, ready: heading('What to do next') },
  { screen: 'what to do next, the diagnostic', state: 'loaded', path: '/', answers: { ...HOME_BASE, '/v1/learning/remediation-concepts': ok({ conceptIdentityIds: [] }), '/v1/learning/concept-map': ok(conceptMap([], { assessedCount: 0 })) }, ready: heading('See where you stand') },
  { screen: 'what to do next, a topic to practise', state: 'loaded', path: '/', answers: { ...HOME_BASE, '/v1/learning/review-plan': ok(plan({ due: [scheduled(1)] })), '/v1/learning/concept-names': ok({ concepts: [TOPICS[0]] }) }, ready: heading('Kinematics') },
  { screen: 'what to do next', state: 'failed', path: '/', answers: { ...HOME_BASE, '/v1/learning/review-plan': unavailable }, ready: alert },
  // onboarding
  { screen: 'about you', state: 'loading', path: '/?onboarding=1', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': 'hang' }, ready: text('One moment…') },
  { screen: 'about you, exam', state: 'loaded', path: '/?onboarding=1', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(ONBOARD('exam')), '/v1/learning/profile/exam-choices': ok(EXAM_CHOICES) }, ready: (page) => page.getByRole('form', { name: 'Your exam' }).waitFor() },
  { screen: 'about you, exam', state: 'empty', path: '/?onboarding=1', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(ONBOARD('exam')), '/v1/learning/profile/exam-choices': ok({ exams: [] }) }, ready: text(/list of exams cannot be loaded/u) },
  { screen: 'about you, class', state: 'loaded', path: '/?onboarding=1', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(ONBOARD('class')) }, ready: (page) => page.getByRole('form', { name: 'Your class' }).waitFor() },
  { screen: 'about you, chapters', state: 'loaded', path: '/?onboarding=1', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(ONBOARD('coverage')), '/v1/learning/profile/scope-options': ok(SCOPE_OPTIONS) }, ready: (page) => page.getByRole('form', { name: 'What you have studied' }).waitFor() },
  { screen: 'about you, start of the check', state: 'loaded', path: '/?onboarding=1', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(ONBOARD(null)) }, ready: (page) => page.getByRole('region', { name: 'Start with a check' }).waitFor() },
  { screen: 'about you', state: 'failed', path: '/?onboarding=1', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': unavailable }, ready: alert },
  { screen: 'where you stand, practising a chapter', state: 'loaded', path: '/?map=chapters', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(scopedProfile()), '/v1/learning/concept-map': ok(conceptMap([], { syllabus: [{ nodeId: 's', name: 'Physics', chapters: [{ nodeId: 'c', name: 'Mechanics', conceptIdentityIds: [concept(1)] }] }] })) }, ready: heading('Practise a chapter') },
  // where you stand
  { screen: 'where you stand', state: 'loading', path: '/?map=1', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(scopedProfile()), '/v1/learning/concept-map': 'hang' }, ready: heading('Where you stand') },
  { screen: 'where you stand', state: 'loaded', path: '/?map=1', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(scopedProfile()), '/v1/learning/concept-map': ok(MAP) }, ready: text('Kinematics') },
  { screen: 'where you stand', state: 'empty', path: '/?map=1', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(scopedProfile()), '/v1/learning/concept-map': ok(conceptMap([], { assessedCount: 0 })) }, ready: heading('Where you stand') },
  { screen: 'where you stand', state: 'failed', path: '/?map=1', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(scopedProfile()), '/v1/learning/concept-map': unavailable }, ready: alert },
  // one topic
  { screen: 'your answers on a topic', state: 'loading', path: `/?topic=${concept(1)}`, answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(scopedProfile()), [`/v1/learning/concept-map/${concept(1)}/evidence`]: 'hang' }, ready: heading('Your answers') },
  { screen: 'your answers on a topic', state: 'loaded', path: `/?topic=${concept(1)}`, answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(scopedProfile()), [`/v1/learning/concept-map/${concept(1)}/evidence`]: ok(evidence(1, 3)) }, ready: heading('Kinematics') },
  { screen: 'your answers on a topic', state: 'empty', path: `/?topic=${concept(1)}`, answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(scopedProfile()), [`/v1/learning/concept-map/${concept(1)}/evidence`]: ok(evidence(1, 0)) }, ready: heading('Kinematics') },
  { screen: 'your answers on a topic', state: 'failed', path: `/?topic=${concept(1)}`, answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(scopedProfile()), [`/v1/learning/concept-map/${concept(1)}/evidence`]: unavailable }, ready: alert },
  // a report
  { screen: 'a report', state: 'loading', path: '/?report=att-1', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/attempts/att-1/report': 'hang', '/v1/learning/attempts/att-1/pace': 'hang' }, ready: text(/./u) },
  { screen: 'a report', state: 'loaded', path: '/?report=att-1', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/attempts/att-1/report': ok(report()), '/v1/learning/attempts/att-1/pace': ok(pace()), '/v1/learning/concept-names': ok({ concepts: TOPICS.slice(0, 2) }), '/v1/learning/profile': ok(scopedProfile()), '/v1/assessment/attempts/att-1': 'hang' }, ready: text('Kinematics') },
  { screen: 'a report', state: 'failed', path: '/?report=att-1', answers: { '/v1/identity/session': SIGNED_IN, '/v1/learning/attempts/att-1/report': unavailable, '/v1/learning/attempts/att-1/pace': unavailable }, ready: alert },
  // a practice run, sat and handed in: the screens whose design it is
  { screen: 'a practice question', state: 'loaded', path: '/?practice=run-1', practice: true, answers: PRACTICE_BASE, ready: (page) => page.getByRole('region', { name: 'Question 1' }).waitFor() },
  {
    screen: 'a practice question, an option chosen',
    state: 'loaded',
    path: '/?practice=run-1',
    practice: true,
    answers: PRACTICE_BASE,
    ready: (page) => page.getByRole('radio', { name: /option c/iu }).and(page.locator(':checked')).waitFor(),
    act: async (page) => {
      await page.getByRole('radio', { name: /option c/iu }).check();
    },
  },
  {
    screen: 'a practice question, checked and right',
    state: 'loaded',
    path: '/?practice=run-1',
    practice: true,
    answers: PRACTICE_BASE,
    ready: text('That is right.'),
    act: async (page) => {
      await page.getByRole('radio', { name: /option b/iu }).check();
      await page.getByRole('button', { name: 'Check answer' }).click();
      await page.getByText('The method').first().waitFor();
    },
  },
  {
    screen: 'a practice question, checked and wrong',
    state: 'loaded',
    path: '/?practice=run-1',
    practice: true,
    answers: PRACTICE_BASE,
    ready: text("That's a common trap."),
    act: async (page) => {
      await page.getByRole('radio', { name: /option c/iu }).check();
      await page.getByRole('button', { name: 'Check answer' }).click();
      await page.getByText('The method').first().waitFor();
    },
  },
  {
    screen: 'the end of a practice run',
    state: 'loaded',
    path: '/?practice=run-1',
    practice: true,
    answers: { ...PRACTICE_BASE, '/v1/learning/attempts/run-1/pace': ok(pace({ attemptId: 'run-1', slots: [{ slotRef: slotIds[0], conceptIdentityId: concept(1), outcome: 'correct', pace: 'fast', atLeastMs: 1, atMostMs: 2 }, { slotRef: slotIds[1], conceptIdentityId: concept(2), outcome: 'incorrect', pace: 'slow', atLeastMs: 1, atMostMs: 2 }], concepts: [{ conceptIdentityId: concept(1), taxonomyVersionId: TAXONOMY, slowCorrect: 0, slowWrong: 0, fastCorrect: 1, fastWrong: 0, unknownCorrect: 0, unknownWrong: 0 }, { conceptIdentityId: concept(2), taxonomyVersionId: TAXONOMY, slowCorrect: 0, slowWrong: 1, fastCorrect: 0, fastWrong: 0, unknownCorrect: 0, unknownWrong: 0 }] })), '/v1/learning/concept-names': ok({ concepts: TOPICS.slice(0, 2) }), '/v1/learning/review-plan': ok(plan({ due: [scheduled(2)] })) },
    ready: text(/of 3 right/u),
    act: async (page) => {
      await page.getByRole('radio', { name: /option b/iu }).check();
      await page.getByRole('button', { name: 'Finish', exact: true }).click();
      await page.getByRole('button', { name: 'Yes, submit' }).click();
    },
  },
];

/** A phone, 360 pixels wide, which is what the screens are designed at; and both of the device's colour settings, which the app follows. */
const PHONE = { width: 360, height: 740 } as const;
const DESKTOP = { width: 1280, height: 900 } as const;
const SCHEMES = ['light', 'dark'] as const;
type Scheme = (typeof SCHEMES)[number];

async function newPhonePage(scheme: Scheme): Promise<Page> {
  // each screen is a new visit by a new person: what an earlier page of this browser kept (a run it was sitting, its answers, its service worker) is not carried to the next
  await clearCarriedOver(environment.chrome.current!.context, server.origin);
  const page = await environment.chrome.current!.context.newPage();
  await page.setViewportSize(PHONE);
  await page.emulateMedia({ colorScheme: scheme });
  return page;
}

/** How far the page is wider than the window it is in: nothing may make a person scroll sideways (UX-ARCHITECTURE §14). Content that is too wide scrolls inside its own box. */
async function sidewaysOverflow(page: Page): Promise<number> {
  return page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth, document.body.scrollWidth - document.documentElement.clientWidth));
}

/** When `QB_SCREENSHOT_DIR` names a folder, each screen is photographed at 360 and at 1280 pixels, in the scheme it is checked in: how the screens are looked at, which a test cannot do. */
async function photograph(page: Page, screen: { readonly screen: string; readonly state: string }, scheme: Scheme): Promise<void> {
  const directory = process.env['QB_SCREENSHOT_DIR'];
  if (directory === undefined || directory === '') return;
  mkdirSync(directory, { recursive: true });
  const name = `${screen.screen}-${screen.state}`.replace(/[^a-z0-9]+/giu, '-').toLowerCase();
  await page.screenshot({ path: `${directory}/${name}-${scheme}-360.png`, fullPage: true });
  await page.setViewportSize(DESKTOP);
  await page.screenshot({ path: `${directory}/${name}-${scheme}-1280.png`, fullPage: true });
  await page.setViewportSize(PHONE);
}

let server: StubServer;
beforeAll(async () => {
  await freshChrome(environment);
  server = new StubServer({ distDir: environment.distDir, durationMs: 3_600_000, intervalCapMs: 120_000 });
  await server.start();
});
afterAll(async () => {
  await server.stop();
  await environment.chrome.current?.close();
});

async function answer(route: Route, answers: Readonly<Record<string, Answer>>): Promise<void> {
  const url = new URL(route.request().url());
  const given = answers[url.pathname];
  if (url.pathname === '/v1/analytics/events' || route.request().method() === 'OPTIONS') return route.fulfill({ status: 202, body: '' });
  if (given === 'hang') return; // never answered: the screen stays in its loading state
  const reply: Reply = given ?? problem(404, 'NotFound', 'There is no such thing.');
  return route.fulfill({ status: reply.status, contentType: reply.status >= 400 ? 'application/problem+json' : 'application/json', body: JSON.stringify(reply.body ?? {}) });
}

async function violations(page: Page): Promise<string[]> {
  // a screen fades in over a tenth of a second; axe reads the colours of what it is shown, so it is shown what a person sees once it has settled
  // A screen that changes state (a failing server's message replacing "loading") is drawn again and fades in again, after the first fade has finished: so wait, look again, and go on only when nothing is moving.
  await page.evaluate(async () => {
    for (let looks = 0; looks < 20; looks += 1) {
      await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (document.getAnimations().length === 0) return;
    }
  });
  await page.addScriptTag({ path: AXE });
  const result = await page.evaluate(async (tags) => {
    const axe = (window as unknown as { axe: { run(context: Document, options: object): Promise<{ violations: Array<{ id: string; help: string; nodes: Array<{ target: unknown[]; failureSummary?: string }> }>; passes: unknown[] }> } }).axe;
    const found = await axe.run(document, { runOnly: { type: 'tag', values: tags } });
    return { violations: found.violations.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.map((n) => `${n.target.join(' ')}: ${(n.failureSummary ?? '').split('\n').slice(0, 2).join(' ')}`) })), passes: found.passes.length };
  }, TAGS);
  expect(result.passes, 'axe ran no rules at all').toBeGreaterThan(5);
  return result.violations.map((v) => `${v.id} (${v.help}): ${v.nodes.join(' | ')}`);
}

describe('every learner screen, in each state it can show, against WCAG 2.2 AA as far as axe can tell (M8-49)', () => {
  it('lists the screens and states it covers, so that a screen taken out of the list is seen in a diff', () => {
    const covered = new Set(SCREENS.map((s) => `${s.screen} / ${s.state}`));
    expect(covered.size).toBe(SCREENS.length);
    for (const state of ['loading', 'loaded', 'empty', 'failed'] as const) expect(SCREENS.some((s) => s.state === state), state).toBe(true);
    expect([...new Set(SCREENS.map((s) => s.screen.split(',')[0]))].sort()).toEqual(['a practice question', 'a report', 'about you', 'check your mail', 'choose a new password', 'confirm an address', 'create an account', 'opening', 'recover your password', 'sign in', 'the end of a practice run', 'what to do next', 'where you stand', 'your answers on a topic'].sort());
  });

  for (const scheme of SCHEMES) {
    for (const screen of SCREENS) {
      it(`${screen.screen}, ${screen.state}, ${scheme}: no violation, and the page does not scroll sideways at ${PHONE.width} px`, async () => {
        const page = await newPhonePage(scheme);
        try {
          const run: RunState = newRunState();
          const other = (route: Route) => answer(route, screen.answers);
          await page.route(`${server.origin}/v1/**`, (route) => (screen.practice === true ? practiceAnswer(route, run, other) : other(route)));
          await page.goto(`${server.origin}${screen.path}`);
          if (screen.practice === true) await page.getByRole('region', { name: 'Question 1' }).waitFor();
          if (screen.act !== undefined) await screen.act(page);
          await screen.ready(page);
          expect(await violations(page)).toEqual([]);
          expect(await sidewaysOverflow(page), 'the page is wider than the screen').toBe(0);
          await photograph(page, screen, scheme);
        } finally {
          await page.close();
        }
      });
    }
  }

  for (const scheme of SCHEMES) {
    it(`the paper being sat: a question, answered and not, the confirmation to submit and the marks, ${scheme}`, async () => {
      // its own server: a paper handed in is handed in, so the second scheme begins with a paper that has not been
      const own = new StubServer({ distDir: environment.distDir, durationMs: 3_600_000, intervalCapMs: 120_000 });
      await own.start();
      const page = await newPhonePage(scheme);
      try {
        // the stub server marks nothing, so the one read of the marks is answered here, once the paper is handed in
        await page.route(`${own.origin}/v1/**`, (route) => {
          const path = new URL(route.request().url()).pathname;
          if (/\/attempts\/[^/]+\/result$/u.test(path)) {
            const slot = (n: number) => `00000000-0000-4000-8000-0000000000a${n}`;
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ attemptId: 'a', status: 'scored', score: { scoreRecordId: 's', attemptId: 'a', generation: 1, totalRaw: '8', totalMaxAvailable: '12', computedAt: '2026-10-21T08:41:00.000Z', sectionScores: [], itemOutcomes: [1, 2, 3].map((n) => ({ slotId: slot(n), correctness: n === 2 ? 'incorrect' : 'correct', marksAwarded: n === 2 ? '0' : '4', marksAvailable: '4', ruleAppliedId: 'r' })) } }) });
          }
          return path === '/v1/identity/session' ? answer(route, { '/v1/identity/session': SIGNED_IN }) : route.fallback();
        });
        await page.goto(`${own.origin}/?form=00000000-0000-4000-8000-0000000000f1&session=2026-01-27/shift-1`);
        await page.getByRole('region', { name: 'Question 1' }).waitFor();
        expect(await violations(page), 'a question not yet answered').toEqual([]);
        expect(await sidewaysOverflow(page)).toBe(0);
        await photograph(page, { screen: 'a paper', state: 'unanswered' }, scheme);
        await page.getByRole('radio').first().check();
        await page.getByRole('button', { name: 'Submit paper' }).click();
        await page.getByRole('alertdialog', { name: 'Confirm submission' }).waitFor();
        expect(await violations(page), 'the confirmation to submit').toEqual([]);
        expect(await sidewaysOverflow(page)).toBe(0);
        await photograph(page, { screen: 'a paper', state: 'confirming' }, scheme);
        await page.getByRole('button', { name: 'Yes, submit' }).click();
        await page.getByRole('heading', { name: '8 out of 12' }).waitFor({ timeout: 30_000 });
        expect(await violations(page), 'the marks').toEqual([]);
        expect(await sidewaysOverflow(page)).toBe(0);
        await photograph(page, { screen: 'a paper', state: 'marked' }, scheme);
      } finally {
        await page.close();
        await own.stop();
      }
    });

    it(`the paper being sat, when the server is failing, ${scheme}`, async () => {
      const down = new StubServer({ distDir: environment.distDir, durationMs: 3_600_000, intervalCapMs: 120_000 });
      await down.start();
      down.outage = '503';
      const page = await newPhonePage(scheme);
      try {
        await page.route(`${down.origin}/v1/identity/session`, (route) => answer(route, { '/v1/identity/session': SIGNED_IN }));
        await page.goto(`${down.origin}/?form=00000000-0000-4000-8000-0000000000f1&session=2026-01-27/shift-1`);
        await page.getByRole('alert').or(page.getByRole('status')).first().waitFor();
        expect(await violations(page)).toEqual([]);
        expect(await sidewaysOverflow(page)).toBe(0);
      } finally {
        await page.close();
        await down.stop();
      }
    });
  }
});

/**
 * The design of the screen a student spends their time on: where things are, which a stylesheet decides and a unit test in a simulated browser cannot see. Each is a measurement in a real Chrome, of the
 * built app, on a run the test serves (`practice-run.ts`).
 */
describe('the question screen, measured', () => {
  async function checkedRun(scheme: Scheme, choose: RegExp): Promise<Page> {
    const page = await newPhonePage(scheme);
    const run = newRunState();
    await page.route(`${server.origin}/v1/**`, (route) => practiceAnswer(route, run, (other) => answer(other, PRACTICE_BASE)));
    await openRun(page, server.origin);
    await page.getByRole('radio', { name: choose }).check();
    await page.getByRole('button', { name: 'Check answer' }).click();
    await page.getByText('The method').first().waitFor();
    return page;
  }

  for (const scheme of SCHEMES) {
    it(`each answer label sits inside its own option's row, and no other, by position on the page, ${scheme}`, async () => {
      const page = await checkedRun(scheme, /option c/iu); // c is chosen and wrong; b is right
      try {
        const rows = page.locator('label.qb-option');
        expect(await rows.count()).toBe(4);
        const boxes: Array<{ x: number; y: number; width: number; height: number }> = [];
        for (let index = 0; index < 4; index += 1) boxes.push((await rows.nth(index).boundingBox())!);
        // the rows are separate boxes, one under the other, none overlapping
        for (let index = 1; index < 4; index += 1) expect(boxes[index]!.y, `row ${index + 1} starts below row ${index}`).toBeGreaterThanOrEqual(boxes[index - 1]!.y + boxes[index - 1]!.height - 0.5);
        const inside = (point: { x: number; y: number }, box: { x: number; y: number; width: number; height: number }) => point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
        for (const [wording, owner] of [['The correct answer', 1], ['Your answer', 2]] as const) {
          const label = await page.getByText(wording, { exact: true }).boundingBox();
          expect(label, wording).not.toBeNull();
          const centre = { x: label!.x + label!.width / 2, y: label!.y + label!.height / 2 };
          const holders = boxes.map((box, index) => (inside(centre, box) ? index : -1)).filter((index) => index !== -1);
          expect(holders, `"${wording}" is in row ${owner + 1} and no other`).toEqual([owner]);
          // and it is in the row of the option it is about, not one beside the radio button of the next
          expect(await rows.nth(owner).getByText(wording, { exact: true }).count()).toBe(1);
        }
        expect(await rows.nth(0).getByText(/correct answer|your answer/iu).count()).toBe(0);
        expect(await rows.nth(3).getByText(/correct answer|your answer/iu).count()).toBe(0);
      } finally {
        await page.close();
      }
    });
  }

  /** How many of the options have something other than themselves drawn over their middle, each looked at where a person would scroll to it. */
  const coveredOptions = (page: Page): Promise<number> =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll('label.qb-option')).filter((option) => {
        option.scrollIntoView({ block: 'end' });
        const box = option.getBoundingClientRect();
        return [box.top + 4, box.top + box.height / 2, box.bottom - 4].some((y) => document.elementFromPoint(box.left + box.width / 2, y)?.closest('label.qb-option') !== option);
      }).length,
    );

  for (const size of [PHONE, { width: 390, height: 844 }, { width: 1440, height: 900 }] as const) {
    it(`nothing covers an option at ${size.width} by ${size.height}, and the check button is directly under the last one`, async () => {
      const page = await newPhonePage('light');
      const run = newRunState();
      try {
        await page.setViewportSize(size);
        await page.route(`${server.origin}/v1/**`, (route) => practiceAnswer(route, run, (other) => answer(other, PRACTICE_BASE)));
        await openRun(page, server.origin);
        expect(await coveredOptions(page)).toBe(0);
        const last = (await page.locator('label.qb-option').last().boundingBox())!;
        const button = (await page.getByRole('button', { name: 'Check answer' }).boundingBox())!;
        expect(button.y - (last.y + last.height)).toBeGreaterThanOrEqual(0);
        expect(button.y - (last.y + last.height)).toBeLessThan(48);
        expect(await page.evaluate(() => Array.from(document.querySelectorAll('.qb-sitting *')).filter((element) => ['sticky', 'fixed'].includes(getComputedStyle(element).position)).length)).toBe(0);
      } finally {
        await page.close();
      }
    });
  }

  it('at 200% text size the main button is still reached, uncovered, and covers nothing', async () => {
    const page = await newPhonePage('light');
    const run = newRunState();
    try {
      await page.route(`${server.origin}/v1/**`, (route) => practiceAnswer(route, run, (other) => answer(other, PRACTICE_BASE)));
      await openRun(page, server.origin);
      // twice the text, as a person who has asked their phone for large text has it: everything is in rem, so everything follows
      await page.addStyleTag({ content: 'html { font-size: 200%; }' });
      await page.getByRole('radio', { name: /option b/iu }).check();
      const button = page.getByRole('button', { name: 'Check answer' });
      await button.scrollIntoViewIfNeeded();
      const box = (await button.boundingBox())!;
      expect(box.y, 'the button is inside the window, from the top').toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, 'the button is inside the window, from the bottom').toBeLessThanOrEqual(PHONE.height);
      expect(box.x + box.width, 'and inside it from the side').toBeLessThanOrEqual(PHONE.width);
      const covering = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.textContent ?? null, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
      expect(covering, 'what is at the middle of the button is the button').toBe('Check answer');
      expect(await sidewaysOverflow(page)).toBe(0);
      expect(await coveredOptions(page)).toBe(0);
      await button.click();
      await page.getByRole('button', { name: 'Next question' }).waitFor();
    } finally {
      await page.close();
    }
  });

  it('on a short screen a long equation and a wide table stay inside their own boxes', async () => {
    const page = await newPhonePage('light');
    const run = newRunState();
    try {
      await page.route(`${server.origin}/v1/**`, (route) => practiceAnswer(route, run, (other) => answer(other, PRACTICE_BASE)));
      await openRun(page, server.origin);
      const scrolled = await page.evaluate(() => ({ height: window.innerHeight, page: document.documentElement.scrollHeight }));
      expect(scrolled.page, 'the question is longer than the window').toBeGreaterThan(scrolled.height);
      expect(await sidewaysOverflow(page)).toBe(0);
      // the equation and the table are wider than the window and scroll inside what holds them
      const wide = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>('.qb-scroll, math, [style*="overflow-x"]'))
          .filter((box) => box.scrollWidth > box.clientWidth + 1)
          .map((box) => ({ holds: box.localName === 'math' ? 'an equation' : 'a table', inside: box.getBoundingClientRect().right <= window.innerWidth + 1, scrolls: getComputedStyle(box).overflowX })),
      );
      // each of the two is wider than the window and has a box of its own that scrolls: the table does not break its words to fit, and the equation is not squeezed
      expect(new Set(wide.map((box) => box.holds))).toEqual(new Set(['a table', 'an equation']));
      for (const box of wide) expect(box).toMatchObject({ inside: true, scrolls: 'auto' });
      expect(await sidewaysOverflow(page)).toBe(0);
    } finally {
      await page.close();
    }
  });
});

/**
 * Things that touched: two controls, a button and what is said about it, a topic and the button above it, a heading and the line before it, an empty band inside an option, a sentence whose lines were uneven. Each is a
 * measurement of the built app in a real Chrome: a gap in pixels between two boxes, and not a look.
 */
describe('nothing touches, measured', () => {
  const MIN_GAP = 8;
  const open = async (screenName: string, state: string): Promise<{ page: Page; run: RunState }> => {
    const screen = SCREENS.find((s) => s.screen === screenName && s.state === state)!;
    const page = await newPhonePage('light');
    const run = newRunState();
    const other = (route: Route) => answer(route, screen.answers);
    await page.route(`${server.origin}/v1/**`, (route) => (screen.practice === true ? practiceAnswer(route, run, other) : other(route)));
    await page.goto(`${server.origin}${screen.path}`);
    if (screen.practice === true) await page.getByRole('region', { name: 'Question 1' }).waitFor();
    await screen.ready(page);
    // A screen that changes state (a failing server's message replacing "loading") is drawn again and fades in again, after the first fade has finished: so wait, look again, and go on only when nothing is moving.
  await page.evaluate(async () => {
    for (let looks = 0; looks < 20; looks += 1) {
      await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (document.getAnimations().length === 0) return;
    }
  });
    return { page, run };
  };
  const box = async (locator: ReturnType<Page['locator']>) => (await locator.first().boundingBox())!;
  const gap = (upper: { y: number; height: number }, lower: { y: number }) => lower.y - (upper.y + upper.height);

  it('a link that stands alone in its paragraph is as tall as a thumb needs, whatever the font it is drawn in', async () => {
    for (const [screenName, state, name] of [['recover your password', 'loaded', 'Back to sign in']] as const) {
      const { page } = await open(screenName, state);
      try {
        expect((await box(page.getByRole('link', { name }))).height, `${name} on ${screenName}`).toBeGreaterThanOrEqual(24);
      } finally {
        await page.close();
      }
    }
  });

  it('"Clear my answer" and "Flag for review" are apart', async () => {
    const { page } = await open('a practice question', 'loaded');
    try {
      const clear = await box(page.getByRole('button', { name: 'Clear my answer' }));
      const flag = await box(page.getByRole('button', { name: 'Flag for review' }));
      // side by side, and not one above the other
      expect(flag.x - (clear.x + clear.width)).toBeGreaterThanOrEqual(MIN_GAP);
      expect(Math.abs(flag.y - clear.y)).toBeLessThan(2);
      // and still so in a font wider than this machine's, as another machine's may be: the words wrap inside a button before a button moves under the other
      await page.addStyleTag({ content: 'button { letter-spacing: 0.25em; }' });
      const wideClear = await box(page.getByRole('button', { name: 'Clear my answer' }));
      const wideFlag = await box(page.getByRole('button', { name: 'Flag for review' }));
      expect(wideFlag.x - (wideClear.x + wideClear.width)).toBeGreaterThanOrEqual(MIN_GAP);
      expect(Math.abs(wideFlag.y - wideClear.y)).toBeLessThan(2);
      expect(await sidewaysOverflow(page)).toBe(0);
    } finally {
      await page.close();
    }
  });

  it('an option row has no empty band under its text: the space below the text is the row\'s own padding', async () => {
    const { page } = await open('a practice question', 'loaded');
    try {
      const measured = await page.evaluate(() => {
        const row = document.querySelector<HTMLElement>('label.qb-option')!;
        const body = row.querySelector<HTMLElement>('.qb-option__body')!;
        const text = Array.from(body.querySelectorAll<HTMLElement>('*')).filter((element) => element.children.length === 0 && (element.textContent ?? '').trim() !== '').at(-1)!;
        return { below: row.getBoundingClientRect().bottom - text.getBoundingClientRect().bottom, padding: parseFloat(getComputedStyle(row).paddingBottom) };
      });
      expect(measured.below).toBeLessThanOrEqual(measured.padding + 6);
    } finally {
      await page.close();
    }
  });

  it('on the report, a topic does not touch the button above it', async () => {
    const { page } = await open('a report', 'loaded');
    try {
      const first = await box(page.getByRole('button', { name: /^Practise / }));
      const next = await box(page.locator('ol.qb-findings > li').nth(1));
      expect(gap(first, next)).toBeGreaterThanOrEqual(MIN_GAP);
    } finally {
      await page.close();
    }
  });

  it("on a topic's page, the heading does not touch the line above it", async () => {
    const { page } = await open('your answers on a topic', 'loaded');
    try {
      const line = await box(page.locator('.qb-standing'));
      const heading = await box(page.getByRole('heading', { name: 'Questions you answered' }));
      expect(gap(line, heading)).toBeGreaterThanOrEqual(MIN_GAP);
    } finally {
      await page.close();
    }
  });

  it('on "Check your mail" the lines of a sentence are as tall as each other', async () => {
    const { page } = await open('check your mail', 'loaded');
    try {
      const heights = await page.evaluate(() => {
        const paragraph = Array.from(document.querySelectorAll<HTMLElement>('p')).find((p) => p.querySelector('a') !== null && /carry on/u.test(p.textContent ?? ''))!;
        const range = document.createRange();
        range.selectNodeContents(paragraph);
        const tops = new Map<number, number>();
        for (const rect of Array.from(range.getClientRects())) tops.set(Math.round(rect.top), Math.max(tops.get(Math.round(rect.top)) ?? 0, rect.height));
        const lines = Array.from(tops.keys()).sort((a, b) => a - b);
        return lines.slice(1).map((top, index) => top - (lines[index] as number));
      });
      expect(heights.length, 'the sentence wraps, as it does at 360 px').toBeGreaterThan(0);
      for (const step of heights) expect(Math.abs(step - heights[0]!)).toBeLessThanOrEqual(1);
      const paragraphHeight = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('p')!).lineHeight));
      expect(heights[0]!).toBeLessThanOrEqual(paragraphHeight + 1);
    } finally {
      await page.close();
    }
  });

  it('a message about a button is below it with room', async () => {
    const page = await newPhonePage('light');
    try {
      await page.route(`${server.origin}/v1/**`, (route) => answer(route, { '/v1/identity/session': SIGNED_IN, '/v1/learning/profile': ok(scopedProfile()), '/v1/learning/review-plan': ok(plan({ due: [scheduled(1)] })), '/v1/learning/concept-names': ok({ concepts: [TOPICS[0]] }) }));
      await page.goto(`${server.origin}/`);
      await page.getByRole('heading', { name: 'Kinematics' }).waitFor();
      await page.getByRole('button', { name: 'Practise this' }).click();
      const alert = page.getByRole('alert');
      await alert.waitFor();
      const button = await box(page.getByRole('button', { name: 'Practise this' }));
      expect(gap(button, await box(alert))).toBeGreaterThanOrEqual(MIN_GAP);
    } finally {
      await page.close();
    }
  });
});
