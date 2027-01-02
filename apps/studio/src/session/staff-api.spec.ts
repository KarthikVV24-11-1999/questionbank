import { describe, expect, it } from 'vitest';
import { clientAnswering, problem } from '../testing/staff-fakes.js';
import { createStaffApi, PasswordNeeded } from './staff-api.js';

describe('the Studio\'s session calls', () => {
  it('signs in and out on the routes the learner app uses, with nothing but the person\'s own words in the body', async () => {
    const { client, asked } = clientAnswering(() => ({}));
    const api = createStaffApi(client);
    await api.signIn('a@example.com', 'a long password');
    await api.signOut();
    await api.stepUp('a long password');
    expect(asked.map((call) => [call.method, call.path, call.body])).toEqual([
      ['POST', '/v1/identity/login', { email: 'a@example.com', password: 'a long password' }],
      ['POST', '/v1/identity/logout', {}],
      ['POST', '/v1/identity/step-up', { password: 'a long password' }],
    ]);
  });

  it('reads who is signed in from the server, and nobody for a 401, and fails on anything else rather than showing a sign-in form to someone signed in', async () => {
    expect(await createStaffApi(clientAnswering(() => ({ userId: 'u1', roles: ['admin'] })).client).me()).toEqual({ userId: 'u1', roles: ['admin'] });
    const out = clientAnswering(() => {
      throw problem(401);
    });
    expect(await createStaffApi(out.client).me()).toBeNull();
    const down = clientAnswering(() => {
      throw new TypeError('Failed to fetch');
    });
    await expect(createStaffApi(down.client).me()).rejects.toThrow('could not reach the service');
  });

  it('turns every refusal into a sentence, and never lets the server\'s wording or a code reach a screen', async () => {
    const cases: Array<[unknown, RegExp | typeof PasswordNeeded]> = [
      [problem(403, 'STEP_UP_REQUIRED'), PasswordNeeded],
      [problem(401, 'PASSWORD_WRONG'), /password is not right/u],
      [problem(401, 'SIGN_IN_BLOCKED'), /is blocked\. Ask an administrator/u],
      [problem(401), /do not match/u],
      [problem(429), /Too many tries/u],
      [problem(503), /busy/u],
      [problem(404, 'USER_NOT_FOUND'), /no one with that address/u],
      [problem(422, 'OWN_ROLES'), /Another administrator/u],
      [problem(422, 'LAST_ADMIN'), /last administrator/u],
      [problem(403), /not allowed/u],
      [problem(422), /could not be done/u],
      [new TypeError('boom'), /could not reach/u],
    ];
    for (const [thrown, expected] of cases) {
      const api = createStaffApi(clientAnswering(() => { throw thrown; }).client);
      const failure = (await api.assign('a@example.com', 'author').then(() => new Error('no failure'), (error: unknown) => error)) as Error;
      if (typeof expected === 'function') expect(failure).toBeInstanceOf(expected);
      else expect(failure.message).toMatch(expected);
      expect(failure.message).not.toMatch(/SQL|STEP_UP|PASSWORD_WRONG|OWN_ROLES|LAST_ADMIN|USER_NOT_FOUND/u);
    }
  });

  it('lists the people and changes roles on the identity routes', async () => {
    const { client, asked } = clientAnswering((options) => (options.path.endsWith('/people') ? { people: [{ userId: 'u', email: 'a@example.com', roles: ['author'], disabled: false, invited: false, confirmed: true, lastSignedInAt: null }] } : {}));
    const api = createStaffApi(client);
    expect(await api.people()).toEqual([{ userId: 'u', email: 'a@example.com', roles: ['author'], disabled: false, invited: false, confirmed: true, lastSignedInAt: null }]);
    await expect(createStaffApi(clientAnswering(() => ({ changes: [{ at: 'now', action: 'PersonInvited', value: null, by: null, bySystem: false, person: null }] })).client).changes()).resolves.toHaveLength(1);
    await api.assign('a@example.com', 'reviewer');
    await api.remove('a@example.com', 'author');
    expect(asked.map((call) => `${call.method ?? 'GET'} ${call.path}`)).toEqual(['GET /v1/identity/people', 'POST /v1/identity/roles/assign', 'POST /v1/identity/roles/remove']);
  });

  it('holds no token: nothing here reads storage, and the entry point reads none either', async () => {
    const { readFileSync } = await import('node:fs');
    for (const file of ['src/session/staff-api.ts', 'src/session/Access.tsx', 'src/people/People.tsx', 'src/main.tsx']) {
      // code, not what a comment says about it
      const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
      expect(source, file).not.toMatch(/localStorage|sessionStorage|readDevToken|decodeSubject|qb-dev-token|atob\(/u);
    }
  });
});

describe('the calls an invitation makes', () => {
  it('sends each to its own route, and turns a refusal into a sentence', async () => {
    const { client, asked } = clientAnswering((options) => (options.path.endsWith('/accept') ? { email: 'new@school.test' } : { sent: true }));
    const api = createStaffApi(client);
    expect(await api.invite('new@school.test', ['author'], ['physics'])).toEqual({ sent: true });
    expect(await api.inviteAgain('u-1')).toEqual({ sent: true });
    expect(await api.acceptInvitation('code', 'a long new password')).toEqual({ email: 'new@school.test' });
    expect(asked.map((one) => [one.path, one.body])).toEqual([
      ['/v1/identity/invitations', { email: 'new@school.test', roles: ['author'], subjects: ['physics'] }],
      ['/v1/identity/invitations/again', { userId: 'u-1' }],
      ['/v1/identity/invitations/accept', { token: 'code', newPassword: 'a long new password' }],
    ]);
    const refusing = createStaffApi(clientAnswering(() => Promise.reject(problem(409, 'ACCOUNT_EXISTS'))).client);
    await expect(refusing.invite('a@b.test', ['author'], [])).rejects.toThrow('That address already has an account.');
  });

  it('sends what is done to a whole account to its own route', async () => {
    const { client, asked } = clientAnswering((options) => (options.path.endsWith('/password-reset') ? { sent: false } : { done: true }));
    const api = createStaffApi(client);
    await api.block('u-1');
    await api.unblock('u-1');
    await api.signOutPerson('u-1');
    expect(await api.sendPasswordReset('u-1')).toEqual({ sent: false });
    await api.deletePerson('u-1', 'a@b.test');
    expect(asked.map((one) => [one.method, one.path, one.body])).toEqual([
      ['POST', '/v1/identity/people/block', { userId: 'u-1' }],
      ['POST', '/v1/identity/people/unblock', { userId: 'u-1' }],
      ['POST', '/v1/identity/people/sign-out', { userId: 'u-1' }],
      ['POST', '/v1/identity/people/password-reset', { userId: 'u-1' }],
      ['POST', '/v1/identity/people/delete', { userId: 'u-1', email: 'a@b.test' }],
    ]);
  });
});
