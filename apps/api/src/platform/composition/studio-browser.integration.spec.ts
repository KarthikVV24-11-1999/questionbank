import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, mkdirSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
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
 * A teacher's whole round trip in the Studio, in a real Chrome, against the Studio as it is built, the real API and a real Postgres, with nothing between them but a proxy that
 * makes the two share an origin (as a deployment does): an administrator signs in and gives a person Author and physics; that person signs in, writes a question with an equation and
 * a solution, closes the tab and comes back to it, and sends it; My questions shows it waiting; a reviewer asks for changes through the API; the author sees the comment, fixes the
 * same question and sends it again.
 *
 * What a screen reader would be told, and what the colours do in light and dark, are checked here and not in jsdom, because jsdom cannot see either.
 */
const PASSWORD = 'correct horse battery staple';
const CONFIG = { ...COMPOSED_CONFIG, formPackageSigningKey: TEST_SIGNING_SEED };
const STUDIO = resolve(import.meta.dirname, '../../../../studio');
const SHOTS = process.env['STUDIO_SHOTS'];

const CHROMES = [process.env['CHROME_PATH'], '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'].filter((path): path is string => path !== undefined && path.length > 0);

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.map': 'application/json' };

let database: TestDatabase;
let app: INestApplication;
let site: Server;
let origin = '';
let dist = '';
let browser: Browser;
let apiPort = 0;
const mail = new MemoryMail();

