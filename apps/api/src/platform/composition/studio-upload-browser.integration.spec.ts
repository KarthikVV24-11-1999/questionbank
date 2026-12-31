import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, mkdirSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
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
import { BACKGROUND, type Background } from './background.js';

/**
 * An author uploads a spreadsheet, in a real Chrome, against both apps as they are built, the real API and a real Postgres, so that a teacher's spreadsheet is judged the way a teacher will meet it (DEC-M8-47): eight rows, two of them bad; the two are named,
 * in the words of the column they are in; the six good ones are added as drafts and sent for review together; the two bad ones are downloaded as a spreadsheet with the reason beside each,
 * mended, uploaded and sent; the same file uploaded again adds nothing; one is reviewed, approved and published from a tick-box behind the password; and a student is given it in practice and
 * sees the equations drawn. Two hundred rows are then checked and added, and the time each takes is written down.
 *
 * Two exams are seeded, and both have a topic called Kinematics, as the real JEE and NEET syllabi share names: the author says which exam the file is for, once, and is never asked which
 * Kinematics is meant. The template, downloaded and uploaded as it is, passes.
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

beforeAll(async () => {
  database = await connectTestDatabase();
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
  syllabus = await seedPublishedSyllabus(database, { examCode: 'JEE_MAIN', academicYear: '2026' });
  // a second exam whose syllabus has a topic of the same name ("Kinematics"), as the real two do: a teacher has to say which exam a file is for, and "Kinematics" has to be found in it
  await seedPublishedSyllabus(database, { examCode: 'NEET_UG', examFamily: 'NEET', academicYear: '2026', withProfile: false });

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


const NO_CODES = /[A-Z]{3,}_[A-Z]{3,}|\b[0-9a-f]{8}-[0-9a-f]{4}-|\bR-\d+|\bD\d{2,}\b/u;
const studioRequire = createRequire(join(STUDIO, 'package.json'));
type Cells = readonly string[];
const HEADINGS = ['Topic', 'Difficulty', 'Question', 'Option 1', 'Option 2', 'Option 3', 'Option 4', 'Right answer', 'How far off', 'Unit', 'Why option 1 tempts', 'Why option 2 tempts', 'Why option 3 tempts', 'Why option 4 tempts', 'Solution'];

/** A row of the sheet, in the order of the columns; what is not given is left empty. */
const rowOf = (given: Record<string, string>): Cells => HEADINGS.map((heading) => given[heading] ?? '');
const mcq = (n: number, extra: Record<string, string> = {}): Cells =>
  rowOf({ Topic: 'Kinematics', Difficulty: 'medium', Question: `Question ${n}: a body moves with $a = ${n}\\ \\mathrm{m/s^2}$ for $t = 2\\ \\mathrm{s}$ from rest. What is $v = a t$, in metres per second?`, 'Option 1': `${n}`, 'Option 2': `${2 * n}`, 'Option 3': `${3 * n}`, 'Option 4': `${4 * n}`, 'Right answer': 'B', 'Why option 1 tempts': 'Forgets the time.', Solution: `Use $v = a t$.\n\nSo $v = ${n} \\times 2 = ${2 * n}$.`, ...extra });
const numeric = (n: number): Cells => rowOf({ Topic: 'Kinematics', Difficulty: 'medium', Question: `Question ${n}: a stone falls from rest for $t = 2\\ \\mathrm{s}$ with $g = 10\\ \\mathrm{m/s^2}$. How far has it fallen, in metres?`, 'Right answer': '20', 'How far off': '0.5', Unit: 'm', Solution: 'Use $h = \\frac{1}{2} g t^2$.\n\nSo $h = 20$.' });

async function xlsxOf(rows: readonly Cells[], headings: readonly string[] = HEADINGS): Promise<Buffer> {
  const { default: write } = (await import(studioRequire.resolve('write-excel-file/universal-single-thread'))) as { default: (sheets: unknown) => { toBlob: () => Promise<Blob> } };
  const cell = (value: string) => ({ value, type: String });
  const blob = await write([{ sheet: 'Questions', data: [headings.map(cell), ...rows.map((row) => row.map(cell))] }]).toBlob();
  return Buffer.from(await blob.arrayBuffer());
}

async function rowsOfXlsx(bytes: Buffer): Promise<string[][]> {
  const { default: read } = (await import(studioRequire.resolve('read-excel-file/universal-single-thread'))) as { default: (input: Uint8Array) => Promise<{ sheet: string; data: unknown[][] }[]> };
  const sheets = await read(new Uint8Array(bytes));
  return (sheets[0]?.data ?? []).map((row) => row.map((value) => (value === null || value === undefined ? '' : String(value))));
}

