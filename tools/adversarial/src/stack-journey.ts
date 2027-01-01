import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { afterAll, describe, expect, it } from 'vitest';
import { launchChrome, type RunningChrome } from './chrome.js';
import { PROFILE_PREFIX } from './profiles.js';

/**
 * A stranger, in a real Chrome, against the booted stack (M8-44): creates an account, reads the link from the message the stack wrote, confirms the address, continues from the
 * confirmation to the questions about the exam, says which exam, skips the chapters, signs out and in again, sits the starting check, submits it, is told the first topic to work on,
 * and practises it from where they stand. On the way it holds the app to what it promises: the check is reached without choosing chapters; it shows no answer before its result; a
 * recommended topic with nothing new left offers a choice and starts nothing else; a topic practised from where they stand is the topic of the run; and nothing covers an option, on a
 * phone or on a desktop.
 * Every step is the page's own control; the only thing read from outside the page is the message, from the directory the stack writes mail to (a stack without the SES settings writes files;
 * one with them sends through SES, which this does not exercise).
 *
 * It is the journey `tools/stack-journey/journey.mjs` runs over HTTP, run through the learner app, so what it adds is the app: the sign-in, the cookie, the echo header, the screens, the
 * onboarding and the practice screen on the built bundle behind the proxy. It is one learner on one machine with nobody reading anything: a floor on the machine's share of the ten
 * minutes, and not the criterion. Waits are for conditions, not durations; the only clock is the timeout that fails a condition that never comes true.
 *
 *   STACK_URL             where the learner app is served (default http://localhost:8080); the link in the message must be on the same origin
 *   MAIL_DIR              the directory the stack writes its mail to (required)
 *   STUDIO_URL, STUDIO_ADMIN_FILE  Studio's address and a file holding who an administrator is (`tools/stack-journey/studio.mjs` writes it): given, a second run signs in to Studio in the browser
 *   STACK_BROWSER_REPORT  a file to write the steps and their times to, as JSON (optional)
 *   EXAM_CODE, YEAR       the exam to choose (default JEE_MAIN, 2026)
 */
const BASE = (process.env['STACK_URL'] ?? 'http://localhost:8080').replace(/\/$/u, '');
const MAIL_DIR = process.env['MAIL_DIR'];
const STUDIO = process.env['STUDIO_URL']?.replace(/\/$/u, '');
const STUDIO_ADMIN_FILE = process.env['STUDIO_ADMIN_FILE'];
const REPORT = process.env['STACK_BROWSER_REPORT'];
const EXAM = `${process.env['EXAM_CODE'] ?? 'JEE_MAIN'}|${process.env['YEAR'] ?? '2026'}`;
const PASSWORD = 'a long and ordinary passphrase';
const RUN_LENGTH = 10;
const WAIT = 20_000;
const SIZES = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
] as const;
const ANSWERS_SHOWN = /That is right|common trap|The method|The right answer/u;

/** How many options something else is drawn over, each one scrolled into view, at each of the two sizes. */
async function coveredOptions(page: Page): Promise<number> {
  let covered = 0;
  for (const size of SIZES) {
    await page.setViewportSize(size);
    covered += await page.evaluate(() => {
      const options = Array.from(document.querySelectorAll('label.qb-option'));
      if (options.length === 0) return 1_000; // nothing to measure is not a pass
      return options.filter((option) => {
        option.scrollIntoView({ block: 'end' });
        const box = option.getBoundingClientRect();
        return [box.top + 4, box.top + box.height / 2, box.bottom - 4].some((y) => document.elementFromPoint(box.left + box.width / 2, y)?.closest('label.qb-option') !== option);
      }).length;
    });
  }
  return covered;
}

interface Step {
  readonly step: string;
  readonly ms: number;
}

async function messageFor(address: string): Promise<string> {
  if (MAIL_DIR === undefined) throw new Error('MAIL_DIR is not set, so the message cannot be read');
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const names = (await readdir(MAIL_DIR).catch(() => [])).filter((name) => name.endsWith('-email_verification.txt')).sort().reverse();
    for (const name of names) {
      const contents = await readFile(join(MAIL_DIR, name), 'utf8');
      if (contents.startsWith(`To: ${address}\n`)) return contents;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`no verification message for ${address} appeared in ${MAIL_DIR}`);
}

async function describePage(page: Page): Promise<string> {
  const text = await page.evaluate(() => document.body.innerText).catch(() => '(the page could not be read)');
  return `at ${page.url()}\n${text.slice(0, 1_500)}`;
}

