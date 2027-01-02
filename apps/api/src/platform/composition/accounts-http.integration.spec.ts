import { createHmac, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run as bootstrapAdmin } from '../../bootstrap-admin.js';
import { MemoryMail } from '../../contexts/identity/infrastructure/mail-adapters.js';
import { PostgresAccountStore } from '../../contexts/identity/infrastructure/postgres-stores.js';
import { unconfirmedAccountsJob } from '../../contexts/identity/public/composition.js';
import { COMPOSED_CONFIG } from '../../testing/composed-generation.js';
import { DATABASE_URL, connectTestDatabase, type TestDatabase } from '../../testing/database.js';
import { uuidFactory } from '../../testing/generation-context.js';
import { serveOnLoopback } from '../../testing/loopback.js';
import { unlimited } from '../../testing/rate-limits.js';
import { PostgresAuditRecorder } from '../persistence/audit-recorder.js';
import { createRecordingTelemetry } from '../observability/recording-telemetry.js';
import { createApplication } from './app-factory.js';

/** What is done to a whole account: blocked, unblocked, signed out, sent a reset, deleted, and removed for never having been confirmed. */
const PASSWORD = 'correct horse battery staple';
const DAY = 24 * 3_600_000;

let database: TestDatabase;
let app: INestApplication;
let ahead = 0;
const clock = () => new Date(Date.now() + ahead);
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
const asBoss = async () => {
  const auth = await bearer(boss.email);
  expect((await post('/step-up', { password: PASSWORD }, auth)).status).toBe(200);
  return auth;
};
const codeIn = (to: string) => /code(?:=| is )([A-Za-z0-9_-]+)/u.exec(mail.sent.filter((message) => message.to === to).at(-1)!.body)![1]!;
const signUp = async (name: string, confirmed = true) => {
  const email = address(name);
  expect((await post('/register', { email, password: PASSWORD })).status).toBe(202);
  if (confirmed) expect((await post('/email/verify', { token: codeIn(email) })).status).toBe(200);
  const userId = (await database.pool.query<{ user_id: string }>('SELECT user_id FROM identity.app_user WHERE email_normalized = $1', [email])).rows[0]!.user_id;
  return { email, userId };
};
const invited = async (name: string, roles: string[], auth: string) => {
  const email = address(name);
  const answer = await post('/invitations', { email, roles, subjects: ['physics'] }, auth);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return { email, userId: answer.body.userId as string };
};
const teacher = async (name: string, roles: string[] = ['author']) => {
  const person = await invited(name, roles, await asBoss());
  expect((await post('/invitations/accept', { token: codeIn(person.email), newPassword: PASSWORD })).status).toBe(200);
  return person;
};
const me = (auth: string) => http().get('/v1/identity/me').set('Authorization', auth);
const rowsNaming = async (userId: string) => {
  const found: string[] = [];
  for (const [table, column] of [['identity.app_user', 'user_id'], ['identity.credential', 'user_id'], ['identity.session', 'user_id'], ['identity.one_time_token', 'user_id']] as const) {
    if ((await database.pool.query(`SELECT 1 FROM ${table} WHERE ${column} = $1`, [userId])).rowCount !== 0) found.push(table);
  }
  return found;
};

beforeAll(async () => {
  database = await connectTestDatabase();
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
  app = await createApplication(COMPOSED_CONFIG, { pool: database.pool, telemetry: createRecordingTelemetry(), clock: { now: clock }, identifiers: uuidFactory, mail, limiter: unlimited, logWrite: () => undefined });
  await serveOnLoopback(app);
  boss = await signUp('boss');
  expect(await bootstrapAdmin([boss.email], () => ({ ok: true as const, value: { databaseUrl: DATABASE_URL } }), () => undefined)).toBe(0);
});
afterAll(async () => {
  await app.close();
  await database.pool.query('TRUNCATE assessment.exposure_ledger_entry, assessment.slot_check, assessment.response_event, assessment.attempt_slot, assessment.attempt CASCADE');
  await database.revertMigrations();
  await database.close();
});

