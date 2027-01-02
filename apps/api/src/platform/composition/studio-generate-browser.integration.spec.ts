import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { chromium, type Browser, type Page } from 'playwright-core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run as bootstrapAdmin } from '../../bootstrap-admin.js';
import type { JudgementRequest, ProposalRequest } from '../../contexts/generation/application/ports.js';
import { ok } from '../../contexts/generation/domain/result.js';
import { authoredBodyOf, proposalTaskOf } from '../../contexts/generation/infrastructure/provider/authored-body.js';
import { CATALOGUE, CHECK_ENTRIES, cataloguePrecheckConfig } from '../../contexts/generation/infrastructure/provider/catalogue.js';
import { MemoryMail } from '../../contexts/identity/infrastructure/mail-adapters.js';
import { TEST_SIGNING_SEED } from '../../testing/assessment-fakes.js';
import { COMPOSED_CONFIG } from '../../testing/composed-generation.js';
import { DATABASE_URL, connectTestDatabase, type TestDatabase } from '../../testing/database.js';
import { uuidFactory } from '../../testing/generation-context.js';
import { ensureVersions } from '../../testing/generation-fixtures.js';
import { serveOnLoopback } from '../../testing/loopback.js';
import { seedPublishedSyllabus } from '../../testing/published-syllabus.js';
import { unlimited } from '../../testing/rate-limits.js';
import { createRecordingTelemetry } from '../observability/recording-telemetry.js';
import { createApplication } from './app-factory.js';
import { BACKGROUND, type Background } from './background.js';

/**
 * The Generate screens in a real Chrome, against the Studio as it is built, the real API and a real Postgres: first on a site with no key, then with a stand-in for the model. An
 * administrator makes themselves the Publisher on People, sets the month's limit, asks for questions, accepts one and rejects one, and a reviewer is told a model wrote what they hold.
 */
const PASSWORD = 'correct horse battery staple';
const CONFIG = { ...COMPOSED_CONFIG, formPackageSigningKey: TEST_SIGNING_SEED };
const STUDIO = resolve(import.meta.dirname, '../../../../studio');
const SHOTS = process.env['STUDIO_SHOTS'];
const CHROMES = [process.env['CHROME_PATH'], '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium'].filter((path): path is string => path !== undefined && path.length > 0);
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.map': 'application/json' };

const STEMS = [
  'A car starts from rest and speeds up at $2\\,\\text{m/s}^2$. How far does it travel in 5 s?',
  'A train moving at 20 m/s brakes evenly and stops in 10 s. What distance does it cover while braking?',
  'A ball is thrown straight up at 19.6 m/s. How long does it take to reach its highest point?',
];
let proposed = 0;
/** A model that writes the next of three questions, solves each to the marked option and passes every check, except that it doubts the third. */
const provider = {
  async propose(asked: ProposalRequest) {
    const stem = STEMS[proposed % STEMS.length]!;
    proposed += 1;
    const body = authoredBodyOf(
      {
        stem,
        options: [{ text: '10 m', mistake: 'Used speed times time with the wrong speed.' }, { text: '25 m', mistake: '' }, { text: '50 m', mistake: 'Left out the half.' }, { text: '100 m', mistake: 'Doubled instead of halving.' }],
        correctOption: 2,
        solutionSteps: ['From rest, $s = \\frac{1}{2}at^2$.', 'So $s = 25$ m.'],
      },
      proposalTaskOf(asked.task)!,
    )!;
    return ok({ itemType: 'SINGLE_CORRECT_MCQ', body, confidence: 0.9, usage: { inputTokens: 2000, outputTokens: 900 } });
  },
  async judge(asked: JudgementRequest) {
    const usage = { inputTokens: 500, outputTokens: 100 };
    const doubted = JSON.stringify(asked.input).includes('highest point');
    if (asked.promptVersionId === CHECK_ENTRIES.answer_verification.promptVersionId) return ok({ output: { answer: doubted ? 'd' : 'b' }, usage });
    return ok({ output: { outcome: 'pass', rationale: 'It holds up.' }, usage });
  },
};

let database: TestDatabase;
let app: INestApplication;
let site: Server;
let origin = '';
let dist = '';
let apiPort = 0;
let browser: Browser;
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

/** The application, without a key as a new site is, or with the stand-in as one with a key behaves. */
async function start(withModel: boolean): Promise<void> {
  app = await createApplication(
    { ...CONFIG, studioUrl: origin, ...(withModel ? { generationPrecheckConfig: cataloguePrecheckConfig() } : {}) },
    { pool: database.pool, telemetry: createRecordingTelemetry(), clock: { now: () => new Date() }, identifiers: uuidFactory, mail, limiter: unlimited, ...(withModel ? { generationProvider: provider } : {}) },
  );
  await serveOnLoopback(app);
  apiPort = (app.getHttpServer().address() as AddressInfo).port;
}

