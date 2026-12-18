import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@questionbank/contracts/client';
import { diagnosticRunBody, practiceRunBody } from '@questionbank/contracts/practice-request';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createAssessmentApi } from './assessment-api.js';
import { attemptSchema, attemptWithLogSchema, ingestReportSchema, loggedEventSchema, signingKeySchema, slotCheckSchema } from './schemas.js';
import { attemptDto, attemptWithLogDto } from '../testing/fakes.js';

interface Call {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

function rig(respond: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const call = { url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body === undefined ? undefined : JSON.parse(init.body as string) };
    calls.push(call);
    return respond(call);
  }) as unknown as typeof fetch;
  const api = createAssessmentApi(createClient({ baseUrl: 'http://api.test', getToken: () => 'tok', fetchImpl, correlationId: () => 'corr' }));
  return { api, calls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the learner app\'s conversation with the server', () => {
  it('creates, starts and reads an attempt through the typed client, with the idempotency key as a header', async () => {
    const { api, calls } = rig(() => json({ attempt: attemptDto(), replayed: false }));
    expect((await api.createAttempt('f', 's', 'key-1')).attemptId).toBe('att-1');
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'http://api.test/v1/assessment/attempts', body: { formId: 'f', sessionRef: 's' } });
    expect(calls[0]!.headers['Idempotency-Key']).toBe('key-1');
    expect(calls[0]!.headers['Authorization']).toBe('Bearer tok');

    const second = rig((call) => json(call.method === 'GET' ? attemptWithLogDto() : attemptDto()));
    await second.api.startAttempt('a/b');
    await second.api.getAttempt('a/b');
    expect(second.calls.map((call) => `${call.method} ${call.url}`)).toEqual(['POST http://api.test/v1/assessment/attempts/a%2Fb/start', 'GET http://api.test/v1/assessment/attempts/a%2Fb']);
  });

  it('reads an attempt with its log, and refuses a reply that has none', async () => {
    const event = { eventId: 'e1', attemptId: 'a', slot: 's', sequence: 3, monotonicMs: 40, kind: 'select', answer: ['a', 2] };
    const withLog = rig(() => json(attemptWithLogDto({ events: [event as never] })));
    expect((await withLog.api.getAttempt('a')).events).toEqual([event]);
    const without = rig(() => json(attemptDto()));
    await expect(without.api.getAttempt('a')).rejects.toThrow('events');
  });

  it('makes a practice run with the body the one function builds and the tap\'s key, and reads a run that is of no form', async () => {
    const run = attemptDto({ attemptId: 'run-1', mode: 'practice', formId: null, sessionRef: null, shiftId: null, durationMs: null, windowClosesAt: null, state: 'created', slotCount: 10 });
    const { api, calls } = rig(() => json({ attempt: run, replayed: false }, 201));
    const made = await api.createPracticeAttempt({ examProfileVersionId: 'p', conceptIdentityIds: ['c1'], count: 10 }, 'page:c1');
    expect(made).toEqual(run);
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'http://api.test/v1/assessment/practice-attempts', body: practiceRunBody({ examProfileVersionId: 'p', conceptIdentityIds: ['c1'], count: 10 }) });
    expect(calls[0]!.headers['Idempotency-Key']).toBe('page:c1');
  });

  it('starts the diagnostic with the body the one function builds, on the practice-run route, under the tap\'s key', async () => {
    const run = attemptDto({ attemptId: 'run-1', mode: 'practice', formId: null, sessionRef: null, shiftId: null, durationMs: null, windowClosesAt: null, state: 'created', slotCount: 10 });
    const { api, calls } = rig(() => json({ attempt: run, replayed: false }, 201));
    expect(await api.createDiagnosticAttempt({ examProfileVersionId: 'p', count: 10 }, 'page:diagnostic')).toEqual(run);
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'http://api.test/v1/assessment/practice-attempts', body: diagnosticRunBody({ examProfileVersionId: 'p', count: 10 }) });
    expect(calls[0]!.headers['Idempotency-Key']).toBe('page:diagnostic');
  });

  it('checks one answer on the slot\'s own route and hands on the word, the answer judged and the right answer', async () => {
    const body = { attemptId: 'a/b', slotId: 's1', outcome: 'incorrect', answer: 'a', correct: { kind: 'options', optionIds: ['b'] } };
    const { api, calls } = rig(() => json(body));
    expect(await api.checkSlot('a/b', 's1')).toEqual(body);
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'http://api.test/v1/assessment/attempts/a%2Fb/slots/s1/check' });
  });

  it('reads the three shapes a right answer takes, and refuses one it does not know', async () => {
    const make = (correct: unknown) => rig(() => json({ attemptId: 'a', slotId: 's1', outcome: 'correct', answer: null, correct }));
    expect((await make({ kind: 'matches', matches: [{ left: 'A', right: '2' }] }).api.checkSlot('a', 's1')).correct).toEqual({ kind: 'matches', matches: [{ left: 'A', right: '2' }] });
    expect((await make({ kind: 'value', value: '9.8', unit: 'm/s^2' }).api.checkSlot('a', 's1')).correct).toEqual({ kind: 'value', value: '9.8', unit: 'm/s^2' });
    await expect(make({ kind: 'essay', text: 'x' }).api.checkSlot('a', 's1')).rejects.toThrow('schema validation');
  });

  it('refuses a word that is not one of the four, rather than show a guess', async () => {
    const { api } = rig(() => json({ attemptId: 'a', slotId: 's1', outcome: 'partially_right', answer: null, correct: { kind: 'options', optionIds: [] } }));
    await expect(api.checkSlot('a', 's1')).rejects.toThrow('schema validation');
  });

  it('adds questions to a run with the count, on the run\'s own route', async () => {
    const { api, calls } = rig(() => json(attemptDto({ slotCount: 8 })));
    expect((await api.growPracticeAttempt('run-1', 5)).slotCount).toBe(8);
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'http://api.test/v1/assessment/attempts/run-1/practice-items', body: { count: 5 } });
  });

  it('sends events and reports the acknowledged ids and only the rejected ones', async () => {
    const { api, calls } = rig(() =>
      json({ attemptId: 'a', state: 'in_progress', results: [{ eventId: 'e1', outcome: 'accepted' }, { eventId: 'e2', outcome: 'rejected', code: 'X' }, { eventId: 'e3', outcome: 'late' }], acknowledged: ['e1', 'e3'] }),
    );
    const outcome = await api.sendEvents('a', 'dev', [{ eventId: 'e1' } as never]);
    expect(outcome).toEqual({ acknowledged: ['e1', 'e3'], rejected: ['e2'] });
    expect(calls[0]).toMatchObject({ url: 'http://api.test/v1/assessment/attempts/a/events', body: { deviceRef: 'dev' } });
  });

  it('submits with a reason and a key, and reads the result', async () => {
    const { api, calls } = rig((call) => (call.url.endsWith('/result') ? json({ attemptId: 'a', status: 'pending' }) : json(attemptDto())));
    await api.submit('a', 'expiry', 'sub-1');
    expect(calls[0]).toMatchObject({ method: 'POST', body: { reason: 'expiry' } });
    expect(calls[0]!.headers['Idempotency-Key']).toBe('sub-1');
    expect(await api.getResult('a')).toEqual({ attemptId: 'a', status: 'pending' });
  });

  it('reads the package as bytes with its three headers, and the signing key', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const { api } = rig((call) =>
      call.url.endsWith('package-signing-key')
        ? json({ algorithm: 'Ed25519', keyId: 'k1', publicKey: 'pk' })
        : new Response(bytes, { status: 200, headers: { 'x-package-signature': 'sig', 'x-package-digest': 'dig', 'x-package-key-id': 'k1' } }),
    );
    const response = await api.getPackage('f/1');
    expect([...response.bytes]).toEqual([1, 2, 3]);
    expect(response).toMatchObject({ signature: 'sig', digest: 'dig', keyId: 'k1' });
    expect(await api.getSigningKey()).toEqual({ keyId: 'k1', publicKey: 'pk' });
  });

  it('reads a practice run\'s package from the run\'s own route, as bytes with its three headers', async () => {
    const { api, calls } = rig(() => new Response(new Uint8Array([4, 5]), { status: 200, headers: { 'x-package-signature': 'sig', 'x-package-digest': 'dig', 'x-package-key-id': 'k1' } }));
    const response = await api.getPracticePackage('run/1');
    expect(calls[0]).toMatchObject({ method: 'GET' });
    expect(calls[0]!.url).toBe('http://api.test/v1/assessment/practice-attempts/run%2F1/package');
    expect([...response.bytes]).toEqual([4, 5]);
    expect(response).toMatchObject({ signature: 'sig', digest: 'dig', keyId: 'k1' });
  });

  it('gives null for a header the server did not send, so the package is refused downstream rather than guessed at', async () => {
    const { api } = rig(() => new Response(new Uint8Array([1])));
    expect(await api.getPackage('f')).toMatchObject({ signature: null, digest: null, keyId: null });
  });
});

