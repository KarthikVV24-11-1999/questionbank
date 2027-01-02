import { ApiProblemError, type ApiClient } from '@questionbank/contracts/client';
import { AcceptedSchema, AnsweredSchema, ChangesSchema, DoneSchema, InvitedSchema, MeSchema, PeopleSchema, type AccountChange, type Me, type Person } from '@questionbank/contracts/staff-identity';

/**
 * What the Studio does with the session. It signs in through the routes the learner app signs in through, and the session is the same cookie: this code never sees a
 * token and keeps none, so there is nothing in `localStorage` to read, forge or leave behind. Every refusal is turned into a sentence here, once, so no screen shows a code.
 */
export interface StaffApi {
  /** Who is signed in, or `null` for nobody. A lost connection is an error, not "nobody": the page must not show a sign-in form to someone who is signed in. */
  me(): Promise<Me | null>;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  /** Asks for a link to choose a new password to be sent. Says nothing of whether the address has an account. */
  requestRecovery(email: string): Promise<void>;
  /** Chooses a new password with the code a message carried. */
  resetPassword(code: string, newPassword: string): Promise<void>;
  /** Typing the password again: for ten minutes the session may publish, approve and change roles (ADR-0067). */
  stepUp(password: string): Promise<void>;
  /** Makes an account for a member of staff and sends them a link. `sent` is false when the account was made and the message did not go. */
  invite(email: string, roles: readonly string[], subjects: readonly string[]): Promise<{ readonly sent: boolean }>;
  inviteAgain(userId: string): Promise<{ readonly sent: boolean }>;
  /** The address an invitation's link is for. */
  invitation(code: string): Promise<{ readonly email: string }>;
  /** Chooses the first password with the code an invitation carried, and answers with the address it was for. */
  acceptInvitation(code: string, newPassword: string): Promise<{ readonly email: string }>;
  people(): Promise<readonly Person[]>;
  /** Who gave or removed what, newest first. */
  changes(): Promise<readonly AccountChange[]>;
  assign(email: string, role: string): Promise<void>;
  remove(email: string, role: string): Promise<void>;
  /** A subject a person writes or reviews in, given or taken away, behind the same password step as a role. */
  block(userId: string): Promise<void>;
  unblock(userId: string): Promise<void>;
  signOutPerson(userId: string): Promise<void>;
  sendPasswordReset(userId: string): Promise<{ readonly sent: boolean }>;
  /** `email` is what the administrator typed to confirm, and the server holds them to it. */
  deletePerson(userId: string, email: string): Promise<void>;
  assignSubject(email: string, subject: string): Promise<void>;
  removeSubject(email: string, subject: string): Promise<void>;
}

/** Said when a change needs the password again, so the page can ask for it and then ask again. */
export class PasswordNeeded extends Error {
  constructor() {
    super('Type your password to go on.');
    this.name = 'PasswordNeeded';
  }
}

const REASONS: Readonly<Record<string, string>> = Object.freeze({
  PASSWORD_WRONG: 'That password is not right.',
  TOKEN_INVALID: 'That link has been used or is out of date. Ask for a new one.',
  PASSWORD_TOO_SHORT: 'Use at least 12 characters.',
  PASSWORD_BREACHED: 'That password is too well known. Choose another.',
  USER_NOT_FOUND: 'There is no one with that address.',
  OWN_ROLES: 'Another administrator takes a role or a subject from your own account.',
  LAST_ROLE: 'A person must keep at least one role.',
  LAST_ADMIN: 'The last administrator cannot be removed.',
  ROLE_NOT_ASSIGNABLE: 'That is not a role a person can hold.',
  SUBJECT_NOT_KNOWN: 'That is not a subject there are questions in.',
  ACCOUNT_EXISTS: 'That address already has an account. Change their roles on their row instead.',
  INVITATION_TAKEN: 'That person has already chosen a password.',
  ACCOUNT_BLOCKED: 'That account is blocked.',
  SIGN_IN_BLOCKED: 'Your account is blocked. Ask an administrator.',
  OWN_ACCOUNT: 'Another administrator does that to your account.',
  EMAIL_DOES_NOT_MATCH: 'That is not the address of this account.',
  INVITATION_OPEN: 'That person has not chosen a password yet. Send the invitation again instead.',
});

