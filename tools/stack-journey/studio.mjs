// What the TLS proxy in front of the stack does, and a Studio sign-in through it, over HTTPS against a stack that is up. The learner journey (journey.mjs) is the path a learner walks;
// this is the other half of what the proxy is for: staff sign in to Studio on its own host name, and nothing is reachable in plain text.
//
//   STACK_URL         where the learner app is served, https (default https://learn.localhost)
//   STUDIO_URL        where Studio is served, https (default https://studio.localhost)
//   MAIL_DIR          the directory the stack writes its mail to
//   DATABASE_URL      the database, for `bootstrap-admin`, which is how the first administrator is made (docs/DEPLOYMENT.md)
//   STUDIO_ADMIN_FILE where to write who the administrator is, for the browser run (optional)
//   SERVED_BY_PROXY   set to 0 for a stack with no TLS proxy in front of it (`pnpm verify`), which skips the checks of the redirect and of the proxy's headers; the Compose run never sets it
//
// A certificate the stack's own authority made is trusted by NODE_EXTRA_CA_CERTS, which the caller sets. Exits non-zero on any failed check, naming it.
import { spawnSync } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const LEARN = (process.env.STACK_URL ?? 'https://learn.localhost').replace(/\/$/u, '');
const STUDIO = (process.env.STUDIO_URL ?? 'https://studio.localhost').replace(/\/$/u, '');
const MAIL_DIR = process.env.MAIL_DIR;
const PASSWORD = 'a long and ordinary passphrase';
const check = (condition, message) => {
  if (!condition) throw new Error(`check failed: ${message}`);
};

async function call(base, method, path, { body, cookies, headers = {} } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    redirect: 'manual',
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookies === undefined ? {} : { cookie: cookies }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let json;
  try {
    json = text === '' ? undefined : JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, headers: response.headers, body: json, text };
}

async function verificationCode(address) {
  check(MAIL_DIR !== undefined, 'MAIL_DIR is not set, so the verification code cannot be read');
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const names = (await readdir(MAIL_DIR).catch(() => [])).filter((name) => name.endsWith('-email_verification.txt')).sort().reverse();
    for (const name of names) {
      const contents = await readFile(join(MAIL_DIR, name), 'utf8');
      if (contents.startsWith(`To: ${address}\n`)) return /code is (\S+)\./u.exec(contents)?.[1];
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`no verification mail for ${address} in ${MAIL_DIR}`);
}

const lines = [];
const note = (line) => lines.push(line);

if (process.env.SERVED_BY_PROXY !== '0') {
  // plain HTTP is answered with a redirect to HTTPS, on both names, and never with a page
  for (const [label, base] of [['learner app', LEARN], ['Studio', STUDIO]]) {
    const plain = await call(base.replace(/^https:/u, 'http:'), 'GET', '/');
    check(plain.status >= 300 && plain.status < 400, `${label} on plain HTTP answered ${plain.status}, not a redirect`);
    check((plain.headers.get('location') ?? '').startsWith(`${base}`), `${label} on plain HTTP redirects to ${plain.headers.get('location')}, not ${base}`);
    note(`${label}: plain HTTP is redirected to ${base}`);
  }

  // the headers the proxy adds, and the ones the apps set which it must not take away
  for (const [label, base] of [['learner app', LEARN], ['Studio', STUDIO]]) {
    const page = await call(base, 'GET', '/');
    check(page.status === 200 && /<div id="root">/u.test(page.text), `${label}'s page is not served at the root over HTTPS (${page.status})`);
    check(/max-age=\d+/u.test(page.headers.get('strict-transport-security') ?? ''), `${label} sends no Strict-Transport-Security`);
    check(page.headers.get('x-content-type-options') === 'nosniff', `${label} does not send X-Content-Type-Options: nosniff`);
    check(page.headers.get('x-frame-options') === 'DENY', `${label} may be framed`);
    check(page.headers.has('referrer-policy'), `${label} sends no Referrer-Policy`);
    check(!page.headers.has('server'), `${label} names its server`);
    check(/no-cache/u.test(page.headers.get('cache-control') ?? ''), `${label}'s page may be cached: cache-control is "${page.headers.get('cache-control')}"`);
  }
  const worker = await call(LEARN, 'GET', '/sw.js');
  check(worker.status === 200 && /no-cache|no-store|max-age=0/u.test(worker.headers.get('cache-control') ?? ''), 'the service worker is served with something that lets it be cached, through the proxy');
  check(!worker.headers.has('content-encoding'), 'the service worker is compressed by the proxy');
  note('both names send the security headers, and the service worker is still served uncacheable and uncompressed');
}

// an administrator is made as docs/DEPLOYMENT.md says to make one, signs in to Studio on its own name, and is let in to what an administrator may see
const email = `admin-${Math.random().toString(16).slice(2, 10)}@example.com`;
check((await call(STUDIO, 'POST', '/v1/identity/register', { body: { email, password: PASSWORD } })).status === 202, 'registering through the Studio name failed');
check((await call(STUDIO, 'POST', '/v1/identity/email/verify', { body: { token: await verificationCode(email) } })).status === 200, 'verifying the address failed');
if (process.env.DATABASE_URL !== undefined) {
  const made = spawnSync('corepack', ['pnpm', '--filter', '@questionbank/api', 'bootstrap-admin', email], { encoding: 'utf8', env: process.env });
  check(made.status === 0, `bootstrap-admin failed: ${made.stdout}${made.stderr}`);
  note('the first administrator was made with bootstrap-admin');
}
const login = await call(STUDIO, 'POST', '/v1/identity/login', { body: { email, password: PASSWORD } });
check(login.status === 200, `signing in to Studio: ${login.status} ${login.text}`);
const setCookies = login.headers.getSetCookie();
const session = setCookies.find((line) => line.startsWith('qb_session='));
check(session !== undefined && /;\s*Secure/iu.test(session) && /;\s*HttpOnly/iu.test(session), `the session cookie is not Secure and HttpOnly: ${session}`);
const cookies = setCookies.map((line) => line.split(';')[0]).join('; ');
const me = await call(STUDIO, 'GET', '/v1/identity/me', { cookies });
check(me.status === 200 && me.body.roles.includes('admin'), `Studio's own question, who is signed in, did not answer an administrator: ${me.status} ${me.text}`);
const people = await call(STUDIO, 'GET', '/v1/identity/people', { cookies });
check(people.status === 200 && people.body.people.some((person) => person.email === email), `an administrator cannot list people: ${people.status}`);
const without = await call(STUDIO, 'GET', '/v1/identity/people');
check(without.status === 401 || without.status === 403, `the list of people is answered to nobody: ${without.status}`);
note('an administrator signs in to Studio with a Secure, HttpOnly session, sees who is signed in and the people list, and nobody else can');

// the address the rate limits count is the client's, through two proxies (TRUST_PROXY_HOPS=2): a header the client sends itself must not move it
const spoofed = await call(STUDIO, 'GET', '/v1/identity/me', { cookies, headers: { 'x-forwarded-for': '203.0.113.9' } });
check(spoofed.status === 200, `a request with its own X-Forwarded-For was refused: ${spoofed.status}`);

if (process.env.STUDIO_ADMIN_FILE !== undefined) await writeFile(process.env.STUDIO_ADMIN_FILE, JSON.stringify({ email, password: PASSWORD }));
process.stdout.write(`STUDIO AND PROXY: ${lines.join('; ')}\n`);