describe('the mirrored schemas are held to the document', () => {
  const doc = parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packages/contracts/openapi/assessment.yaml'), 'utf8')) as {
    components: { schemas: Record<string, { required?: string[]; properties: Record<string, unknown> }> };
  };
  const keysOf = (schema: { shape: Record<string, unknown> }) => Object.keys(schema.shape).sort();

  it('Attempt: every field the server requires is one the client reads, and the client reads no other', () => {
    const attempt = doc.components.schemas['Attempt']!;
    expect([...(attempt.required ?? [])].sort()).toEqual(keysOf(attemptSchema));
  });

  it('SlotCheck: the document\'s check carries the fields the client reads, and the right answer in the three shapes the client knows', () => {
    const check = doc.components.schemas['SlotCheck'] as unknown as { required: string[]; properties: Record<string, { oneOf?: { properties: { kind: { enum: string[] } } }[] }> };
    expect([...check.required].sort()).toEqual(keysOf(slotCheckSchema));
    expect(Object.keys(check.properties).sort()).toEqual(keysOf(slotCheckSchema));
    expect(check.properties['correct']!.oneOf!.map((shape) => shape.properties.kind.enum[0]).sort()).toEqual(['matches', 'options', 'value']);
  });

  it('AttemptWithLog: the document\'s event carries the fields the client reads, the answer alone optional', () => {
    const log = doc.components.schemas['AttemptWithLog'] as unknown as { allOf: [unknown, { required: string[]; properties: { events: { items: { required: string[]; properties: Record<string, unknown> } } } }] };
    expect([...log.allOf[1].required].sort()).toEqual(['checkedSlotIds', 'events']);
    const item = log.allOf[1].properties.events.items;
    expect(Object.keys(item.properties).sort()).toEqual(keysOf(loggedEventSchema));
    expect([...item.required].sort()).toEqual(keysOf(loggedEventSchema).filter((key) => key !== 'answer'));
    expect(keysOf(attemptWithLogSchema)).toEqual([...keysOf(attemptSchema), 'checkedSlotIds', 'events'].sort());
  });

  it('IngestReport and the signing key carry the fields the client reads', () => {
    for (const field of keysOf(ingestReportSchema)) expect(Object.keys(doc.components.schemas['IngestReport']!.properties)).toContain(field);
    for (const field of keysOf(signingKeySchema)) expect(Object.keys(doc.components.schemas['PackageSigningKey']!.properties)).toContain(field);
  });
});
