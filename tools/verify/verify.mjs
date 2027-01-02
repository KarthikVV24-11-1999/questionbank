// `pnpm verify`: everything CI runs that a developer's machine can, in one command. Typecheck, the dependency audit and secret scan, every test with its coverage thresholds (the bundle tests
// among them), fitness, the builds, then a throwaway stack (Postgres, the built API and both built apps, on spare ports) with the journey over HTTP, Studio's journey and the journey in a real
// browser. Any skipped test fails it. Everything it starts is stopped, however it ends.
//
// What is left to CI: the Compose stack itself (images, the TLS proxy and its headers, the restore drill, the load test and the soak), which needs Docker.
//
// Needs Node 22, pnpm, Chrome, and Postgres 16's programs: PG_BIN names their directory if `pg_ctl` is not on the path.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atTheEnd, run, start, stopEverything } from './run.mjs';
import { serveApp } from './serve.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const work = mkdtempSync(join(tmpdir(), 'qb-verify-'));
const PG_BIN = process.env.PG_BIN ?? ['/opt/homebrew/opt/postgresql@16/bin', '/usr/lib/postgresql/16/bin'].find((dir) => existsSync(join(dir, 'pg_ctl')));
const base = { ...process.env, ...(PG_BIN === undefined ? {} : { PATH: `${PG_BIN}${delimiter}${process.env.PATH}` }), LC_ALL: 'C' };
const steps = [];

