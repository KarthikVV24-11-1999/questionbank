import { ApiProblemError, type ApiClient, type RequestOptions } from '@questionbank/contracts/client';
import type { Me, Person } from '@questionbank/contracts/staff-identity';
import { PasswordNeeded, type StaffApi } from '../session/staff-api.js';

/** A problem the server could answer with, as the typed client throws it. */
export const problem = (status: number, reason?: string): ApiProblemError =>
  new ApiProblemError({ type: 'about:blank', title: 'x', status, detail: 'SQL and other things a person must never read', code: 'X', retryable: false, correlationId: 'c', ...(reason === undefined ? {} : { reason }) } as never);

/** An `ApiClient` that answers each call from a function, and keeps what it was asked. */
export function clientAnswering(answer: (options: RequestOptions<unknown>) => unknown) {
  const asked: Array<RequestOptions<unknown>> = [];
  const client = {
    request: async (options: RequestOptions<unknown>) => {
      asked.push(options);
      return options.responseSchema.parse(await Promise.resolve(answer(options)));
    },
    requestBytes: async () => {
      throw new Error('not used');
    },
  } as unknown as ApiClient;
  return { client, asked };
}

export const ME = (roles: readonly string[], userId = 'u-me'): Me => ({ userId, roles: [...roles] });
export const PERSON = (email: string, roles: readonly string[], userId = `u-${email}`, subjects: readonly string[] = []): Person => ({ userId, email, roles: [...roles], subjects: [...subjects], disabled: false });

/** A `StaffApi` that holds its state in memory, for the screens. */
export function memoryStaff(options: { me?: Me | null; people?: readonly Person[]; password?: string; needsStepUp?: boolean } = {}) {
  const calls: string[] = [];
  const state = { me: options.me === undefined ? null : options.me, people: [...(options.people ?? [])], steppedUp: options.needsStepUp !== true };
  const api: StaffApi = {
    me: async () => (calls.push('me'), state.me),
    signIn: async (email, password) => {
      calls.push(`signIn ${email}`);
      if (password !== (options.password ?? 'right')) throw new Error('That email and password do not match.');
      state.me = state.me ?? ME(['author']);
    },
    signOut: async () => (calls.push('signOut'), void (state.me = null)),
    requestRecovery: async (email) => void calls.push(`requestRecovery ${email}`),
    resetPassword: async (code, password) => void calls.push(`resetPassword ${code} ${password}`),
    stepUp: async (password) => {
      calls.push('stepUp');
      if (password !== (options.password ?? 'right')) throw new Error('That password is not right.');
      state.steppedUp = true;
    },
    people: async () => (calls.push('people'), state.people),
    assign: async (email, role) => {
      calls.push(`assign ${email} ${role}`);
      if (!state.steppedUp) throw new PasswordNeeded();
      state.people = state.people.map((person) => (person.email === email ? { ...person, roles: [...person.roles, role] } : person));
    },
    remove: async (email, role) => {
      calls.push(`remove ${email} ${role}`);
      if (!state.steppedUp) throw new PasswordNeeded();
      state.people = state.people.map((person) => (person.email === email ? { ...person, roles: person.roles.filter((held) => held !== role) } : person));
    },
    assignSubject: async (email, subject) => {
      calls.push(`assignSubject ${email} ${subject}`);
      if (!state.steppedUp) throw new PasswordNeeded();
      state.people = state.people.map((person) => (person.email === email ? { ...person, subjects: [...new Set([...(person.subjects ?? []), subject])] } : person));
    },
    removeSubject: async (email, subject) => {
      calls.push(`removeSubject ${email} ${subject}`);
      if (!state.steppedUp) throw new PasswordNeeded();
      state.people = state.people.map((person) => (person.email === email ? { ...person, subjects: (person.subjects ?? []).filter((held) => held !== subject) } : person));
    },
  };
  return { api, calls, state };
}
