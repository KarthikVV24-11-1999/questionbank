import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, mkdirSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright-core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run as bootstrapAdmin } from '../../bootstrap-admin.js';
import { MemoryMail } from '../../contexts/identity/infrastructure/mail-adapters.js';
import { TEST_SIGNING_SEED } from '../../testing/assessment-fakes.js';
import { COMPOSED_CONFIG } from '../../testing/composed-generation.js';
import { DATABASE_URL, connectTestDatabase, type TestDatabase } from '../../testing/database.js';
import { uuidFactory } from '../../testing/generation-context.js';
import { serveOnLoopback } from '../../testing/loopback.js';
import { seedPublishedSyllabus } from '../../testing/published-syllabus.js';
import { unlimited } from '../../testing/rate-limits.js';
import { createRecordingTelemetry } from '../observability/recording-telemetry.js';
import { createApplication } from './app-factory.js';

/**
 * The whole path of a question, in a real Chrome, against both apps as they are built, the real API and a real Postgres, with nothing between them but a proxy per app that serves the
 * build and forwards `/v1/` (as a deployment's front door does): an administrator gives three people their roles on the People page; the author writes a four-option question with an
 * equation inside a sentence and a number question, and sends both; the reviewer asks for changes on the first, the author fixes it, and the reviewer approves both; Content operations
 * publishes both, typing the password; and a student is given them in practice, answers, and reads the solutions.
 *
 * One step is not a click: the student's practice run is made and started through the API, as the student, and then opened and answered in the learner app. Starting one from the
 * screen needs the ten-question check first, and the check needs a bank of ten, which this test does not build; the run is the same call the screen makes.
 *
 * What a screen reader would be told, and what the colours do in light and dark, are checked here and not in jsdom, because jsdom cannot see either.
 */
const PASSWORD = 'correct horse battery staple';
const CONFIG = { ...COMPOSED_CONFIG, formPackageSigningKey: TEST_SIGNING_SEED };
const STUDIO = resolve(import.meta.dirname, '../../../../studio');
const LEARN = resolve(import.meta.dirname, '../../../../learn');
const SHOTS = process.env['STUDIO_SHOTS'];

const CHROMES = [process.env['CHROME_PATH'], '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'].filter((path): path is string => path !== undefined && path.length > 0);

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.map': 'application/json' };

let database: TestDatabase;
let app: INestApplication;
let site: Server;
let origin = '';
let learnOrigin = '';
let dist = '';
let learnDist = '';
let learnSite: Server;
let syllabus: Awaited<ReturnType<typeof seedPublishedSyllabus>>;
let browser: Browser;
let apiPort = 0;
const mail = new MemoryMail();