/** The built Studio, and the API behind the same origin, as a deployment's front door serves them. */
function serveStudio(): Promise<Server> {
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

beforeAll(async () => {
  database = await connectTestDatabase();
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
  await seedPublishedSyllabus(database, { examCode: 'JEE_MAIN', academicYear: '2026' });

  // What a browser loads is the shipped bundle, not a dev server's rendering of the source: NODE_ENV is set because a test runner sets it to `test`, and a build under that name bundles the development copy of React.
  dist = mkdtempSync(join(tmpdir(), 'studio-dist-'));
  execFileSync(join(STUDIO, 'node_modules/.bin/vite'), ['build', '--outDir', dist, '--emptyOutDir'], { cwd: STUDIO, stdio: 'pipe', env: { ...process.env, NODE_ENV: 'production' } });

  site = await serveStudio();
  origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  app = await createApplication({ ...CONFIG, studioUrl: origin }, { pool: database.pool, telemetry: createRecordingTelemetry(), clock: { now: () => new Date() }, identifiers: uuidFactory, mail, limiter: unlimited });
  await serveOnLoopback(app);
  apiPort = (app.getHttpServer().address() as AddressInfo).port;

  const executablePath = CHROMES.find((path) => existsSync(path));
  if (executablePath === undefined) throw new Error(`no Chrome found; looked in ${CHROMES.join(', ')} (set CHROME_PATH). This test needs a real browser and does not skip without one.`);
  browser = await chromium.launch({ executablePath, headless: true, args: process.env['CI'] === undefined ? [] : ['--no-sandbox', '--disable-dev-shm-usage'] });
  if (SHOTS !== undefined) mkdirSync(SHOTS, { recursive: true });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await new Promise((done) => site?.close(done));
  await app?.close();
  rmSync(dist, { recursive: true, force: true });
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

const NO_CODES = /[A-Z]{3,}_[A-Z]{3,}|\b[0-9a-f]{8}-[0-9a-f]{4}-/u;

describe('a teacher writes a question in the Studio, and it comes back for changes and goes again', () => {
  it('is done by people who were given only what an administrator gave them, in a browser', async () => {
    const [admin, author, reviewer, nobody] = (await Promise.all(['admin', 'author', 'reviewer', 'learner'].map(signUp))) as [Person, Person, Person, Person];
    const lines: string[] = [];
    expect(await bootstrapAdmin([admin.email], () => ({ ok: true as const, value: { databaseUrl: DATABASE_URL } }), (line) => void lines.push(line))).toBe(0);
    // the reviewer is given what they hold through the administrator's routes: the Studio has no screen for them until reviewing is built
    expect((await http().post('/v1/identity/step-up').set(authOf(admin)).send({ password: PASSWORD })).status).toBe(200);
    expect((await http().post('/v1/identity/roles/assign').set(authOf(admin)).send({ email: reviewer.email, role: 'reviewer' })).status).toBe(200);
    expect((await http().post('/v1/identity/subjects/assign').set(authOf(admin)).send({ email: reviewer.email, subject: 'physics' })).status).toBe(200);

    // ---- the administrator gives a person Author and physics, behind the password step ----
    const boss = await newPerson();
    await signIn(boss.page, admin);
    await boss.page.getByRole('heading', { name: 'People' }).or(boss.page.getByRole('region', { name: 'People' })).first().waitFor();
    await boss.page.getByLabel('Email of the person').fill(author.email);
    await boss.page.getByRole('combobox', { name: 'Role' }).selectOption({ label: 'Author' });
    await boss.page.getByRole('checkbox', { name: 'Physics' }).check();
    await boss.page.getByRole('button', { name: 'Give the role' }).click();
    await boss.page.getByLabel('Your password').fill(PASSWORD);
    await boss.page.getByRole('button', { name: 'Go on' }).click();
    await expect.poll(async () => boss.page.getByRole('list', { name: `Roles of ${author.email}` }).innerText(), { timeout: 15_000 }).toContain('Author');
    expect(await boss.page.getByRole('list', { name: `Subjects of ${author.email}` }).innerText()).toContain('Physics');
    await scan(boss.page, 'people');
    await boss.context.close();

    // ---- a person with no role in the Studio, and a reviewer, are told so in a sentence ----
    for (const [who, name] of [[reviewer, 'reviewer'], [nobody, 'learner']] as const) {
      const other = await newPerson();
      await signIn(other.page, who);
      await other.page.getByRole('heading', { level: 1 }).waitFor();
      expect(await other.page.locator('a[href]').count(), `${name} is offered no link`).toBe(0);
      await scan(other.page, `nothing-to-open-${name}`);
      await other.context.close();
    }

    // ---- the author signs in and lands on Write ----
    const teacher = await newPerson();
    let page = teacher.page;
    await signIn(page, author);
    await page.getByRole('form', { name: 'Write a question' }).waitFor();
    expect(new URL(page.url()).pathname).toBe('/write');
    await scan(page, 'write-blank');

    await page.getByRole('combobox', { name: 'Topic' }).selectOption({ label: 'Physics › Mechanics › Kinematics' });
    await page.getByLabel('Question', { exact: true }).fill('A block slides down a frictionless ramp, so that $a = g \\sin\\theta$.');
    await page.getByLabel(/In words, for someone who cannot see/u).fill('a equals g times sine theta');

    // closed before it could be kept in the account: what was typed is still there
    await page.waitForFunction(() => Object.keys(window.localStorage).some((key) => key.startsWith('qb-write:')));
    await page.close();
    page = await teacher.context.newPage();
    await page.goto(`${origin}/write`);
    await page.getByText('Picked up where you left off').waitFor();
    expect(await page.getByLabel('Question', { exact: true }).inputValue()).toBe('A block slides down a frictionless ramp, so that $a = g \\sin\\theta$.');
    expect(await page.getByLabel(/In words, for someone who cannot see/u).inputValue()).toBe('a equals g times sine theta');

    // the rest, in a teacher's order
    for (const [n, text] of ['g', 'g sin θ', 'g cos θ', 'zero'].entries()) await page.getByLabel(`Option ${n + 1}`, { exact: true }).fill(text);
    await page.getByLabel('Option 2 is the right one').check();
    await page.getByLabel('Why might a student choose option 1?', { exact: true }).fill('Forgot that the ramp takes part of the weight.');
    await page.getByLabel('Step 1', { exact: true }).fill('Only the component of the weight along the ramp accelerates the block.');
    // Send is refused while the source is missing, and says so beside its field, in words
    await page.getByRole('button', { name: 'Send for review' }).click();
    await page.getByText('Say where the question came from.').first().waitFor();
    await page.getByLabel('My own work').check();
    await page.getByText('Saved to your account.', { exact: true }).waitFor();
    await scan(page, 'write-filled');

    // closed again, once it is in the account: it is found in My questions, as a draft, and opened from there
    await page.close();
    page = await teacher.context.newPage();
    await page.goto(`${origin}/my-questions`);
    await page.getByText('Draft', { exact: true }).waitFor();
    await page.getByRole('button', { name: /Keep writing/u }).click();
    await page.getByRole('form', { name: 'Write a question' }).waitFor();
    expect(await page.getByLabel('Question', { exact: true }).inputValue()).toContain('$a = g \\sin\\theta$');
    expect(await page.getByLabel('Step 1', { exact: true }).inputValue()).toContain('component of the weight');
    const itemId = new URL(page.url()).searchParams.get('question') as string;
    expect(itemId).toMatch(/^[0-9a-f-]{36}$/u);
    await page.getByRole('button', { name: 'Send for review' }).click();
    await page.getByText(/waiting for a reviewer/u).waitFor();

    await page.getByRole('button', { name: 'See my questions' }).click();
    await page.getByText('Waiting for review', { exact: true }).waitFor();
    await scan(page, 'my-questions-waiting');

    // ---- a reviewer asks for changes, through the API ----
    const reviewing = await http().post('/v1/identity/login').send({ email: reviewer.email, password: PASSWORD });
    const asReviewer = { Authorization: `Bearer ${reviewing.body.sessionToken as string}` };
    const asAuthor = { Authorization: `Bearer ${(await http().post('/v1/identity/login').send({ email: author.email, password: PASSWORD })).body.sessionToken as string}` };
    const mine = await http().get(`/v1/authoring/questions?authorId=${author.userId}`).set(asAuthor);
    const itemVersionId = mine.body.questions[0].question.versions[0].versionId as string;
    expect((await http().post('/v1/authoring/review/assignments').set(asReviewer).send({ subject: 'physics' })).status).toBe(201);
    const asked = await http().post(`/v1/authoring/questions/${itemId}/review-decisions`).set(asReviewer).send({ itemVersionId, outcome: 'request_changes', reasonCode: 'AMBIGUOUS_STEM', justification: 'Say which way the ramp slopes.', candidatesShownIds: [] });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);

    // ---- the author sees the comment, in words, and fixes the same question ----
    await page.reload();
    await page.getByText('Changes asked for', { exact: true }).waitFor();
    await page.getByText('Say which way the ramp slopes.').waitFor();
    const list = (await page.locator('main, body').first().innerText());
    expect(list).not.toMatch(NO_CODES);
    await scan(page, 'my-questions-changes-asked-for');
    await page.getByRole('button', { name: /Fix it/u }).click();
    await page.getByRole('region', { name: 'What the reviewer said' }).waitFor();
    expect(await page.getByRole('region', { name: 'What the reviewer said' }).innerText()).not.toMatch(NO_CODES);
    await scan(page, 'write-fixing');
    await page.getByLabel('Question', { exact: true }).fill('A block slides down a frictionless ramp that slopes at angle θ, so that $a = g \\sin\\theta$.');
    await page.getByText('Saved to your account.', { exact: true }).waitFor();
    await page.waitForTimeout(1_500);

    // mended in place: the same question, and no second version of it
    const after = await http().get(`/v1/authoring/items/${itemId}`).set(asAuthor);
    expect(after.body.versions).toHaveLength(1);
    expect(JSON.stringify(after.body.versions[0].stem)).toContain('slopes at angle');

    await page.getByRole('button', { name: 'Send for review' }).click();
    await page.getByText(/waiting for a reviewer/u).waitFor();
    await page.getByRole('button', { name: 'See my questions' }).click();
    await page.getByText('Waiting for review', { exact: true }).waitFor();
    expect(await page.locator('ul.qb-questions > li').count()).toBe(1);
    const state = await http().get(`/v1/authoring/questions?authorId=${author.userId}`).set(asAuthor);
    expect(state.body.questions.map((entry: { question: { itemId: string; lifecycleState: string } }) => [entry.question.itemId, entry.question.lifecycleState])).toEqual([[itemId, 'in_review']]);

    // signing out takes what was being written off the computer: here, a second question begun and left
    await page.getByRole('link', { name: 'Write' }).or(page.getByRole('button', { name: 'Write', exact: true })).first().click();
    await page.getByLabel('Question', { exact: true }).fill('Begun and left');
    await page.waitForFunction(() => Object.keys(window.localStorage).some((key) => key.startsWith('qb-write:')));
    // words that are not in the account are not thrown away without asking
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('alertdialog', { name: 'Sign out' }).waitFor();
    await scan(page, 'sign-out-asks');
    await page.getByRole('button', { name: 'Sign out and throw it away' }).click();
    await page.getByRole('heading', { name: 'Sign in to the Studio' }).waitFor();
    expect(await page.evaluate(() => Object.keys(window.localStorage).filter((key) => key.startsWith('qb-write:')))).toEqual([]);
    await scan(page, 'sign-in');
    await teacher.context.close();
  }, 240_000);
});
