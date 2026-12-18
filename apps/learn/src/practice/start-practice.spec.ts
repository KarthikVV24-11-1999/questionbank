import { ApiProblemError } from '@questionbank/contracts/client';
import { describe, expect, it } from 'vitest';
import { attemptDto, FakeApi } from '../testing/fakes.js';
import { PROFILE, concept } from '../testing/learning-fixtures.js';
import { DIAGNOSTIC_LENGTH, NothingToGive, PRACTICE_RUN_SIZE, startDiagnosticOn, startPracticeOn } from './start-practice.js';

const nothing = () => new ApiProblemError({ type: 'about:blank', title: 'Precondition failed', status: 412, detail: 'no published item matches what was asked for', code: 'PreconditionFailed', retryable: false, correlationId: 'c', reason: 'NO_ITEMS_MATCH' } as never);
const api = () => new FakeApi({} as never, new Error('no key'));

describe('the one tap (M7-58)', () => {
  it('makes a run about the one concept under the profile, with the tap\'s key, and starts it', async () => {
    const server = api();
    const started = await startPracticeOn(server, { examProfileVersionId: PROFILE, conceptIdentityId: concept(1), idempotencyKey: 'page:c1' });
    expect(server.practiceRequests).toEqual([{ request: { examProfileVersionId: PROFILE, conceptIdentityIds: [concept(1)], count: PRACTICE_RUN_SIZE }, key: 'page:c1' }]);
    expect(server.calls).toEqual(['createPracticeAttempt', 'startAttempt']);
    expect(started).toEqual(attemptDto());
  });

  it('starts the run it made and no other', async () => {
    const server = api();
    const started: string[] = [];
    server.startAttempt = (async (attemptId: string) => (started.push(attemptId), attemptDto())) as never;
    await startPracticeOn(server, { examProfileVersionId: PROFILE, conceptIdentityId: concept(1), idempotencyKey: 'k' });
    expect(started).toEqual(['run-1']);
  });

  it('starts nothing when the run could not be made, and says why by letting the failure through', async () => {
    const server = api();
    server.createPracticeAttempt = async () => {
      throw new Error('NO_ITEMS_MATCH');
    };
    await expect(startPracticeOn(server, { examProfileVersionId: PROFILE, conceptIdentityId: concept(1), idempotencyKey: 'k' })).rejects.toThrow('NO_ITEMS_MATCH');
    expect(server.calls).toEqual([]);
  });

  it('sends the same key on a second try, so a tap retried after the create made it makes no second run', async () => {
    const server = api();
    server.startAttempt = async () => {
      throw new TypeError('Failed to fetch');
    };
    const tap = () => startPracticeOn(server, { examProfileVersionId: PROFILE, conceptIdentityId: concept(1), idempotencyKey: 'page:c1' });
    await expect(tap()).rejects.toThrow('Failed to fetch');
    await expect(tap()).rejects.toThrow('Failed to fetch');
    expect(server.practiceRequests.map((sent) => sent.key)).toEqual(['page:c1', 'page:c1']);
  });
});

describe('the diagnostic (M8-32)', () => {
  it('makes a short run of the fixed length under the profile, with the tap\'s key, and starts it', async () => {
    const server = api();
    await startDiagnosticOn(server, { examProfileVersionId: PROFILE, idempotencyKey: 'page:diagnostic' });
    expect(server.diagnosticRequests).toEqual([{ request: { examProfileVersionId: PROFILE, count: DIAGNOSTIC_LENGTH }, key: 'page:diagnostic' }]);
    expect(server.calls).toEqual(['createDiagnosticAttempt', 'startAttempt']);
    expect(DIAGNOSTIC_LENGTH).toBe(10);
  });

  it('starts nothing when the run could not be made', async () => {
    const server = api();
    server.createDiagnosticAttempt = async () => {
      throw new Error('NO_ITEMS_MATCH');
    };
    await expect(startDiagnosticOn(server, { examProfileVersionId: PROFILE, idempotencyKey: 'k' })).rejects.toThrow('NO_ITEMS_MATCH');
    expect(server.calls).toEqual([]);
  });

  it('falls to the next topic, in the order it was given, when the first has no question left, and starts that run', async () => {
    const server = api();
    const asked: string[] = [];
    const make = server.createPracticeAttempt.bind(server);
    server.createPracticeAttempt = async (request, key) => {
      asked.push(request.conceptIdentityIds[0] as string);
      if (request.conceptIdentityIds[0] !== concept(3)) throw nothing();
      return make(request, key);
    };
    await startPracticeOn(server, { examProfileVersionId: PROFILE, conceptIdentityId: concept(1), idempotencyKey: 'page:c1', then: [concept(2), concept(3), concept(4)] });
    expect(asked).toEqual([concept(1), concept(2), concept(3)]);
    expect(server.calls).toEqual(['createPracticeAttempt', 'startAttempt']);
  });

  it('says in the learner\'s words that everything is answered when no topic has a question, and never the server\'s', async () => {
    const server = api();
    server.createPracticeAttempt = async () => {
      throw nothing();
    };
    const failure = await startPracticeOn(server, { examProfileVersionId: PROFILE, conceptIdentityId: concept(1), idempotencyKey: 'k', then: [concept(2)] }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NothingToGive);
    expect((failure as Error).message).toBe('You have answered everything we have on this for now. Try it again in a few days.');
    expect((failure as Error).message).not.toMatch(/published|asked for|NO_ITEMS/u);
  });

  it('does not fall through on a failure that is not "nothing to give", a refusal or a lost connection', async () => {
    const server = api();
    const asked: string[] = [];
    server.createPracticeAttempt = async (request) => {
      asked.push(request.conceptIdentityIds[0] as string);
      throw new TypeError('Failed to fetch');
    };
    await expect(startPracticeOn(server, { examProfileVersionId: PROFILE, conceptIdentityId: concept(1), idempotencyKey: 'k', then: [concept(2)] })).rejects.toThrow('Failed to fetch');
    expect(asked).toEqual([concept(1)]);
  });
});