describe('a stranger reaches a first named recommendation in a real browser', () => {
  let chrome: RunningChrome | undefined;
  let profile: string | undefined;
  afterAll(async () => {
    await chrome?.close().catch(() => undefined);
    if (profile !== undefined) await rm(profile, { recursive: true, force: true });
  });

  it('registers, confirms the address, skips the chapters, sits the starting check, reads the topic to work on and practises it', async () => {
    profile = await mkdtemp(join(tmpdir(), PROFILE_PREFIX));
    chrome = await launchChrome(profile);
    const page = await chrome.context.newPage();
    const problems: string[] = [];
    page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
    page.on('pageerror', (error) => problems.push(String(error)));

    const address = `stranger-${Date.now().toString(36)}@example.com`;
    const steps: Step[] = [];
    const timed = async <T>(step: string, run: () => Promise<T>): Promise<T> => {
      const began = performance.now();
      try {
        const value = await run();
        steps.push({ step, ms: Math.round((performance.now() - began) * 10) / 10 });
        return value;
      } catch (error) {
        throw new Error(`${step}: ${error instanceof Error ? error.message : String(error)}\n${await describePage(page)}\nconsole errors: ${problems.slice(-5).join(' | ')}`);
      }
    };
    const heading = (name: string | RegExp) => page.getByRole('heading', { name }).waitFor({ timeout: WAIT });

    await timed('open the app and be shown where to sign in', async () => {
      await page.goto(`${BASE}/`);
      await heading('Sign in');
    });
    await timed('go to creating an account', async () => {
      await page.getByRole('link', { name: 'Create an account' }).click();
      await heading('Create an account');
    });
    await timed('create the account', async () => {
      await page.getByLabel('Email address').fill(address);
      await page.getByLabel('Choose a password').fill(PASSWORD);
      await page.getByRole('button', { name: 'Create account' }).click();
      // signed in by creating it, so the next thing is the exam question and not a request to go to mail
      await page.getByRole('form', { name: 'Your exam' }).waitFor({ timeout: WAIT });
    });
    const message = await timed('read the link from the message', () => messageFor(address));
    const link = /Or open (\S+)/u.exec(message)?.[1];
    expect(link, `the message has no link:\n${message}`).toBeDefined();
    expect(new URL(link as string).origin, 'the link is not on the address the app is served from').toBe(new URL(BASE).origin);
    await timed('open the link and have the address confirmed', async () => {
      await page.goto(link as string);
      await heading('Your address is confirmed');
    });
    await timed('continue from the confirmation to the questions about the exam, not to an empty home', async () => {
      await page.getByRole('link', { name: 'Continue' }).click();
      await heading('About you');
      await page.getByRole('form', { name: 'Your exam' }).waitFor({ timeout: WAIT });
    });
    await timed('say which exam', async () => {
      await page.getByRole('combobox').selectOption(EXAM);
      await page.getByRole('button', { name: 'Continue' }).click();
    });
    await timed('say which class', async () => {
      await page.getByRole('form', { name: 'Your class' }).waitFor({ timeout: WAIT });
      await page.getByRole('radio', { name: 'Class 12' }).check();
      await page.getByRole('button', { name: 'Continue' }).click();
    });
    await timed('skip the chapters', async () => {
      await page.getByRole('form', { name: 'What you have studied' }).waitFor({ timeout: WAIT });
      await page.getByRole('link', { name: 'Skip for now' }).click();
      await heading('See where you stand');
      await page.getByText('across the whole syllabus').waitFor({ timeout: WAIT });
    });
    await timed('sign out', async () => {
      await page.goto(`${BASE}/`);
      await page.getByText('Account', { exact: true }).click();
      await page.getByRole('button', { name: 'Sign out' }).click();
      await heading('Sign in');
    });
    await timed('sign in', async () => {
      await page.getByLabel('Email address').fill(address);
      await page.getByLabel('Password').fill(PASSWORD);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await heading('What to do next');
    });

    // the session is a cookie script cannot read, and nothing about it is in the page's own storage (ADR-0065)
    const visible = await page.evaluate(() => ({ cookies: document.cookie, keys: Object.keys(window.localStorage), values: Object.values(window.localStorage).join(' ') }));
    expect(visible.cookies, 'the session cookie is readable by script').not.toContain('qb_session');
    expect(visible.cookies, 'the second cookie is not there to be echoed').toContain('qb_csrf=');
    expect(visible.keys, 'a token is kept in localStorage').not.toContain('qb-dev-token');
    expect(visible.values, 'a cookie value is kept in localStorage').not.toContain('qb_session');

    await timed('start the diagnostic', async () => {
      await page.goto(`${BASE}/`);
      await heading('See where you stand');
      await page.getByRole('button', { name: 'Start', exact: true }).click();
      await page.getByRole('region', { name: /^Question \d/u }).waitFor({ timeout: WAIT });
    });
    /** Nothing on the screen says what is right: no way to ask, and no words of an answer. */
    const showsNoAnswer = async (where: string): Promise<void> => {
      expect(await page.getByRole('button', { name: /Check answer|Show me the answer/u }).count(), `${where}: an answer can be asked for`).toBe(0);
      expect(await page.getByText(ANSWERS_SHOWN).count(), `${where}: an answer is shown`).toBe(0);
    };
    await timed('answer the questions, with no answer shown and nothing over an option', async () => {
      for (let question = 1; question <= RUN_LENGTH; question += 1) {
        if (question > 1) {
          await page.getByRole('button', { name: new RegExp(`^Question ${question}(,|$)`, 'u') }).click();
          await page.getByRole('region', { name: `Question ${question}` }).waitFor({ timeout: WAIT });
        }
        await page.getByRole('button', { name: 'I don’t know this one' }).waitFor({ timeout: WAIT });
        expect(await coveredOptions(page), `question ${question} of the check`).toBe(0);
        await page.getByRole('radio').first().check();
        await showsNoAnswer(`question ${question}`);
      }
    });
    await timed('finish the run', async () => {
      await page.getByRole('button', { name: 'Finish', exact: true }).click();
      await showsNoAnswer('being asked to submit');
      await page.getByRole('button', { name: 'Yes, submit' }).click();
      await page.getByRole('link', { name: 'Back to what to do next' }).waitFor({ timeout: WAIT });
      await page.getByRole('heading', { level: 1, name: /of 10 right/u }).waitFor({ timeout: WAIT });
      // and on the result it is there to be read
      await page.locator('button.qb-row').first().click();
      await page.getByRole('region', { name: 'The method' }).first().waitFor({ timeout: WAIT });
    });
    await timed('wait for the run to be scored and recorded', async () => {
      // scored in the background, as in the HTTP journey, so the map is asked (from the page, with the session it holds) until it holds an answer; home is not reloaded to find out, since
      // each load is several reads of the profile and the limit on those is a person's, not a poll's
      for (let attempt = 0; attempt < 150; attempt += 1) {
        const assessed = await page.evaluate(async () => (await (await fetch('/v1/learning/concept-map', { credentials: 'include' })).json()).assessedCount as number | undefined);
        if (typeof assessed === 'number' && assessed > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('the run was submitted and the map is still empty after fifteen seconds');
    });
    const topic = await timed('read the first topic to work on', async () => {
      await page.goto(`${BASE}/`);
      await page.getByText(/^(You got \d+ of \d+ wrong on this|We have only one answer from you on this|You got all \d+ right)/u).waitFor({ timeout: WAIT });
      return (await page.getByRole('heading', { level: 2 }).first().innerText()).trim();
    });
    expect(topic.length, 'the topic has no name').toBeGreaterThan(0);
    expect(topic, 'the topic is named by an identifier').not.toMatch(/^[0-9a-f-]{8,}$/u);

    // the home screen stays open on this recommendation while, in another tab, the same learner practises everything there is on it
    const other = await chrome.context.newPage();
    await timed('practise that topic from where you stand, and get a run on it', async () => {
      await other.goto(`${BASE}/?map=1`);
      await other.getByRole('heading', { level: 1, name: 'Where you stand' }).waitFor({ timeout: WAIT });
      // a subject with nothing but such topics shows them already open, where a press would shut them: only the shut ones are pressed
      await other.getByText(/^Not enough answers yet \(\d+\)$/u).first().waitFor({ timeout: WAIT });
      for (const group of await other.getByText(/^Not enough answers yet \(\d+\)$/u).all()) {
        if (!(await group.evaluate((summary) => (summary.closest('details') as HTMLDetailsElement).open))) await group.click();
      }
      await other.getByRole('button', { name: `Practise ${topic}`, exact: true }).click();
      await other.getByRole('button', { name: 'Start the short run' }).click();
      await other.getByRole('heading', { level: 1, name: new RegExp(`^Practising: ${topic.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')} `, 'u') }).waitFor({ timeout: WAIT });
      expect(await coveredOptions(other), 'a practice question').toBe(0);
    });
    await timed('press the recommendation, now with nothing new: a choice, and no run', async () => {
      const started: string[] = [];
      page.on('request', (request) => request.method() === 'POST' && /\/attempts(\/|$)/u.test(new URL(request.url()).pathname) && started.push(request.url()));
      await page.getByRole('button', { name: 'Practise this' }).click();
      await page.getByRole('group', { name: `Practise ${topic}` }).waitFor({ timeout: WAIT });
      await page.getByText(/answered all .*questions? we have on/u).waitFor({ timeout: WAIT });
      await page.getByRole('button', { name: 'Try them again' }).waitFor({ timeout: WAIT });
      await page.getByRole('button', { name: 'Back', exact: true }).waitFor({ timeout: WAIT });
      expect(started, 'a run was started without being chosen').toEqual([]);
      expect(new URL(page.url()).search, 'the page left home').toBe('');
    });
    await other.close();

    await timed('delete the account from its menu, with the password', async () => {
      await page.goto(`${BASE}/`);
      await page.getByText('Account', { exact: true }).click();
      await page.getByText('Delete my account', { exact: true }).click();
      const asked = page.getByRole('region', { name: 'Delete your account' });
      await asked.getByLabel('Your password').fill(PASSWORD);
      await asked.getByRole('button', { name: 'Delete it for good' }).click();
      await heading('Sign in');
      await page.getByText('Your account has been deleted.').waitFor({ timeout: WAIT });
    });
    await timed('be refused at signing in again', async () => {
      await page.getByLabel('Email address').fill(address);
      await page.getByLabel('Password').fill(PASSWORD);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByRole('alert').waitFor({ timeout: WAIT });
      expect(await page.getByRole('heading', { name: 'What to do next' }).count(), 'a deleted account signed in').toBe(0);
    });

    const total = Math.round(steps.reduce((sum, entry) => sum + entry.ms, 0));
    const lines = steps.map((entry) => `  ${entry.step.padEnd(58)} ${String(entry.ms).padStart(9)} ms`);
    const text = `FIRST RECOMMENDATION IN A REAL BROWSER (${BASE}; headless Chrome, one learner, one machine) total ${total} ms\n${lines.join('\n')}\nfirst topic to work on: ${topic}\n`;
    process.stdout.write(text);
    if (REPORT !== undefined) await writeFile(REPORT, JSON.stringify({ totalMs: total, steps, topic, text }, null, 2));
    expect(problems.filter((problem) => !/Failed to load resource/u.test(problem)), 'the page logged errors').toEqual([]);
  });
  it.skipIf(STUDIO === undefined || STUDIO_ADMIN_FILE === undefined)('an administrator signs in to Studio on its own address, in a real browser, and is shown the people', async () => {
    const who = JSON.parse(await readFile(STUDIO_ADMIN_FILE as string, 'utf8')) as { email: string; password: string };
    // the first run's browser is closed and its profile removed before this one starts its own
    await chrome?.close().catch(() => undefined);
    if (profile !== undefined) await rm(profile, { recursive: true, force: true });
    profile = await mkdtemp(join(tmpdir(), PROFILE_PREFIX));
    chrome = await launchChrome(profile);
    const page = await chrome.context.newPage();
    // Studio shows nothing to author on with a window narrower than 1280 px (FRONTEND §2), and a headless window is narrower
    await page.setViewportSize({ width: 1400, height: 900 });
    try {
      await page.goto(`${STUDIO}/`);
      await page.getByRole('heading', { name: 'Sign in to the Studio' }).waitFor({ timeout: WAIT });
      await page.getByLabel('Email').fill(who.email);
      await page.getByLabel('Password').fill(who.password);
      await page.getByRole('button', { name: 'Sign in' }).click();
      // the first administrator has one place to be, so there is no sidebar to wait for: the page of people is what they land on
      await page.getByRole('heading', { name: 'People', exact: true }).waitFor({ timeout: WAIT });
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n${await describePage(page)}`);
    }
    expect(await page.getByRole('heading', { name: 'Sign in to the Studio' }).count(), 'still at the sign-in').toBe(0);
    const cookies = await chrome.context.cookies(STUDIO as string);
    const session = cookies.find((cookie) => cookie.name === 'qb_session');
    expect(session?.secure && session.httpOnly, 'the session cookie is not Secure and HttpOnly').toBe(true);
    expect(await page.evaluate(() => document.cookie), 'script can read the session').not.toContain('qb_session');
  });
});