function said(error: unknown): Error {
  if (error instanceof ApiProblemError) {
    const { status, reason } = error.problem;
    if (reason === 'STEP_UP_REQUIRED') return new PasswordNeeded();
    if (status === 429) return new Error('Too many tries. Wait a minute, then try again.');
    if (status === 503) return new Error('The service is busy. Try again in a moment.');
    if (reason !== undefined && reason in REASONS) return new Error(REASONS[reason]);
    if (status === 403) return new Error('You are not allowed to do that.');
    if (status === 401) return new Error('That email and password do not match.');
    if (status === 422 || status === 400) return new Error('That could not be done. Check what you typed.');
  }
  return new Error('The Studio could not reach the service. Check your connection and try again.');
}

export function createStaffApi(client: ApiClient): StaffApi {
  const post = (path: string, body: object = {}): Promise<void> => client.request({ method: 'POST', path: `/v1/identity${path}`, body, responseSchema: AnsweredSchema }).then(() => undefined, (error: unknown) => Promise.reject(said(error)));
  const invitations = <T>(path: string, body: object, responseSchema: { parse(value: unknown): T }): Promise<T> => client.request({ method: 'POST', path: `/v1/identity/invitations${path}`, body, responseSchema: responseSchema as never }).then((answer) => answer as T, (error: unknown) => Promise.reject(said(error)));
  const account = <T>(action: string, body: object, responseSchema: { parse(value: unknown): T }): Promise<T> => client.request({ method: 'POST', path: `/v1/identity/people/${action}`, body, responseSchema: responseSchema as never }).then((answer) => answer as T, (error: unknown) => Promise.reject(said(error)));
  const done = (action: string, body: object): Promise<void> => account(action, body, DoneSchema).then(() => undefined);
  return {
    block: (userId) => done('block', { userId }),
    unblock: (userId) => done('unblock', { userId }),
    signOutPerson: (userId) => done('sign-out', { userId }),
    sendPasswordReset: (userId) => account('password-reset', { userId }, InvitedSchema),
    deletePerson: (userId, email) => done('delete', { userId, email }),
    invite: (email, roles, subjects) => invitations('', { email, roles, subjects }, InvitedSchema),
    inviteAgain: (userId) => invitations('/again', { userId }, InvitedSchema),
    invitation: (token) => invitations('/show', { token }, AcceptedSchema),
    acceptInvitation: (token, newPassword) => invitations('/accept', { token, newPassword }, AcceptedSchema),
    async me() {
      try {
        return await client.request({ path: '/v1/identity/me', responseSchema: MeSchema });
      } catch (error) {
        if (error instanceof ApiProblemError && error.problem.status === 401) return null;
        throw said(error);
      }
    },
    signIn: (email, password) => post('/login', { email, password }),
    signOut: () => post('/logout'),
    requestRecovery: (email) => post('/password/recovery', { email, from: 'studio' }),
    resetPassword: (token, newPassword) => post('/password/reset', { token, newPassword }),
    stepUp: (password) => post('/step-up', { password }),
    changes: () => client.request({ path: '/v1/identity/people/changes', responseSchema: ChangesSchema }).then((answer) => answer.changes, (error: unknown) => Promise.reject(said(error))),
    people: () => client.request({ path: '/v1/identity/people', responseSchema: PeopleSchema }).then((answer) => answer.people, (error: unknown) => Promise.reject(said(error))),
    assign: (email, role) => post('/roles/assign', { email, role }),
    remove: (email, role) => post('/roles/remove', { email, role }),
    assignSubject: (email, subject) => post('/subjects/assign', { email, subject }),
    removeSubject: (email, subject) => post('/subjects/remove', { email, subject }),
  };
}