beforeAll(async () => {
  database = await connectTestDatabase();
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
  await seedPublishedSyllabus(database, { examCode: 'JEE_MAIN', academicYear: '2026' });
  for (const entry of CATALOGUE) await ensureVersions(database.pool, entry);

  dist = mkdtempSync(join(tmpdir(), 'studio-dist-'));
  execFileSync(join(STUDIO, 'node_modules/.bin/vite'), ['build', '--outDir', dist, '--emptyOutDir'], { cwd: STUDIO, stdio: 'pipe', env: { ...process.env, NODE_ENV: 'production' } });
  site = await serveBuild(dist);
  origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  await start(false);

  const executablePath = CHROMES.find((path) => existsSync(path));
  if (executablePath === undefined) throw new Error(`no Chrome found; looked in ${CHROMES.join(', ')} (set CHROME_PATH). This test needs a real browser and does not skip without one.`);
  browser = await chromium.launch({ executablePath, headless: true, args: process.env['CI'] === undefined ? [] : ['--no-sandbox', '--disable-dev-shm-usage'] });
  if (SHOTS !== undefined) mkdirSync(SHOTS, { recursive: true });
}, 300_000);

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

async function signUp(name: string): Promise<string> {
  const email = `${name}-${randomUUID().slice(0, 8)}@example.com`;
  expect((await http().post('/v1/identity/register').send({ email, password: PASSWORD })).status).toBe(202);
  expect((await http().post('/v1/identity/email/verify').send({ token: codeIn(email) })).status).toBe(200);
  return email;
}

async function signedIn(email: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(origin);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { level: 1 }).waitFor();
  return page;
}

/** Ticks roles and subjects on a person's row and saves, typing the password. */
async function give(page: Page, email: string, ticks: readonly string[]): Promise<void> {
  await page.getByRole('button', { name: `Edit ${email}` }).click();
  const panel = page.getByRole('dialog', { name: `Edit ${email}` });
  for (const tick of ticks) await panel.getByRole('checkbox', { name: tick }).check();
  await panel.getByRole('button', { name: 'Save' }).click();
  await page.getByLabel('Your password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Go on' }).click();
}

const NO_CODES = /[A-Z]{3,}_[A-Z]{3,}|\b[0-9a-f]{8}-[0-9a-f]{4}-|\bD\d{2,}\b/u;

describe('Generate, in a browser', () => {
  it('goes from a site with no key, to questions asked for, decided on and held by a reviewer', async () => {
    const owner = await signUp('owner');
    const reviewer = await signUp('reviewer');
    expect(await bootstrapAdmin([owner], () => ({ ok: true as const, value: { databaseUrl: DATABASE_URL } }), () => undefined)).toBe(0);

    // the only administrator makes themselves the Publisher, from their own row, and the sidebar offers what that opens
    let page = await signedIn(owner);
    await page.getByRole('button', { name: 'Students', exact: true }).click();
    await give(page, reviewer, ['Reviewer', 'Physics']);
    await page.getByText(new RegExp(`^Saved\\. ${reviewer.replaceAll('.', '\\.')}:`, 'u')).waitFor({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Staff', exact: true }).click();
    await give(page, owner, ['Publisher']);
    await page.getByRole('button', { name: 'Generate', exact: true }).click({ timeout: 15_000 });
    await page.getByText('AI questions are not switched on for this site.').waitFor();
    expect(await page.getByRole('main').locator('input, select, textarea, form').count()).toBe(0);
    expect(await page.getByRole('main').getByRole('button').allInnerTexts()).toEqual(['Sign out']);
    await scan(page, 'generate no key');

    // the same site with a key: the address and the session are what they were
    await app.close();
    await start(true);
    await page.goto(`${origin}/generate`);
    await page.getByLabel('Limit in dollars').fill('20');
    await page.getByRole('button', { name: 'Set the limit' }).click();
    await page.getByText('$0.00 used of $20.00.').waitFor();
    await scan(page, 'generate limit');

    const form = page.getByRole('form', { name: 'Ask for questions' });
    const topic = form.getByRole('combobox', { name: 'Topic' });
    await expect.poll(() => topic.isEnabled()).toBe(true);
    await topic.fill('kinem');
    await page.getByRole('option', { name: 'Physics › Mechanics › Kinematics' }).click();
    await form.getByLabel('How many?').selectOption('3');
    await form.getByText(/^Estimated cost: about \$/u).waitFor();
    await scan(page, 'generate form with cost');
    await form.getByRole('button', { name: 'Generate' }).click();
    await page.getByText('Working', { exact: true }).waitFor();

    const report = await app.get<Background>(BACKGROUND).scheduler.tick(new Date(Date.now() + 60_000));
    expect(report.jobs.filter((job) => job.outcome === 'failed')).toEqual([]);
    await page.getByText('Ready (2 waiting for you)').waitFor({ timeout: 20_000 });
    await page.getByRole('button', { name: /^Open Kinematics/u }).click();
    await page.getByRole('article', { name: 'Question 2' }).waitFor();
    await page.getByText('Stopped by the checks (1)').click();
    await scan(page, 'generate run page');
    expect(await page.getByRole('main').innerText()).not.toMatch(NO_CODES);

    await page.getByRole('button', { name: 'Accept question 1' }).click();
    await page.getByText('Sent to review, with you as its author.').waitFor({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Reject question 2' }).click();
    await page.getByLabel('Why?').selectOption('It can be read two ways');
    await page.getByRole('button', { name: 'Reject this question' }).click();
    await page.getByText('Rejected. It can be read two ways').waitFor({ timeout: 15_000 });
    await page.context().close();

    page = await signedIn(reviewer);
    await page.getByRole('button', { name: 'Review the next question' }).click();
    await page.getByRole('heading', { name: 'Written with AI' }).waitFor({ timeout: 15_000 });
    await scan(page, 'review written with ai');
    await page.context().close();
  }, 240_000);
});