describe('what is done to a whole account', () => {
  it('takes an administrator who has just typed their password, for every one of the five', async () => {
    const person = await signUp('target');
    const unconfirmed = await bearer(boss.email);
    const theirs = await bearer(person.email);
    for (const path of ['/people/block', '/people/unblock', '/people/sign-out', '/people/password-reset', '/people/delete']) {
      expect((await post(path, { userId: person.userId, email: person.email })).status, path).toBe(401);
      expect((await post(path, { userId: person.userId, email: person.email }, unconfirmed)).body.reason, path).toBe('STEP_UP_REQUIRED');
      expect((await post(path, { userId: person.userId, email: person.email }, theirs)).status, path).toBe(403);
    }
    expect((await me(theirs)).status).toBe(200);
  });

  it('answers that there is no such account', async () => {
    const auth = await asBoss();
    for (const path of ['/people/block', '/people/unblock', '/people/sign-out', '/people/password-reset', '/people/delete']) {
      expect((await post(path, { userId: randomUUID() }, auth)).status, path).toBe(404);
      expect((await post(path, { userId: 'nobody' }, auth)).status, path).toBe(404);
    }
  });

  it('blocks a person, which ends their sessions and their links and stops them signing in, until they are unblocked', async () => {
    const person = await teacher('blocked');
    const theirs = await bearer(person.email);
    await post('/password/recovery', { email: person.email });
    const link = codeIn(person.email);
    const auth = await asBoss();
    expect((await post('/people/block', { userId: person.userId }, auth)).status).toBe(200);
    expect((await me(theirs)).status).toBe(401);
    // told only to somebody who has the password; a guess is answered as it always was
    expect((await signIn(person.email)).body).toMatchObject({ reason: 'SIGN_IN_BLOCKED', detail: 'This account is blocked. Ask an administrator.' });
    expect((await post('/login', { email: person.email, password: 'not the password at all' })).body.reason).toBe('INVALID_CREDENTIALS');
    expect((await signIn(person.email)).status).toBe(401);
    expect((await post('/password/reset', { token: link, newPassword: PASSWORD })).status).toBe(400);
    expect((await post('/people/password-reset', { userId: person.userId }, auth)).body.reason).toBe('ACCOUNT_BLOCKED');
    // doing it twice changes nothing and records nothing
    expect((await post('/people/block', { userId: person.userId }, auth)).status).toBe(200);

    expect((await post('/people/unblock', { userId: person.userId }, auth)).status).toBe(200);
    expect((await post('/people/unblock', { userId: person.userId }, auth)).status).toBe(200);
    expect((await signIn(person.email)).status).toBe(200);
    // what was ended stays ended: unblocking is not signing them back in
    expect((await me(theirs)).status).toBe(401);
    const actions = (await database.pool.query<{ action: string }>(`SELECT action FROM platform.audit_record WHERE target_id = $1 AND action LIKE 'Account%' ORDER BY occurred_at`, [person.userId])).rows.map((row) => row.action);
    expect(actions).toEqual(['AccountBlocked', 'AccountUnblocked']);
  });

  it('signs a person out everywhere, and sends them a link to choose a new password that opens where they work', async () => {
    const person = await teacher('signed-out');
    const [one, two] = [await bearer(person.email), await bearer(person.email)];
    const auth = await asBoss();
    expect((await post('/people/sign-out', { userId: person.userId }, auth)).status).toBe(200);
    expect([(await me(one)).status, (await me(two)).status]).toEqual([401, 401]);

    expect((await post('/people/password-reset', { userId: person.userId }, auth)).body).toEqual({ sent: true });
    expect(mail.sent.filter((message) => message.to === person.email).at(-1)!.purpose).toBe('password_recovery');
    expect((await post('/password/reset', { token: codeIn(person.email), newPassword: PASSWORD })).status).toBe(200);

    const waiting = await invited('waiting', ['author'], await asBoss());
    expect((await post('/people/password-reset', { userId: waiting.userId }, await asBoss())).body.reason).toBe('INVITATION_OPEN');
  });

  it('will not let an administrator block or delete themselves, the last one there is', async () => {
    const auth = await asBoss();
    const block = await post('/people/block', { userId: boss.userId }, auth);
    const remove = await post('/people/delete', { userId: boss.userId, email: boss.email }, auth);
    expect([block.status, block.body.reason, remove.status, remove.body.reason]).toEqual([422, 'OWN_ACCOUNT', 422, 'OWN_ACCOUNT']);
    expect(await rowsNaming(boss.userId)).toContain('identity.app_user');
    expect((await me(auth)).status).toBe(200);
  });

  it('will not leave nobody who can administer, whoever asks', async () => {
    const other = await invited('admin-not-yet', ['admin'], await asBoss());
    const store = new PostgresAccountStore(database.pool, new PostgresAuditRecorder(database.pool));
    const entry = { principal: { kind: 'human' as const, id: other.userId, roleContext: ['admin'] }, action: 'x', targetContext: 'identity' as const, targetType: 'User', targetId: boss.userId, correlationId: 'c', occurredAt: clock() };
    expect(await store.block({ actorId: other.userId, userId: boss.userId, at: clock(), audit: entry })).toBe('last_admin');
    expect(await store.erase({ actorId: other.userId, userId: boss.userId, audit: entry })).toBe('last_admin');
    expect(await rowsNaming(boss.userId)).toContain('identity.app_user');
  });

  it('deletes a person only with their address typed, and keeps no address of theirs anywhere in the log', async () => {
    const person = await teacher('leaving');
    const theirs = await bearer(person.email);
    const auth = await asBoss();
    for (const email of [undefined, '', address('another')]) {
      expect((await post('/people/delete', { userId: person.userId, email }, auth)).body.reason).toBe('EMAIL_DOES_NOT_MATCH');
    }
    expect((await post('/people/delete', { userId: person.userId, email: ` ${person.email.toUpperCase()} ` }, auth)).status).toBe(200);
    expect((await me(theirs)).status).toBe(401);
    expect(await rowsNaming(person.userId)).toEqual([]);
    expect((await signIn(person.email)).status).toBe(401);

    // the same address, hashed under the deployment's key, still finds what was done
    const hashed = `address:${createHmac('sha256', COMPOSED_CONFIG.auditAddressKey).update(person.email).digest('hex')}`;
    const found = await database.pool.query<{ action: string; target_id: string }>('SELECT action, target_id FROM platform.audit_record WHERE justification = $1 ORDER BY occurred_at', [hashed]);
    expect([...new Set(found.rows.map((row) => row.action))].sort()).toEqual(['AccountDeleted', 'PersonInvited', 'SignedIn']);
    expect([...new Set(found.rows.map((row) => row.target_id))]).toEqual([person.userId]);
    // and no row anywhere holds an address
    const whole = await database.pool.query('SELECT 1 FROM platform.audit_record r WHERE to_jsonb(r)::text LIKE \'%@%\'');
    expect(whole.rowCount).toBe(0);
  });

  it('lets a student delete their own account with their password, and their practice goes with it while the count of what was handed out stays', async () => {
    const student = await signUp('student');
    const theirs = await bearer(student.email);
    await database.pool.query('INSERT INTO learning.bookmark (bookmark_id, learner_ref, item_id, created_at) VALUES ($1, $2, $3, now())', [randomUUID(), student.userId, randomUUID()]);
    const wrong = await post('/account/delete', { password: 'not the password at all' }, theirs);
    expect([wrong.status, wrong.body.reason]).toEqual([401, 'PASSWORD_WRONG']);
    expect((await post('/account/delete', {}, theirs)).status).toBe(401);
    const done = await post('/account/delete', { password: PASSWORD }, theirs);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(String(done.headers['set-cookie'])).toContain('qb_session=;');
    expect(await rowsNaming(student.userId)).toEqual([]);
    expect((await database.pool.query('SELECT 1 FROM learning.bookmark WHERE learner_ref = $1', [student.userId])).rowCount).toBe(0);
    expect((await signIn(student.email)).status).toBe(401);
  });

  it('will not let a member of staff delete themselves that way', async () => {
    const person = await teacher('self');
    const theirs = await bearer(person.email);
    // no student role, so the route is not theirs at all
    expect((await post('/account/delete', { password: PASSWORD }, theirs)).status).toBe(403);
    const both = await signUp('both');
    await database.pool.query(`UPDATE identity.app_user SET roles = ARRAY['learner', 'author'] WHERE user_id = $1`, [both.userId]);
    expect((await post('/account/delete', { password: PASSWORD }, await bearer(both.email))).body.reason).toBe('STAFF_ACCOUNT');
    expect(await rowsNaming(both.userId)).toContain('identity.app_user');
  });

  const housekeeping = () => unconfirmedAccountsJob({ pool: database.pool, clock: { now: clock }, identifiers: uuidFactory, audit: new PostgresAuditRecorder(database.pool), auditAddressKey: COMPOSED_CONFIG.auditAddressKey, mail, publicUrl: 'https://learn.example' });
  const reminders = (to: string) => mail.sent.filter((message) => message.to === to && /will be removed/u.test(message.subject));

  it('tells a student once, about the fifth day, that an unconfirmed account will be removed, and removes it on the seventh', async () => {
    const job = housekeeping();
    const spam = await signUp('spam', false);
    const late = await signUp('late', false);
    const real = await signUp('real');
    const waiting = await invited('not-yet', ['author'], await asBoss());
    ahead = 5 * DAY - 60_000;
    await job.run();
    expect(reminders(spam.email)).toHaveLength(0);
    ahead = 5 * DAY + 60_000;
    await job.run();
    await job.run();
    expect(reminders(spam.email)).toHaveLength(1);
    expect(reminders(spam.email)[0]!.body).toMatch(/removed in 2 days[\s\S]*https:\/\/learn\.example\/#verify=/u);
    expect(reminders(real.email)).toHaveLength(0);
    expect(reminders(waiting.email)).toHaveLength(0);
    // the link in the reminder is what keeps the account
    expect((await post('/email/verify', { token: codeIn(late.email) })).status).toBe(200);
    ahead = 7 * DAY - 60_000;
    await job.run();
    expect(await rowsNaming(spam.userId)).toContain('identity.app_user');
    ahead = 7 * DAY + 120_000;
    await job.run();
    expect(await rowsNaming(spam.userId)).toEqual([]);
    for (const kept of [late, real, waiting]) expect(await rowsNaming(kept.userId)).toContain('identity.app_user');
    const removed = await database.pool.query<{ principal_kind: string; justification: string }>(`SELECT principal_kind, justification FROM platform.audit_record WHERE action = 'UnconfirmedAccountRemoved' AND target_id = $1`, [spam.userId]);
    expect(removed.rows).toEqual([{ principal_kind: 'system', justification: expect.stringMatching(/^address:[0-9a-f]{64}$/u) }]);
    ahead = 0;
  });

  it('gives two days from the reminder to an account that was old before it could be sent, and removes a blocked one by its age', async () => {
    const job = housekeeping();
    const overdue = await signUp('overdue', false);
    const blocked = await signUp('blocked-unconfirmed', false);
    await database.pool.query('UPDATE identity.app_user SET disabled_at = now() WHERE user_id = $1', [blocked.userId]);
    ahead = 20 * DAY;
    await job.run();
    expect(reminders(overdue.email)).toHaveLength(1);
    expect(reminders(blocked.email)).toHaveLength(0);
    expect(await rowsNaming(blocked.userId)).toEqual([]);
    expect(await rowsNaming(overdue.userId)).toContain('identity.app_user');
    ahead = 22 * DAY - 60_000;
    await job.run();
    expect(await rowsNaming(overdue.userId)).toContain('identity.app_user');
    ahead = 22 * DAY + 60_000;
    await job.run();
    expect(await rowsNaming(overdue.userId)).toEqual([]);
    ahead = 0;
  });
});