const sh = (command, args, env = {}, cwd = root) => run(command, args, { cwd, env: { ...base, ...env } });
const pnpm = (args, env) => sh('pnpm', args, env);
async function step(name, fn) {
  const began = performance.now();
  process.stdout.write(`\n=== ${name}\n`);
  await fn();
  steps.push({ name, seconds: Math.round((performance.now() - began) / 1000) });
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function answering(url, log) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (await fetch(url).then((response) => response.ok, () => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${url} did not answer within 30 s\n${log()}`);
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  atTheEnd(() => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  // by name: a browser keeps and reports a Secure cookie for localhost over plain HTTP, and for no address
  return `http://localhost:${server.address().port}`;
}

async function verify() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major !== 22) throw new Error(`Node 22 is what the project runs on, and this is ${process.version}`);

  await step('typecheck', () => pnpm(['-r', 'typecheck']));
  await step('dependency audit and secret scan', async () => {
    await sh('node', ['--test', 'tools/security/scan.test.mjs']);
    await sh('node', ['tools/security/scan.mjs']);
  });
  // the tests node runs itself are whatever CI's unit job names, so that the two cannot drift apart
  const named = [...readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8').matchAll(/run: node --test (.+\.mjs)$/gmu)].flatMap((match) => match[1].split(' '));
  await step('the tools\' own tests', () => sh('node', ['--test', ...new Set(named)]));

  const pgPort = await freePort();
  const pgData = join(work, 'pgdata');
  const databaseUrl = (name) => `postgres://postgres@127.0.0.1:${pgPort}/${name}`;
  await step('a throwaway Postgres', async () => {
    await sh('initdb', ['-D', pgData, '-U', 'postgres', '--auth=trust', '-E', 'UTF8']);
    atTheEnd(() => run('pg_ctl', ['-D', pgData, '-m', 'immediate', '-w', 'stop'], { env: base, echo: false }).catch(() => undefined));
    // its log goes to a file: a server that kept this step's output open would keep the step from ending
    await sh('pg_ctl', ['-D', pgData, '-o', `-p ${pgPort} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''`, '-l', join(work, 'postgres.log'), '-w', 'start']);
    for (const name of ['questionbank_test', 'questionbank']) await sh('createdb', ['-h', '127.0.0.1', '-p', String(pgPort), '-U', 'postgres', name]);
  });

  const events = join(work, 'events.ndjson');
  await step('what the suites emit, to be replayed', () => pnpm(['--filter', '@questionbank/api', 'run', 'event-conformance'], { QB_EVENT_LOG_OUT: events, DATABASE_URL: databaseUrl('questionbank_test') }));
  const testing = { DATABASE_URL: databaseUrl('questionbank_test'), QB_EVENT_LOG_REPLAY: events };
  await step('every test, with coverage', () => pnpm(['-r', '--workspace-concurrency=1', 'test'], testing));
  await step('fitness', () => pnpm(['--filter', '@questionbank/api', 'fitness'], testing));
  await step('build', async () => {
    for (const app of ['learn', 'studio']) await pnpm(['--filter', `@questionbank/${app}`, 'build'], { NODE_ENV: 'production' });
    await pnpm(['--filter', '@questionbank/api', 'exec', 'node', 'scripts/build.mjs']);
  });

  const media = join(work, 'media/files');
  const mail = join(work, 'media/mail');
  mkdirSync(media, { recursive: true });
  mkdirSync(mail, { recursive: true });
  const key = () => randomBytes(32).toString('base64');
  const apiPort = await freePort();
  const api = `http://127.0.0.1:${apiPort}`;
  const learn = await listen(serveApp(join(root, 'apps/learn/dist'), api));
  const studio = await listen(serveApp(join(root, 'apps/studio/dist'), api));
  // as the Compose file sets them (infra/compose/docker-compose.yml)
  const stack = {
    DATABASE_URL: databaseUrl('questionbank'),
    NODE_ENV: 'production',
    MEDIA_FILESYSTEM_IN_PRODUCTION: 'true',
    MAIL_TO_FILES: 'true',
    PORT: String(apiPort),
    AUTH_SIGNING_KEY: key(),
    AUDIT_ANCHOR_KEY: key(),
    AUDIT_ADDRESS_KEY: key(),
    FORM_PACKAGE_SIGNING_KEY: key(),
    AUTH_ISSUER: 'questionbank',
    MEDIA_STORAGE_ROOT: media,
    MIGRATIONS_DIR: join(root, 'infra/migrations'),
    PUBLIC_URL: learn,
    STUDIO_URL: studio,
    ANTHROPIC_API_KEY: '',
  };
  await step('migrate, seed and start the stack', async () => {
    await sh('node', ['apps/api/dist/migrate.js'], stack);
    await pnpm(['--filter', '@questionbank/seed', 'run', 'seed'], stack);
    await pnpm(['--filter', '@questionbank/seed', 'run', 'seed:items'], stack);
    const server = start('node', ['apps/api/dist/server.js'], { cwd: root, env: { ...base, ...stack } });
    atTheEnd(() => writeFileSync(join(work, 'api.log'), server.log()));
    await answering(`${api}/healthz`, server.log);
  });

  const adminFile = join(work, 'studio-admin.json');
  const journeys = { ...stack, STACK_URL: learn, STUDIO_URL: studio, MAIL_DIR: mail, STUDIO_ADMIN_FILE: adminFile };
  await step('the journey over HTTP', () => sh('node', ['tools/stack-journey/journey.mjs'], journeys));
  await step('Studio\'s journey over HTTP', () => sh('node', ['tools/stack-journey/studio.mjs'], { ...journeys, SERVED_BY_PROXY: '0' }));
  await step('the journeys in a real browser', () => pnpm(['--filter', '@questionbank/adversarial', 'exec', 'vitest', 'run', '--config', 'vitest.stack.config.ts'], journeys));
}

let stopping;
const finish = () => (stopping ??= stopEverything().then(() => rmSync(work, { recursive: true, force: true })));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => void finish().then(() => process.exit(130)));

let failure;
try {
  await verify();
} catch (error) {
  failure = error;
} finally {
  await finish();
}
process.stdout.write(`\n${steps.map((each) => `  ${each.name.padEnd(48)} ${String(each.seconds).padStart(5)} s`).join('\n')}\n`);
process.stdout.write(failure === undefined ? '\nVERIFY PASSED\n' : `\nVERIFY FAILED: ${failure instanceof Error ? failure.message : String(failure)}\n`);
process.exit(failure === undefined ? 0 : 1);