/** The built Studio, and the API behind the same origin, as a deployment's front door serves them. */
function serveBuild(dist: string): Promise<Server> {
  const server = createServer((incoming, outgoing) => {
    const url = new URL(incoming.url ?? '/', 'http://x');
    if (url.pathname.startsWith('/v1/')) {
      const forwarded = httpRequest({ host: '127.0.0.1', port: apiPort, method: incoming.method, path: `${url.pathname}${url.search}`, headers: incoming.headers }, (answer) => {
        outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(outgoing);
      });
      forwarded.on('error', () => void outgoing.writeHead(502).end());
      incoming.pipe(forwarded);
      return;
    }
    const wanted = normalize(join(dist, url.pathname));
    const file = wanted.startsWith(dist) && existsSync(wanted) && statSync(wanted).isFile() ? wanted : join(dist, 'index.html');
    outgoing.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

/** The topic is found and chosen with the keyboard alone: type part of its name, and Enter. */
async function chooseTopic(page: Page): Promise<void> {
  const field = page.getByRole('combobox', { name: 'Topic' });
  // shut until the topics have arrived, when focusing it would go nowhere
  await expect.poll(() => field.isEnabled()).toBe(true);
  await field.focus();
  await page.keyboard.type('kinem');
  await page.getByRole('option', { name: 'Physics › Mechanics › Kinematics' }).waitFor();
  await page.keyboard.press('Enter');
  expect(await field.inputValue()).toBe('Physics › Mechanics › Kinematics');
  expect(await field.getAttribute('aria-expanded')).toBe('false');
}

/** The words an equation is read aloud as, changed by opening them. */
async function sayEquation(page: Page, words: string): Promise<void> {
  await page.getByRole('button', { name: 'Edit the words for equation 1 in question' }).click();
  await page.getByLabel('Read aloud words for equation 1 in question').fill(words);
  await page.getByRole('button', { name: 'Done editing the words for equation 1 in question' }).click();
}

beforeAll(async () => {
  database = await connectTestDatabase();
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
  syllabus = await seedPublishedSyllabus(database, { examCode: 'JEE_MAIN', academicYear: '2026' });

  // What a browser loads is the shipped bundle, not a dev server's rendering of the source: NODE_ENV is set because a test runner sets it to `test`, and a build under that name bundles the development copy of React.
  dist = mkdtempSync(join(tmpdir(), 'studio-dist-'));
  execFileSync(join(STUDIO, 'node_modules/.bin/vite'), ['build', '--outDir', dist, '--emptyOutDir'], { cwd: STUDIO, stdio: 'pipe', env: { ...process.env, NODE_ENV: 'production' } });

  learnDist = mkdtempSync(join(tmpdir(), 'learn-dist-'));
  execFileSync(join(LEARN, 'node_modules/.bin/vite'), ['build', '--outDir', learnDist, '--emptyOutDir'], { cwd: LEARN, stdio: 'pipe', env: { ...process.env, NODE_ENV: 'production' } });

  site = await serveBuild(dist);
  learnSite = await serveBuild(learnDist);
  origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  learnOrigin = `http://127.0.0.1:${(learnSite.address() as AddressInfo).port}`;
  app = await createApplication({ ...CONFIG, studioUrl: origin, publicUrl: learnOrigin }, { pool: database.pool, telemetry: createRecordingTelemetry(), clock: { now: () => new Date() }, identifiers: uuidFactory, mail, limiter: unlimited });
  await serveOnLoopback(app);
  apiPort = (app.getHttpServer().address() as AddressInfo).port;

  const executablePath = CHROMES.find((path) => existsSync(path));
  if (executablePath === undefined) throw new Error(`no Chrome found; looked in ${CHROMES.join(', ')} (set CHROME_PATH). This test needs a real browser and does not skip without one.`);
  browser = await chromium.launch({ executablePath, headless: true, args: process.env['CI'] === undefined ? [] : ['--no-sandbox', '--disable-dev-shm-usage'] });
  if (SHOTS !== undefined) mkdirSync(SHOTS, { recursive: true });
}, 300_000);

afterAll(async () => {
  await browser?.close();
  await new Promise((done) => site?.close(done));
  await new Promise((done) => learnSite?.close(done));
  await app?.close();
  rmSync(dist, { recursive: true, force: true });
  rmSync(learnDist, { recursive: true, force: true });
  // practice deliveries are in a ledger the down-migration will not drop
  await database?.pool.query('TRUNCATE assessment.exposure_ledger_entry, assessment.slot_check, assessment.response_event, assessment.attempt_slot, assessment.attempt CASCADE');
  await database?.revertMigrations();
  await database?.close();
}, 60_000);

const http = () => request(app.getHttpServer());
const codeIn = (to: string): string => /code is (\S+)\./u.exec(mail.sent.filter((message) => message.purpose === 'email_verification' && message.to === to).at(-1)!.body)![1]!;

interface Person {
  readonly email: string;
  readonly userId: string;
  readonly auth: string;
}
const authOf = (who: Person) => ({ Authorization: who.auth });

async function signUp(name: string): Promise<Person> {
  const email = `${name}-${randomUUID().slice(0, 8)}@example.com`;
  expect((await http().post('/v1/identity/register').send({ email, password: PASSWORD })).status).toBe(202);
  expect((await http().post('/v1/identity/email/verify').send({ token: codeIn(email) })).status).toBe(200);
  const login = await http().post('/v1/identity/login').send({ email, password: PASSWORD });
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return { email, userId: login.body.userId as string, auth: `Bearer ${login.body.sessionToken as string}` };
}

/** Axe, with the colours the page really has, in the scheme asked for: the one thing jsdom cannot judge. */
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
async function scan(page: Page, screen: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(axeSource);
    const found = await page.evaluate(async () => {
      const results = await (window as unknown as { axe: { run: (context: Document, options: unknown) => Promise<{ violations: Array<{ id: string; help: string; nodes: Array<{ target: unknown }> }> }> } }).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
      return results.violations.map((violation) => `${violation.id}: ${violation.help} ${JSON.stringify(violation.nodes.map((node) => node.target))}`);
    });
    expect(found, `${screen}, ${scheme}`).toEqual([]);
    if (SHOTS !== undefined) await page.screenshot({ path: join(SHOTS, `${screen.replaceAll(' ', '-')}-${scheme}.png`), fullPage: true });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

async function newPerson(): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  return { context, page: await context.newPage() };
}

async function signIn(page: Page, who: Person): Promise<void> {
  await page.goto(origin);
  await page.getByLabel('Email', { exact: true }).fill(who.email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

const NO_CODES = /[A-Z]{3,}_[A-Z]{3,}|\b[0-9a-f]{8}-[0-9a-f]{4}-|\bR-\d+|\bD\d{2,}\b/u;
const STEM_ONE = 'A block slides down a frictionless ramp, so that $a = g \\sin\\theta$.';
const STEM_ONE_FIXED = 'A block slides down a frictionless ramp that slopes at angle θ, so that $a = g \\sin\\theta$.';
const STEM_TWO = 'A stone falls from rest for 2 seconds. Taking g as 9.8, how fast is it going, in metres per second?';

/** What an administrator gives a person on the People page, behind the password step the first time it is asked for. */
async function give(page: Page, who: Person, role: string, subject?: string): Promise<void> {
  await page.getByRole('button', { name: 'Students', exact: true }).click();
  await page.getByRole('button', { name: `Edit ${who.email}` }).click();
  const panel = page.getByRole('dialog', { name: `Edit ${who.email}` });
  await panel.getByRole('checkbox', { name: role }).check();
  if (subject !== undefined) await panel.getByRole('checkbox', { name: subject }).check();
  await panel.getByRole('button', { name: 'Save' }).click();
  // one password for the whole of what was ticked
  await page.getByLabel('Your password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Go on' }).click();
  await page.getByText(new RegExp(`^Saved\\. ${who.email.replaceAll('.', '\\.')}:`, 'u')).waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Staff', exact: true }).click();
  const row = page.getByRole('row', { name: new RegExp(who.email.replaceAll('.', '\\.'), 'u') });
  await expect.poll(async () => row.innerText(), { timeout: 15_000 }).toContain(role);
  if (subject !== undefined) expect(await row.innerText()).toContain(subject);
}

/** Fills the whole form of a four-option question, top to bottom, the way a teacher would. */
async function writeFourOptions(page: Page): Promise<void> {
  await page.getByRole('form', { name: 'Write a question' }).waitFor();
  await chooseTopic(page);
  await page.getByLabel('Question', { exact: true }).fill(STEM_ONE);
  await sayEquation(page, 'a equals g times sine theta');
  for (const [n, text] of ['g', 'g sin θ', 'g cos θ', 'zero'].entries()) await page.getByLabel(`Option ${n + 1}`, { exact: true }).fill(text);
  await page.getByLabel('Right answer: option 2').check();
  await page.getByLabel('Why might a student choose option 1?', { exact: true }).fill('Forgot that the ramp takes part of the weight.');
  await page.getByLabel('Step 1', { exact: true }).fill('Only the component of the weight along the ramp accelerates the block.');
  await page.getByLabel('My own work').check();
}

async function writeNumber(page: Page): Promise<void> {
  await page.getByRole('form', { name: 'Write a question' }).waitFor();
  await page.getByLabel('The answer is a number').check();
  await chooseTopic(page);
  await page.getByLabel('Question', { exact: true }).fill(STEM_TWO);
  await page.getByLabel('The right answer, as a number').fill('19.6');
  await page.getByLabel('How far off may a student be?').fill('0.1');
  await page.getByLabel('Unit, if there is one').fill('m/s');
  await page.getByLabel('Step 1', { exact: true }).fill('The speed is g times t, which is 9.8 times 2.');
  await page.getByLabel('My own work').check();
}

/** A number question under its own words, so that it is told apart from the others. */
async function writeAnother(page: Page, stem: string): Promise<void> {
  await page.getByRole('button', { name: 'Write', exact: true }).click();
  await writeNumber(page);
  await page.getByLabel('Question', { exact: true }).fill(stem);
}

const sendFromWrite = async (page: Page): Promise<void> => {
  await page.getByText('Saved to your account.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Send for review' }).click();
  await page.getByText(/waiting for a reviewer/u).waitFor();
};

/** There is one first administrator in a database, so the journeys in this file share one. */
let firstAdmin: Promise<Person> | undefined;
const administrator = (): Promise<Person> =>
  (firstAdmin ??= (async () => {
    const admin = await signUp('admin');
    expect(await bootstrapAdmin([admin.email], () => ({ ok: true as const, value: { databaseUrl: DATABASE_URL } }), () => undefined)).toBe(0);
    return admin;
  })());

/** Waits for what a change says, typing the password first where the change asks for it. */
async function confirmed(page: Page, said: Locator): Promise<void> {
  const check = page.getByRole('form', { name: 'Password check' });
  await said.or(check).first().waitFor({ timeout: 15_000 });
  if (await check.isVisible()) {
    await page.getByLabel('Your password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Go on' }).click();
  }
  await said.waitFor({ timeout: 15_000 });
}

/** A picture for the report of what is on the screen, at the width asked for. */
async function picture(page: Page, name: string, width = 1280): Promise<void> {
  if (SHOTS === undefined) return;
  await page.setViewportSize({ width, height: 900 });
  // two frames, so that the page is drawn at its new size before it is taken
  await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
  await page.setViewportSize({ width: 1280, height: 900 });
}

describe('the whole path of a question, in a browser, through both apps as they are built', () => {
  it('goes from three roles given, to a question written, reviewed, mended, approved and published, to a student reading its solution', async () => {
    const [author, reviewer, operator, student, classmate] = (await Promise.all(['author', 'reviewer', 'operator', 'student', 'classmate'].map(signUp))) as [Person, Person, Person, Person, Person];
    const admin = await administrator();
    const asAuthor = authOf(author);

    // ---- the administrator gives three people their roles, on the People page ----
    const boss = await newPerson();
    await signIn(boss.page, admin);
    await boss.page.getByRole('heading', { name: 'People' }).or(boss.page.getByRole('region', { name: 'People' })).first().waitFor();
    await give(boss.page, author, 'Author', 'Physics');
    await give(boss.page, reviewer, 'Reviewer', 'Physics');
    await give(boss.page, operator, 'Publisher');
    await scan(boss.page, 'people');
    await boss.context.close();

    // a person with no role in the Studio is told so in a sentence
    const nobody = await newPerson();
    await signIn(nobody.page, student);
    await nobody.page.getByRole('heading', { level: 1 }).waitFor();
    expect(await nobody.page.locator('a[href]').count()).toBe(0);
    await scan(nobody.page, 'nothing-to-open');
    await nobody.context.close();

    // ---- the author writes a four-option question with an equation in a sentence, closes the tab, and comes back ----
    const teacher = await newPerson();
    let page = teacher.page;
    await signIn(page, author);
    await page.getByRole('form', { name: 'Write a question' }).waitFor();
    expect(new URL(page.url()).pathname).toBe('/write');
    await scan(page, 'write-blank');
    await chooseTopic(page);
    await page.getByLabel('Question', { exact: true }).fill(STEM_ONE);
    await sayEquation(page, 'a equals g times sine theta');
    await page.waitForFunction(() => Object.keys(window.localStorage).some((key) => key.startsWith('qb-write:')));
    await page.close();
    page = await teacher.context.newPage();
    await page.goto(`${origin}/write`);
    await page.getByText('Picked up where you left off').waitFor();
    expect(await page.getByLabel('Question', { exact: true }).inputValue()).toBe(STEM_ONE);
    await page.getByText('Read aloud as: a equals g times sine theta').waitFor();
    await writeFourOptions(page);
    await page.getByText('Saved to your account.', { exact: true }).waitFor();
    // the address now carries the question, so that a reload finds it
    await page.waitForURL(/\?question=[0-9a-f-]{36}/u);
    const firstId = new URL(page.url()).searchParams.get('question') as string;
    await page.reload();
    await page.getByRole('form', { name: 'Write a question' }).waitFor();
    expect(await page.getByLabel('Question', { exact: true }).inputValue()).toBe(STEM_ONE);
    await scan(page, 'write-filled');

    // a broken equation is named beside its box as it is typed, and nothing is lost by it
    await page.getByLabel('Step 1', { exact: true }).press('End');
    await page.getByLabel('Step 1', { exact: true }).pressSequentially(' See $\\frac{1}{$.');
    await page.getByText(/This equation cannot be drawn/u).waitFor();
    await page.getByRole('button', { name: 'Send for review' }).click();
    await page.getByRole('alert', { name: 'Still to do' }).waitFor();
    await scan(page, 'write-broken-equation');
    await page.getByLabel('Step 1', { exact: true }).fill('Only the component of the weight along the ramp accelerates the block.');
    await sendFromWrite(page);

    // ---- and a number question ----
    await page.getByRole('button', { name: 'See my questions' }).click();
    await page.getByText('Waiting for review', { exact: true }).waitFor();
    await scan(page, 'my-questions-waiting');
    await page.getByRole('button', { name: 'Write', exact: true }).click();
    await writeNumber(page);
    await sendFromWrite(page);
    await page.getByRole('button', { name: 'See my questions' }).click();
    await page.getByText('Waiting for review', { exact: true }).nth(1).waitFor();

    // ---- the reviewer, in the Studio: asks for changes on the first, and comes back to the same question after closing the tab ----
    const checking = await newPerson();
    let rpage = checking.page;
    await signIn(rpage, reviewer);
    await rpage.getByRole('button', { name: 'Review the next question' }).waitFor();
    expect(new URL(rpage.url()).pathname).toBe('/review');
    await rpage.getByText('2 questions are waiting for you.').waitFor();
    // Review is the one place a reviewer has to be, so there is no sidebar: the page itself says how many wait
    expect(await rpage.getByRole('navigation', { name: 'Studio sections' }).count()).toBe(0);
    await scan(rpage, 'review-start');
    await rpage.getByRole('button', { name: 'Review the next question' }).click();
    const student0 = rpage.getByRole('region', { name: 'The question as a student sees it' });
    await student0.waitFor();
    expect(await student0.innerText()).toContain('A block slides down a frictionless ramp');
    expect(await student0.locator('math').count()).toBeGreaterThan(0);
    await student0.getByText('✓ The right answer').waitFor();
    await rpage.getByText('Only the component of the weight along the ramp accelerates the block.').waitFor();
    await rpage.getByText('Forgot that the ramp takes part of the weight.').waitFor();
    await rpage.getByText('The author’s own work.').waitFor();
    expect(await rpage.locator('main').innerText()).not.toMatch(NO_CODES);
    await scan(rpage, 'review-question');

    // closed and come back: the same question is held for them
    await rpage.close();
    rpage = await checking.context.newPage();
    await rpage.goto(`${origin}/review`);
    await rpage.getByRole('button', { name: 'Review the next question' }).click();
    await rpage.getByRole('region', { name: 'The question as a student sees it' }).waitFor();
    expect(await rpage.getByRole('region', { name: 'The question as a student sees it' }).innerText()).toContain('A block slides down a frictionless ramp');

    // not accepting, or asking for changes, needs a reason and a comment; nothing is sent without them
    await rpage.getByRole('button', { name: 'Ask for changes' }).click();
    await rpage.getByRole('button', { name: 'Send it back to the author' }).click();
    await rpage.getByRole('alert').getByText('Choose the reason.').waitFor();
    expect(await rpage.getByLabel('Why?').locator('option').allInnerTexts()).not.toContain('It is outside the syllabus.');
    await scan(rpage, 'review-deciding');
    await rpage.getByLabel('Why?').selectOption('AMBIGUOUS_STEM');
    await rpage.getByLabel('Your comment for the author').fill('Say which way the ramp slopes.');
    await rpage.getByRole('button', { name: 'Send it back to the author' }).click();
    await rpage.getByText('Sent back to the author with your reason and comment.').waitFor();

    // the next one opens by itself: the number question, approved
    const second = rpage.getByRole('region', { name: 'The question as a student sees it' });
    await second.filter({ hasText: 'A stone falls from rest' }).waitFor();
    await scan(rpage, 'review-next');
    expect(await rpage.getByRole('heading', { name: 'The right answer' }).locator('xpath=following-sibling::p[1]').innerText()).toContain('19.6');
    await rpage.getByRole('button', { name: 'Approve' }).click();
    await rpage.getByText('Approved. It’s ready to publish.').waitFor();
    await rpage.getByText(/Nothing is waiting for you to review/u).waitFor();

    // ---- the author sees the reason in words, and mends the same question ----
    await page.reload();
    await page.getByText('Changes asked for', { exact: true }).waitFor();
    await page.getByText('Say which way the ramp slopes.').waitFor();
    await page.getByText('The question can be read two ways.').waitFor();
    expect(await page.locator('main, body').first().innerText()).not.toMatch(NO_CODES);
    await scan(page, 'my-questions-changes-asked-for');
    await page.getByRole('button', { name: /Fix it/u }).click();
    await page.getByRole('region', { name: 'What the reviewer said' }).waitFor();
    expect(await page.getByRole('region', { name: 'What the reviewer said' }).innerText()).not.toMatch(NO_CODES);
    await page.getByLabel('Question', { exact: true }).fill(STEM_ONE_FIXED);
    await page.getByText('Saved to your account.', { exact: true }).waitFor();
    await page.waitForTimeout(1_500);
    const after = await http().get(`/v1/authoring/items/${firstId}`).set(asAuthor);
    expect(after.body.versions).toHaveLength(1);
    expect(JSON.stringify(after.body.versions[0].stem)).toContain('slopes at angle');
    await page.getByRole('button', { name: 'Send for review' }).click();
    await page.getByText(/waiting for a reviewer/u).waitFor();

    // ---- the reviewer approves it ----
    await rpage.getByRole('button', { name: 'Look again' }).click();
    await rpage.getByRole('button', { name: 'Review the next question' }).click();
    await rpage.getByRole('region', { name: 'The question as a student sees it' }).waitFor();
    expect(await rpage.getByRole('region', { name: 'The question as a student sees it' }).innerText()).toContain('slopes at angle');
    await rpage.getByRole('button', { name: 'Approve' }).click();
    await rpage.getByText(/Nothing is waiting for you to review/u).waitFor();
    await scan(rpage, 'review-nothing-waiting');

    // ---- the author gets rid of two: a draft is deleted, and one that was not accepted leaves their list ----
    await writeAnother(page, 'A turned down question about a stone that falls for three seconds.');
    await sendFromWrite(page);
    await rpage.getByRole('button', { name: 'Look again' }).click();
    await rpage.getByRole('button', { name: 'Review the next question' }).click();
    await rpage.getByRole('button', { name: 'Do not accept' }).click();
    await rpage.getByLabel('Why?').selectOption({ index: 1 });
    await rpage.getByLabel('Your comment for the author').fill('We have this one already.');
    await rpage.getByRole('button', { name: 'Turn it down' }).click();
    await rpage.getByText(/Nothing is waiting for you to review/u).waitFor();
    await checking.context.close();
    await writeAnother(page, 'A draft about a stone that is to be thrown away.');
    await page.getByText('Saved to your account.', { exact: true }).waitFor();
    await page.waitForTimeout(1_500);
    await page.getByRole('button', { name: 'My questions', exact: true }).click();
    const turnedDown = page.getByRole('row', { name: /^A turned down question/u });
    await turnedDown.getByRole('button', { name: /^Remove from my list/u }).click();
    await page.getByRole('button', { name: 'Remove it' }).click();
    await page.getByText('Removed from your list.').waitFor();
    await turnedDown.waitFor({ state: 'detached' });
    const thrownAway = page.getByRole('row', { name: /^A draft about a stone/u });
    await thrownAway.getByRole('button', { name: /^Delete:/u }).click();
    await page.getByRole('button', { name: 'Delete it' }).click();
    await page.getByText('Deleted.', { exact: true }).waitFor();
    await thrownAway.waitFor({ state: 'detached' });
    await scan(page, 'my-questions-after-deleting');

    // ---- Content operations publishes both, typing the password ----
    const ops = await newPerson();
    await signIn(ops.page, operator);
    await ops.page.getByRole('heading', { name: /Waiting to be published \(2\)/u }).waitFor();
    expect(new URL(ops.page.url()).pathname).toBe('/publish');
    await ops.page.getByRole('button', { name: /^Open: 1\./u }).click();
    await ops.page.getByRole('region', { name: /^As a student sees it: 1\./u }).waitFor();
    await ops.page.getByRole('heading', { name: 'The solution' }).waitFor();
    expect(await ops.page.locator('main').innerText()).not.toMatch(NO_CODES);
    await scan(ops.page, 'publish-open');
    await ops.page.getByRole('button', { name: /^Publish: 1\./u }).click();
    await ops.page.getByRole('form', { name: 'Password check' }).waitFor();
    await scan(ops.page, 'publish-password');
    await ops.page.getByLabel('Your password').fill(PASSWORD);
    await ops.page.getByRole('button', { name: 'Go on' }).click();
    await ops.page.getByText(/^Published: /u).waitFor();
    await ops.page.getByRole('heading', { name: /Waiting to be published \(1\)/u }).waitFor();
    await ops.page.getByRole('button', { name: /^Publish: 1\./u }).click();
    await ops.page.getByText(/^Published: /u).waitFor();
    await ops.page.getByText('Nothing is waiting to be published.').waitFor();
    await scan(ops.page, 'publish-empty');

    // ---- a student is given them in practice, answers, and reads the solutions ----
    const learner = await newPerson();
    await learner.page.goto(learnOrigin);
    await learner.page.getByLabel('Email address').fill(student.email);
    await learner.page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await learner.page.getByRole('button', { name: 'Sign in' }).click();
    await learner.page.getByRole('link', { name: 'Choose your exam' }).click();
    await learner.page.getByRole('form', { name: 'Your exam' }).waitFor();
    await learner.page.getByRole('combobox').selectOption(`${syllabus.examCode}|${syllabus.academicYear}`);
    await learner.page.getByRole('button', { name: 'Continue' }).click();
    await learner.page.getByRole('form', { name: 'Your class' }).waitFor();
    await learner.page.getByRole('radio', { name: 'Class 12' }).check();
    await learner.page.getByRole('button', { name: 'Continue' }).click();
    await learner.page.getByRole('form', { name: 'What you have studied' }).waitFor();
    await learner.page.getByRole('checkbox', { name: 'All of it: Physics' }).check();
    await learner.page.getByRole('button', { name: 'Continue' }).click();
    await learner.page.getByRole('region', { name: 'Start with a check' }).waitFor();

    const asStudent = authOf((await (async () => {
      const login = await http().post('/v1/identity/login').send({ email: student.email, password: PASSWORD });
      return { ...student, auth: `Bearer ${login.body.sessionToken as string}` };
    })()));
    const run = await http().post('/v1/assessment/practice-attempts').set(asStudent).set('Idempotency-Key', randomUUID()).send({ examProfileVersionId: syllabus.profileVersionId, selectionStrategy: 'filtered', scopeFilter: {}, difficultyBand: 'moderate', count: 2 });
    expect(run.status, JSON.stringify(run.body)).toBe(201);
    const attemptId = run.body.attempt.attemptId as string;
    expect((await http().post(`/v1/assessment/attempts/${attemptId}/start`).set(asStudent)).status).toBe(200);
    await learner.page.goto(`${learnOrigin}/?practice=${attemptId}`);
    const solutions: string[] = [];
    for (let ordinal = 1; ordinal <= 2; ordinal += 1) {
      if (ordinal > 1) await learner.page.getByRole('button', { name: new RegExp(`^Question ${ordinal}(,|$)`, 'u') }).click();
      const question = learner.page.getByRole('region', { name: `Question ${ordinal}` });
      await question.waitFor();
      if ((await question.getByRole('radio').count()) > 0) await question.getByRole('radio').nth(1).check();
      else await question.getByRole('textbox').fill('19.6');
      await learner.page.getByRole('button', { name: 'Check answer' }).click();
      const after = learner.page.getByRole('region', { name: 'After checking' });
      await after.waitFor();
      await after.getByText('Loading the explanation…').waitFor({ state: 'detached' });
      solutions.push(await after.innerText());
    }
    expect(solutions.join('\n')).toContain('Only the component of the weight along the ramp accelerates the block.');
    expect(solutions.join('\n')).toContain('The speed is g times t, which is 9.8 times 2.');

    // ---- the publisher stops showing one, and the next practice a student is given does not have it: a classmate's, who has seen neither, so that only the stopping can keep it out ----
    await ops.page.getByRole('button', { name: 'Published', exact: true }).click();
    const stone = ops.page.getByRole('row', { name: /^A stone falls from rest/u });
    await stone.locator('summary').click();
    await stone.getByRole('button', { name: /^Stop showing to students/u }).click();
    await ops.page.getByLabel('Why should students stop seeing it?').fill('The answer needs checking.');
    await ops.page.getByRole('button', { name: 'Stop showing it' }).click();
    const stopped = ops.page.getByText(/^Students are no longer shown it/u);
    await stopped.or(ops.page.getByRole('form', { name: 'Password check' })).first().waitFor();
    if (!(await stopped.isVisible())) {
      await ops.page.getByLabel('Your password').fill(PASSWORD);
      await ops.page.getByRole('button', { name: 'Go on' }).click();
    }
    await stopped.waitFor();
    await scan(ops.page, 'published-stopped');
    await ops.page.getByRole('row', { name: /^A stone falls from rest/u }).locator('summary').click();
    await ops.page.getByRole('button', { name: 'Show to students again', exact: false }).first().waitFor();
    await ops.page.getByRole('button', { name: 'Topics to write', exact: true }).click();
    await ops.page.getByRole('region', { name: 'Topics to write' }).waitFor();
    await scan(ops.page, 'topics-to-write');
    await ops.context.close();
    const login = await http().post('/v1/identity/login').send({ email: classmate.email, password: PASSWORD });
    const asClassmate = authOf({ ...classmate, auth: `Bearer ${login.body.sessionToken as string}` });
    const next = await http().post('/v1/assessment/practice-attempts').set(asClassmate).set('Idempotency-Key', randomUUID()).send({ examProfileVersionId: syllabus.profileVersionId, selectionStrategy: 'filtered', scopeFilter: {}, difficultyBand: 'moderate', count: 2 });
    expect(next.status, JSON.stringify(next.body)).toBe(201);
    const nextId = next.body.attempt.attemptId as string;
    expect((await http().post(`/v1/assessment/attempts/${nextId}/start`).set(asClassmate)).status).toBe(200);
    await learner.context.clearCookies();
    await learner.page.goto(learnOrigin);
    await learner.page.getByLabel('Email address').fill(classmate.email);
    await learner.page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await learner.page.getByRole('button', { name: 'Sign in' }).click();
    await learner.page.getByRole('link', { name: 'Choose your exam' }).waitFor();
    await learner.page.goto(`${learnOrigin}/?practice=${nextId}`);
    const only = learner.page.getByRole('region', { name: 'Question 1' });
    await only.waitFor();
    expect(await only.innerText()).toContain('slopes at angle');
    expect(await learner.page.getByRole('button', { name: /^Question 2(,|$)/u }).count()).toBe(0);
    await learner.context.close();

    // ---- signing out takes what was being written off the computer, and asks first when it is not in the account ----
    await page.getByRole('button', { name: 'Write', exact: true }).click();
    await page.getByRole('form', { name: 'Write a question' }).waitFor();
    await page.getByLabel('Question', { exact: true }).fill('Begun and left');
    await page.waitForFunction(() => Object.keys(window.localStorage).some((key) => key.startsWith('qb-write:')));
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('alertdialog', { name: 'Sign out' }).waitFor();
    await scan(page, 'sign-out-asks');
    await page.getByRole('button', { name: 'Sign out and throw it away' }).click();
    await page.getByRole('heading', { name: 'Sign in to the Studio' }).waitFor();
    expect(await page.evaluate(() => Object.keys(window.localStorage).filter((key) => key.startsWith('qb-write:')))).toEqual([]);
    await scan(page, 'sign-in');
    await teacher.context.close();
  }, 420_000);

  it('invites a teacher who writes a question without ever seeing the student questions, blocks and unblocks them, deletes them and keeps what they wrote, and leaves the last administrator be', async () => {
    const admin = await administrator();
    const [checker, publisher] = (await Promise.all(['checker', 'publisher'].map(signUp))) as [Person, Person];
    const teacher = `teacher-${randomUUID().slice(0, 8)}@example.com`;
    const stem = 'A stone thrown by a teacher who has since left: how fast is it going after 2 seconds, taking g as 9.8?';

    // ---- an administrator adds a teacher by their address ----
    const boss = await newPerson();
    await signIn(boss.page, admin);
    const people = boss.page.getByRole('region', { name: 'People', exact: true });
    await people.getByRole('button', { name: 'Add a person' }).click();
    const form = boss.page.getByRole('form', { name: 'Add a person' });
    await form.getByLabel('Their email address').fill(teacher);
    await form.getByRole('checkbox', { name: 'Author' }).check();
    await form.getByRole('checkbox', { name: 'Physics' }).check();
    await form.getByRole('button', { name: 'Send the invitation' }).click();
    await confirmed(boss.page, form.getByText(`${teacher} is added and has been sent a link`, { exact: false }));
    await people.getByRole('button', { name: 'Add a person' }).click();
    const invitations = mail.sent.filter((message) => message.to === teacher);
    expect(invitations).toHaveLength(1);
    const link = /https?:\/\/\S+#invite=\S+/u.exec(invitations[0]!.body)![0];
    const letter = await newPerson();
    await letter.page.setContent(`<body style="font: 16px/1.5 system-ui; padding: 24px; max-width: 640px"><p><strong>To:</strong> ${teacher}<br><strong>Subject:</strong> ${invitations[0]!.subject}</p><pre style="white-space: pre-wrap; font: inherit">${invitations[0]!.body}</pre></body>`);
    await picture(letter.page, 'invitation-email', 720);
    await letter.context.close();

    // ---- the teacher chooses a password, lands in Studio, and is shown nothing of the student app ----
    const theirs = await newPerson();
    await theirs.page.goto(link);
    await theirs.page.getByRole('heading', { name: 'Welcome to the Studio' }).waitFor();
    await scan(theirs.page, 'welcome');
    await theirs.page.getByLabel('Password, at least 12 characters').fill(PASSWORD);
    await theirs.page.locator('form button[type="submit"]').click();
    await theirs.page.getByRole('form', { name: 'Write a question' }).waitFor();
    expect(new URL(theirs.page.url()).pathname).toBe('/write');
    const asStudent = await newPerson();
    await asStudent.page.goto(learnOrigin);
    await asStudent.page.getByLabel('Email address').fill(teacher);
    await asStudent.page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await asStudent.page.getByRole('button', { name: 'Sign in' }).click();
    await asStudent.page.getByRole('heading', { name: 'This account is for Studio' }).waitFor();
    expect(await asStudent.page.getByRole('link', { name: 'Choose your exam' }).count()).toBe(0);
    await asStudent.context.close();
    await writeNumber(theirs.page);
    await theirs.page.getByLabel('Question', { exact: true }).fill(stem);
    await sendFromWrite(theirs.page);

    // it is checked, so that it is listed where its writer is named
    const asBoss = authOf(admin);
    expect((await http().post('/v1/identity/step-up').set(asBoss).send({ password: PASSWORD })).status).toBe(200);
    for (const [who, role] of [[checker, 'reviewer'], [publisher, 'content_ops']] as const) {
      expect((await http().post('/v1/identity/roles/assign').set(asBoss).send({ email: who.email, role })).status).toBe(200);
    }
    expect((await http().post('/v1/identity/subjects/assign').set(asBoss).send({ email: checker.email, subject: 'physics' })).status).toBe(200);
    const checking = await newPerson();
    await signIn(checking.page, checker);
    await checking.page.getByRole('button', { name: 'Review the next question' }).click();
    await checking.page.getByRole('region', { name: 'The question as a student sees it' }).filter({ hasText: 'since left' }).waitFor();
    await checking.page.getByRole('button', { name: 'Approve' }).click();
    await checking.page.getByText(/Nothing is waiting for you to review/u).waitFor();
    await checking.context.close();
    const ops = await newPerson();
    await signIn(ops.page, publisher);
    const listed = ops.page.getByRole('row', { name: /since left/u });
    await listed.waitFor();
    expect(await listed.innerText()).toContain(`Written by ${teacher}`);

    // ---- blocked: their open session ends, and they cannot sign in ----
    await boss.page.reload();
    const row = boss.page.getByRole('row', { name: new RegExp(teacher, 'u') });
    await row.waitFor();
    // the filter that is on can still be read: its words are not the colour it is filled with
    const [ink, fill] = await boss.page.getByRole('button', { name: 'Staff', exact: true }).evaluate((button) => [getComputedStyle(button).color, getComputedStyle(button).backgroundColor]);
    expect(ink).not.toBe(fill);
    await picture(boss.page, 'people-1440', 1440);
    await picture(boss.page, 'people-1024', 1024);
    await boss.page.getByRole('button', { name: `Edit ${teacher}` }).click();
    const panel = boss.page.getByRole('dialog', { name: `Edit ${teacher}` });
    await panel.getByRole('checkbox', { name: 'Reviewer' }).check();
    await picture(boss.page, 'edit-panel');
    await scan(boss.page, 'edit-panel');
    await panel.getByRole('button', { name: 'Cancel' }).click();
    const more = async (name: string): Promise<void> => {
      await boss.page.getByLabel(`More for ${teacher}`).click();
      await boss.page.getByRole('button', { name }).click();
    };
    await more(`Block ${teacher}`);
    await confirmed(boss.page, boss.page.getByText(`${teacher} is blocked and has been signed out.`));
    expect(await row.innerText()).toContain('Blocked');
    await theirs.page.reload();
    await theirs.page.getByRole('heading', { name: 'Sign in to the Studio' }).waitFor();
    await theirs.page.getByLabel('Email', { exact: true }).fill(teacher);
    await theirs.page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await theirs.page.getByRole('button', { name: 'Sign in' }).click();
    await theirs.page.getByRole('alert').getByText('Your account is blocked. Ask an administrator.').waitFor();

    // ---- unblocked, they are in again; deleted, they are gone and what they wrote stays ----
    await more(`Unblock ${teacher}`);
    await confirmed(boss.page, boss.page.getByText(`${teacher} can sign in again.`));
    await theirs.page.getByRole('button', { name: 'Sign in' }).click();
    await theirs.page.getByRole('navigation').or(theirs.page.getByRole('button', { name: 'Sign out' })).first().waitFor();
    await theirs.context.close();
    await more(`Delete ${teacher}`);
    const confirm = boss.page.getByRole('dialog', { name: `Delete ${teacher}` });
    await confirm.getByLabel(`Type ${teacher} to confirm`).fill(teacher);
    await picture(boss.page, 'delete-confirmation');
    await scan(boss.page, 'delete-confirmation');
    await confirm.getByRole('button', { name: 'Delete the account' }).click();
    await confirmed(boss.page, boss.page.getByText(`${teacher} has been deleted.`));
    await row.waitFor({ state: 'detached' });
    expect((await http().post('/v1/identity/login').send({ email: teacher, password: PASSWORD })).status).toBe(401);
    await ops.page.reload();
    await listed.waitFor();
    expect(await listed.innerText()).toContain('Written by a former staff member');
    await ops.context.close();

    // ---- the last administrator: only Edit on their own row, which adds and never takes away, and the server refuses the rest ----
    const own = boss.page.getByRole('row', { name: new RegExp(admin.email, 'u') });
    expect(await own.getByRole('button').allInnerTexts()).toEqual(['Edit']);
    expect(await own.locator('summary').count()).toBe(0);
    for (const [path, body] of [['block', { userId: admin.userId }], ['delete', { userId: admin.userId, email: admin.email }]] as const) {
      const refused = await http().post(`/v1/identity/people/${path}`).set(asBoss).send(body);
      expect([refused.status, refused.body.reason], path).toEqual([422, 'OWN_ACCOUNT']);
    }
    await boss.context.close();
  }, 300_000);
});