describe('an author uploads a spreadsheet, in a browser, through both apps as they are built', () => {
  it('names the two bad rows, adds the six good ones, mends the two, adds nothing twice, and a student sees the equations drawn', async () => {
    const [admin, author, reviewer, operator, student] = (await Promise.all(['admin', 'author', 'reviewer', 'operator', 'student'].map(signUp))) as [Person, Person, Person, Person, Person];
    expect(await bootstrapAdmin([admin.email], () => ({ ok: true as const, value: { databaseUrl: DATABASE_URL } }), () => undefined)).toBe(0);
    const times: Record<string, number> = {};

    const boss = await newPerson();
    await signIn(boss.page, admin);
    await boss.page.getByRole('region', { name: 'People' }).or(boss.page.getByRole('heading', { name: 'People' })).first().waitFor();
    await give(boss.page, author, 'Author', 'Physics');
    await give(boss.page, reviewer, 'Reviewer', 'Physics');
    await give(boss.page, operator, 'Publisher');
    await boss.context.close();

    // ---- the author opens Upload: whose they are is asked first, and nothing is chosen for them ----
    const teacher = await newPerson();
    const page = teacher.page;
    await signIn(page, author);
    await page.getByRole('form', { name: 'Write a question' }).waitFor();
    await page.getByRole('button', { name: 'Upload', exact: true }).click();
    await page.getByRole('region', { name: 'Upload questions' }).waitFor();
    expect(await page.getByLabel('My own work').isChecked()).toBe(false);
    expect(await page.getByLabel('Licensed from someone else').isChecked()).toBe(false);
    // the exam is the author's to say: nothing is chosen for them, and the template waits for it
    expect(await page.getByLabel('JEE', { exact: true }).isChecked()).toBe(false);
    expect(await page.getByLabel('NEET', { exact: true }).isChecked()).toBe(false);
    expect(await page.getByRole('button', { name: 'Download the template' }).isDisabled()).toBe(true);
    await scan(page, 'upload-blank');
    await page.getByLabel('JEE', { exact: true }).check();

    // the template: three worked examples and a sheet of topics; uploaded as it is, it passes
    const [templateDownload] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download the template' }).click()]);
    const template = await rowsOfXlsx(readFileSync((await templateDownload.path()) as string) as Buffer);
    expect(template[0]).toEqual([...HEADINGS, 'Note']);
    // one example, for the one subject this author has, marked as an example
    expect(template).toHaveLength(2);
    expect(template[1]?.[HEADINGS.length]).toBe('Example: delete this row');
    await page.getByLabel('My own work').check();
    await page.getByLabel(/Drop your spreadsheet here/u).setInputFiles({ name: 'question-template.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: readFileSync((await templateDownload.path()) as string) });
    // uploaded as it is, the example is left out: there is nothing of the teacher's own to add
    await page.getByText('This file has only the template’s example rows.').waitFor();
    expect(await page.getByRole('button', { name: /^Add the/u }).count()).toBe(0);

    // ---- eight rows, two bad: the file is read, and every row said, before anything is kept ----
    const first = await xlsxOf([mcq(1), mcq(2), mcq(3, { 'Option 3': '' }), mcq(4), numeric(5), mcq(6, { Topic: 'Zebras' }), mcq(7), mcq(8)]);
    await page.getByLabel(/Drop your spreadsheet here/u).setInputFiles({ name: 'week-one.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: first });
    await page.getByText('6 can be added, 2 need mending.', { exact: true }).waitFor();
    expect(await page.locator('tbody tr').evaluateAll((rows) => rows.map((row) => `${row.getAttribute('aria-label')}: ${row.querySelector('td:last-child strong')?.textContent?.toLowerCase()}`))).toEqual(['Row 2: ready to add', 'Row 3: ready to add', 'Row 4: needs mending', 'Row 5: ready to add', 'Row 6: ready to add', 'Row 7: needs mending', 'Row 8: ready to add', 'Row 9: ready to add']);
    const bad3 = page.getByRole('row', { name: 'Row 4' });
    await bad3.getByText('Option 3 is empty.').waitFor();
    await page.getByRole('row', { name: 'Row 7' }).getByText(/“Zebras” is not a topic/u).waitFor();
    // the good ones are shown as a student will see them, equations drawn
    expect(await page.getByRole('region', { name: 'Row 2 as a student will see it' }).locator('math').count()).toBeGreaterThan(0);
    expect(await page.locator('main').innerText()).not.toMatch(NO_CODES);
    await scan(page, 'upload-checked');
    // the same word is a topic of the other exam too, and is found there when that is the exam chosen; the file is for JEE, so it goes back
    await page.getByLabel('NEET', { exact: true }).check();
    await page.getByText('6 can be added, 2 need mending.', { exact: true }).waitFor();
    await page.getByLabel('JEE', { exact: true }).check();
    await page.getByText('6 can be added, 2 need mending.', { exact: true }).waitFor();

    // ---- the six are added, each a draft of this author's, and sent together ----
    await page.getByRole('button', { name: 'Add the 6 good ones' }).first().click();
    await page.getByText('Added 6.', { exact: true }).waitFor();
    await scan(page, 'upload-kept');
    await page.getByRole('button', { name: 'See them in My questions' }).click();
    await page.getByRole('button', { name: 'Send all for review (6)' }).waitFor();
    // the upload is named by its file, as the server kept it
    expect(await page.getByLabel('Which questions').locator('option:checked').innerText()).toMatch(/^week-one\.xlsx, .*\(6 questions\)$/u);
    await scan(page, 'my-questions-upload');
    await page.getByRole('button', { name: 'Send all for review (6)' }).click();
    await page.getByText(/^6 sent for review\./u).waitFor();

    // ---- the same file twice adds nothing twice ----
    await page.getByRole('button', { name: 'Upload', exact: true }).click();
    await page.getByLabel('JEE', { exact: true }).check();
    await page.getByLabel('My own work').check();
    await page.getByLabel(/Drop your spreadsheet here/u).setInputFiles({ name: 'week-one.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: first });
    await page.getByText('0 can be added, 2 need mending.', { exact: true }).waitFor({ timeout: 30_000 });
    await expect.poll(async () => page.getByText('This file has already been added: this one is among them.').count(), { timeout: 30_000 }).toBe(6);
    expect(await page.getByRole('button', { name: /^Add the/u }).count()).toBe(0);

    // ---- the two bad rows, taken away with the reason beside each, mended, uploaded and sent ----
    const [mendDownload] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download the rows to mend' }).click()]);
    const mending = await rowsOfXlsx(readFileSync((await mendDownload.path()) as string) as Buffer);
    expect(mending).toHaveLength(3);
    expect(mending[0]!.at(-1)).toBe('What to fix');
    expect(mending[1]!.at(-1)).toMatch(/Option 3 is empty/u);
    expect(mending[2]!.at(-1)).toMatch(/is not a topic/u);
    const mended = [mcq(3), mcq(6)];
    const second = await xlsxOf(mended);
    await page.getByLabel(/Drop your spreadsheet here/u).setInputFiles({ name: 'mended.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: second });
    await page.getByText('2 can be added.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Add the 2 good ones' }).first().click();
    await page.getByText('Added 2.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'See them in My questions' }).click();
    await page.getByRole('button', { name: 'Send all for review (2)' }).click();
    await page.getByText(/^2 sent for review\./u).waitFor();

    // ---- the reviewer approves two; Content operations publishes them from their ticks, behind the password ----
    const checking = await newPerson();
    await signIn(checking.page, reviewer);
    await checking.page.getByRole('button', { name: 'Review the next question' }).click();
    await checking.page.getByRole('region', { name: 'The question as a student sees it' }).waitFor();
    for (let approved = 0; approved < 2; approved += 1) {
      await checking.page.getByRole('region', { name: 'The question as a student sees it' }).waitFor();
      await Promise.all([checking.page.waitForResponse((answer) => answer.url().includes('/review-decisions')), checking.page.getByRole('button', { name: 'Approve' }).click()]);
    }
    await checking.context.close();

    const ops = await newPerson();
    await signIn(ops.page, operator);
    await ops.page.getByRole('heading', { name: /Waiting to be published \(2\)/u }).waitFor();
    // who approved it is said, and how long ago
    await ops.page.getByRole('cell', { name: reviewer.email }).first().waitFor();
    await ops.page.getByRole('button', { name: 'Tick all' }).click();
    await scan(ops.page, 'publish-ticked');
    await ops.page.getByRole('button', { name: 'Publish the 2 ticked' }).click();
    await ops.page.getByRole('form', { name: 'Password check' }).waitFor();
    await ops.page.getByLabel('Your password').fill(PASSWORD);
    await ops.page.getByRole('button', { name: 'Go on' }).click();
    await ops.page.getByText('Published 2.', { exact: true }).waitFor();
    await ops.context.close();

    // ---- a student is given it in practice, and the equations are drawn ----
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
    const login = await http().post('/v1/identity/login').send({ email: student.email, password: PASSWORD });
    const asStudent = { Authorization: `Bearer ${login.body.sessionToken as string}` };
    const run = await http().post('/v1/assessment/practice-attempts').set(asStudent).set('Idempotency-Key', randomUUID()).send({ examProfileVersionId: syllabus.profileVersionId, selectionStrategy: 'filtered', scopeFilter: {}, difficultyBand: 'moderate', count: 1 });
    expect(run.status, JSON.stringify(run.body)).toBe(201);
    const attemptId = run.body.attempt.attemptId as string;
    expect((await http().post(`/v1/assessment/attempts/${attemptId}/start`).set(asStudent)).status).toBe(200);
    await learner.page.goto(`${learnOrigin}/?practice=${attemptId}`);
    const question = learner.page.getByRole('region', { name: 'Question 1' });
    await question.waitFor();
    expect(await question.locator('math').count()).toBeGreaterThan(0);
    // answered wrongly on purpose: every option question in the sheet has its second option right, and every number one is 20
    if ((await question.getByRole('radio').count()) > 0) await question.getByRole('radio').nth(0).check();
    else await question.getByRole('textbox').fill('999');
    await learner.page.getByRole('button', { name: 'Check answer' }).click();
    const after = learner.page.getByRole('region', { name: 'After checking' });
    await after.waitFor();
    await after.getByText('Loading the explanation…').waitFor({ state: 'detached' });
    expect(await after.locator('math').count()).toBeGreaterThan(0);

    // ---- and home then recommends the topic of the answer got wrong, saying so ----
    await learner.page.getByRole('button', { name: 'Finish', exact: true }).click();
    // the run is scored as it is handed in, and learning hears of it from the relay, which a deployment runs on a timer and the test runs by hand
    await expect.poll(async () => (await app.get<Background>(BACKGROUND).relay.drain(new Date())).delivered, { timeout: 30_000 }).toBeGreaterThan(0);
    await expect
      .poll(
        async () => {
          await learner.page.goto(learnOrigin);
          await learner.page.getByRole('heading', { name: 'What to do next' }).waitFor();
          await learner.page.getByText('Looking at where you are…').waitFor({ state: 'detached' });
          return learner.page.locator('main').innerText();
        },
        { timeout: 30_000, interval: 1_000 },
      )
      .toContain('You got 1 of 1 wrong on this.');
    expect(await learner.page.locator('main').innerText()).toContain('Kinematics');
    await learner.context.close();

    // ---- two hundred rows: checked, and added; the time each takes is written down ----
    await page.getByRole('button', { name: 'Upload', exact: true }).click();
    await page.getByLabel('JEE', { exact: true }).check();
    await page.getByLabel('My own work').check();
    const big = await xlsxOf(Array.from({ length: 200 }, (_, at) => (at % 10 === 9 ? numeric(1000 + at) : mcq(1000 + at, { Question: `Big ${at}: a cart of mass ${at + 3} kg moves at $v = ${at + 7}\\ \\mathrm{m/s}$. What is its momentum $p = m v$, in kg m/s?`, 'Option 1': `${at}`, 'Option 2': `${(at + 3) * (at + 7)}`, 'Option 3': `${at + 5}`, 'Option 4': `${at * 2}` }))));
    let started = Date.now();
    // the check is done when the page has read the file and the server has answered for all of it
    const checks: number[] = [];
    page.on('response', (answer) => {
      if (answer.url().includes('/v1/authoring/import-batches') && answer.request().method() === 'POST') checks.push(answer.status());
    });
    await page.getByLabel(/Drop your spreadsheet here/u).setInputFiles({ name: 'two-hundred.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: big });
    await page.getByText('200 can be added.', { exact: true }).waitFor({ timeout: 120_000 });
    await expect.poll(() => checks.length, { timeout: 120_000 }).toBe(10);
    times['check200Ms'] = Date.now() - started;
    expect(checks.every((status) => status === 200)).toBe(true);
    expect(await page.getByRole('alert').count()).toBe(0);
    started = Date.now();
    await page.getByRole('button', { name: 'Add the 200 good ones' }).first().click();
    await page.getByText('Added 200.', { exact: true }).waitFor({ timeout: 240_000 });
    times['add200Ms'] = Date.now() - started;
    expect(checks.slice(10).every((status) => status === 200)).toBe(true);
    console.log(`TIMES ${JSON.stringify(times)}`);
    if (SHOTS !== undefined) writeFileSync(join(SHOTS, 'times.json'), JSON.stringify(times));
    await teacher.context.close();
  }, 600_000);
});
