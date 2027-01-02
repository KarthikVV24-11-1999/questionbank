import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run as bootstrapAdmin } from '../../bootstrap-admin.js';
import { MemoryMail } from '../../contexts/identity/infrastructure/mail-adapters.js';
import { PostgresRoleStore } from '../../contexts/identity/infrastructure/postgres-stores.js';
import { COMPOSED_CONFIG } from '../../testing/composed-generation.js';
import { DATABASE_URL, connectTestDatabase, type TestDatabase } from '../../testing/database.js';
import { uuidFactory } from '../../testing/generation-context.js';
import { serveOnLoopback } from '../../testing/loopback.js';
import { unlimited } from '../../testing/rate-limits.js';
import { createRecordingTelemetry } from '../observability/recording-telemetry.js';
import { createApplication } from './app-factory.js';

/** Staff are added by an administrator, through the product's own routes: the invitation, the message, the password, and what the new account can and cannot do. */
const PASSWORD = 'correct horse battery staple';
const WEEK = 7 * 24 * 3_600_000;

let database: TestDatabase;
let app: INestApplication;
// the real clock, moved on by what a test adds: a clock that stood still would give every sign-in one time, and the device limit could end the newest
let ahead = 0;
const clock = () => new Date(Date.now() + ahead);
let mailDown = false;
const mail = new MemoryMail();
let boss: { readonly email: string; readonly userId: string };

const http = () => request(app.getHttpServer());
const address = (name: string) => `${name}-${randomUUID().slice(0, 8)}@example.com`;
const post = (path: string, body: object, auth?: string) => {
  const call = http().post(`/v1/identity${path}`);
  return (auth === undefined ? call : call.set('Authorization', auth)).send(body);
};
const signIn = (email: string) => post('/login', { email, password: PASSWORD });
const bearer = async (email: string) => {
  const login = await signIn(email);
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return `Bearer ${login.body.sessionToken as string}`;
};
/** The administrator, signed in now and with the password typed again. */
const asBoss = async () => {
  const auth = await bearer(boss.email);
  expect((await post('/step-up', { password: PASSWORD }, auth)).status).toBe(200);
  return auth;
};
const messagesTo = (to: string) => mail.sent.filter((message) => message.to === to);
const codeIn = (to: string) => /code=([A-Za-z0-9_-]+)/u.exec(messagesTo(to).filter((message) => message.purpose === 'invitation').at(-1)!.body)![1]!;
const accept = (token: string) => post('/invitations/accept', { token, newPassword: PASSWORD });
const listed = async (auth: string, email: string) => {
  const answer = await http().get('/v1/identity/people').set('Authorization', auth);
  return (answer.body.people as { email: string; userId: string; roles: string[]; subjects: string[]; invited: boolean; invitationExpiresAt: string | null }[]).find((person) => person.email === email);
};

beforeAll(async () => {
  database = await connectTestDatabase();
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
  const sending = { send: async (message: Parameters<MemoryMail['send']>[0]) => (mailDown ? Promise.reject(new Error('no line')) : mail.send(message)) };
  app = await createApplication(COMPOSED_CONFIG, { pool: database.pool, telemetry: createRecordingTelemetry(), clock: { now: clock }, identifiers: uuidFactory, mail: sending, limiter: unlimited, logWrite: () => undefined });
  await serveOnLoopback(app);

  const email = address('boss');
  expect((await post('/register', { email, password: PASSWORD })).status).toBe(202);
  expect((await post('/email/verify', { token: /code is (\S+)\./u.exec(messagesTo(email).at(-1)!.body)![1]! })).status).toBe(200);
  expect(await bootstrapAdmin([email], () => ({ ok: true as const, value: { databaseUrl: DATABASE_URL } }), () => undefined)).toBe(0);
  boss = { email, userId: (await signIn(email)).body.userId as string };
});
afterAll(async () => {
  await app.close();
  await database.revertMigrations();
  await database.close();
});

describe('adding a member of staff', () => {
  it('takes an administrator who has just typed their password', async () => {
    const body = { email: address('nobody'), roles: ['author'], subjects: ['physics'] };
    expect((await post('/invitations', body)).status).toBe(401);
    const unconfirmed = await post('/invitations', body, await bearer(boss.email));
    expect([unconfirmed.status, unconfirmed.body.reason]).toEqual([403, 'STEP_UP_REQUIRED']);
    expect((await post('/invitations/again', { userId: boss.userId }, await bearer(boss.email))).status).toBe(403);
    expect(messagesTo(body.email)).toEqual([]);
  });

  it('gives them one message, an account with staff roles only, and no way in until they choose a password', async () => {
    const auth = await asBoss();
    const email = address('teacher');
    const invited = await post('/invitations', { email: `  ${email.toUpperCase()} `, roles: ['author'], subjects: ['physics'] }, auth);
    expect([invited.status, invited.body.sent]).toEqual([200, true]);
    expect(messagesTo(email).map((message) => message.purpose)).toEqual(['invitation']);
    expect(await listed(auth, email)).toMatchObject({ roles: ['author'], subjects: ['physics'], invited: true });
    expect((await signIn(email)).status).toBe(401);
    // a forgotten-password request sends such an account nothing
    expect((await post('/password/recovery', { email })).status).toBe(202);
    expect(messagesTo(email)).toHaveLength(1);

    const code = codeIn(email);
    expect(Date.parse((await listed(auth, email))!.invitationExpiresAt!)).toBeGreaterThan(clock().getTime() + 6 * 24 * 3_600_000);
    // which account the link is for is said as often as it is asked, and asking spends nothing
    for (let asked = 0; asked < 2; asked += 1) expect((await post('/invitations/show', { token: code })).body).toEqual({ email });
    expect((await post('/invitations/show', { token: 'no such code' })).body.reason).toBe('TOKEN_INVALID');
    expect((await post('/invitations/show', {})).status).toBe(400);
    const accepted = await accept(code);
    expect([accepted.status, accepted.body]).toEqual([200, { email }]);
    expect((await accept(code)).body.reason).toBe('TOKEN_INVALID');
    expect((await post('/invitations/show', { token: code })).body.reason).toBe('TOKEN_INVALID');
    const teacher = await bearer(email);
    expect((await http().get('/v1/identity/me').set('Authorization', teacher)).body).toMatchObject({ roles: ['author'], subjects: ['physics'] });
    // none of the student's routes opens for them
    expect((await http().get('/v1/learning/profile').set('Authorization', teacher)).status).toBe(403);
    expect(await listed(auth, email)).toMatchObject({ invited: false, invitationExpiresAt: null });
    const audit = await database.pool.query<{ action: string }>(`SELECT action FROM platform.audit_record WHERE target_id LIKE $1 ORDER BY action`, [`${(await listed(auth, email))!.userId}%`]);
    expect(audit.rows.map((row) => row.action)).toEqual(['InvitationAccepted', 'PersonInvited', 'RoleAssigned', 'SignedIn', 'SubjectAssigned']);
  });

  it('tells the administrator that an address already has an account, and makes no second one', async () => {
    const auth = await asBoss();
    const again = await post('/invitations', { email: boss.email, roles: ['author'], subjects: [] }, auth);
    expect([again.status, again.body.reason]).toEqual([409, 'ACCOUNT_EXISTS']);
    expect(await listed(auth, boss.email)).toMatchObject({ roles: ['learner', 'admin'] });
    const rows = await database.pool.query('SELECT 1 FROM identity.app_user WHERE email_normalized = $1', [boss.email]);
    expect(rows.rowCount).toBe(1);
  });

  it('refuses the student role, a subject there are no questions in, and no role at all', async () => {
    const auth = await asBoss();
    const email = address('wrong');
    for (const [roles, subjects, reason] of [[['learner'], [], 'ROLE_NOT_ASSIGNABLE'], [['author', 'learner'], [], 'ROLE_NOT_ASSIGNABLE'], [[], [], 'ROLE_NOT_ASSIGNABLE'], ['author', [], 'ROLE_NOT_ASSIGNABLE'], [['author'], ['alchemy'], 'SUBJECT_NOT_KNOWN']] as const) {
      const refused = await post('/invitations', { email, roles, subjects }, auth);
      expect([refused.status, refused.body.reason], JSON.stringify([roles, subjects])).toEqual([400, reason]);
    }
    expect((await post('/invitations', { email: 'not an address', roles: ['author'] }, auth)).status).toBe(400);
    expect(await listed(auth, email)).toBeUndefined();
  });

  it('can be sent again, which ends the link before it, and no longer once a password is chosen', async () => {
    const auth = await asBoss();
    const email = address('again');
    await post('/invitations', { email, roles: ['content_ops'] }, auth);
    const first = codeIn(email);
    const { userId } = (await listed(auth, email))!;
    expect((await post('/invitations/again', { userId }, auth)).body).toEqual({ sent: true });
    expect((await accept(first)).status).toBe(400);
    expect((await accept(codeIn(email))).status).toBe(200);
    expect((await post('/invitations/again', { userId }, auth)).body.reason).toBe('INVITATION_TAKEN');
    expect((await post('/invitations/again', { userId: randomUUID() }, auth)).status).toBe(404);
    expect((await post('/invitations/again', { userId: 'x' }, auth)).status).toBe(404);
  });

  it('lasts seven days, and can be sent again after them', async () => {
    const email = address('late');
    await post('/invitations', { email, roles: ['reviewer'], subjects: ['biology'] }, await asBoss());
    ahead += WEEK;
    expect((await accept(codeIn(email))).body.reason).toBe('TOKEN_INVALID');
    const auth = await asBoss();
    await post('/invitations/again', { userId: (await listed(auth, email))!.userId }, auth);
    ahead += WEEK - 60_000;
    expect((await accept(codeIn(email))).status).toBe(200);
    ahead = 0;
  });

  it('says when the message did not go, and keeps the account so that it can be sent', async () => {
    const auth = await asBoss();
    const email = address('unsent');
    mailDown = true;
    const invited = await post('/invitations', { email, roles: ['author'], subjects: ['physics'] }, auth);
    mailDown = false;
    expect([invited.status, invited.body.sent]).toEqual([200, false]);
    expect(await listed(auth, email)).toMatchObject({ invited: true });
  });

  it('gives a blocked invitee nothing', async () => {
    const auth = await asBoss();
    const email = address('blocked');
    await post('/invitations', { email, roles: ['author'] }, auth);
    await database.pool.query('UPDATE identity.app_user SET disabled_at = $2 WHERE email_normalized = $1', [email, clock()]);
    expect((await accept(codeIn(email))).status).toBe(400);
    expect((await post('/invitations/again', { userId: (await listed(auth, email))!.userId }, auth)).body.reason).toBe('ACCOUNT_BLOCKED');
    const credential = await database.pool.query('SELECT 1 FROM identity.credential c JOIN identity.app_user u USING (user_id) WHERE u.email_normalized = $1', [email]);
    expect(credential.rowCount).toBe(0);
  });

  it('does not count an administrator who has chosen no password as the other administrator', async () => {
    const auth = await asBoss();
    const email = address('second');
    await post('/invitations', { email, roles: ['admin'] }, auth);
    const { userId } = (await listed(auth, email))!;
    const roles = new PostgresRoleStore(database.pool, { recordWithin: async () => undefined });
    const outcome = await roles.change({ actorId: userId, email: boss.email, role: 'admin', operation: 'remove', audit: () => { throw new Error('nothing to record'); } });
    expect(outcome).toEqual({ status: 'last_admin' });
  });

  it('shows each person whether they are confirmed and when they last signed in, and lists what was given, to administrators only', async () => {
    const auth = await asBoss();
    const email = address('listed');
    await post('/invitations', { email, roles: ['author'], subjects: ['physics'] }, auth);
    expect(await listed(auth, email)).toMatchObject({ confirmed: false, lastSignedInAt: null });
    await accept(codeIn(email));
    const before = Date.now();
    const theirs = await bearer(email);
    const person = (await listed(auth, email)) as unknown as { confirmed: boolean; lastSignedInAt: string };
    expect(person.confirmed).toBe(true);
    expect(new Date(person.lastSignedInAt).getTime()).toBeGreaterThanOrEqual(before - 1000);
    // a session carried on is not a sign-in
    ahead = 3_600_000;
    expect((await post('/session/rotate', {}, theirs)).status).toBe(200);
    expect(((await listed(await asBoss(), email)) as unknown as { lastSignedInAt: string }).lastSignedInAt).toBe(person.lastSignedInAt);
    ahead = 0;

    const changes = await http().get('/v1/identity/people/changes').set('Authorization', await asBoss());
    expect(changes.status).toBe(200);
    const about = (changes.body.changes as { action: string; value: string | null; by: string | null; person: string | null; bySystem: boolean }[]).filter((change) => change.person === email);
    expect(about.map((change) => [change.action, change.value, change.by]).sort()).toEqual([
      ['PersonInvited', null, boss.email],
      ['RoleAssigned', 'author', boss.email],
      ['SubjectAssigned', 'physics', boss.email],
    ]);
    expect((changes.body.changes as { action: string; bySystem: boolean }[]).find((change) => change.action === 'FirstAdminGranted')?.bySystem).toBe(true);
    expect((await http().get('/v1/identity/people/changes').set('Authorization', await bearer(email))).status).toBe(403);
  });
});
