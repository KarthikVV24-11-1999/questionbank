import { createClient, type ApiClient } from '@questionbank/contracts/client';
import { diagnosticRunBody, practiceRunBody } from '@questionbank/contracts/practice-request';
import { attemptSchema, attemptWithLogSchema, createdAttemptSchema, ingestReportSchema, practiceAvailabilitySchema, resultSchema, signingKeySchema, slotCheckSchema, slotSolutionSchema, type AttemptDto, type PracticeAvailabilityDto, type ResultDto, type SlotCheckDto, type SlotSolutionDto } from './schemas.js';
import type { AttemptTransport } from '../session/ports.js';
import type { PackageResponse, SigningKey } from '../package/load.js';

/**
 * The learner app's whole conversation with the server, through the one typed client (F15). Nothing here calls `fetch`; the client
 * parses every JSON response through a schema, and keeps a package's bytes exactly as sent.
 */
export interface AssessmentApi extends AttemptTransport {
  createAttempt(formId: string, sessionRef: string, idempotencyKey: string): Promise<AttemptDto>;
  startAttempt(attemptId: string): Promise<AttemptDto>;
  /** A practice run about the given concepts (M7-58). The key makes a retried tap return the run it already made. */
  createPracticeAttempt(request: PracticeRequest, idempotencyKey: string): Promise<AttemptDto>;
  /** How many questions there are on each of up to a hundred topics, so that none is offered that cannot be given. */
  getPracticeAvailability(conceptIdentityIds: readonly string[]): Promise<PracticeAvailabilityDto>;
  /** The diagnostic (M8-32): the same practice-run route, with the breadth strategy and the learner's declared scope. */
  createDiagnosticAttempt(request: DiagnosticRequest, idempotencyKey: string): Promise<AttemptDto>;
  /** Checks one slot of a practice run, which makes its answer final: the word, the answer judged and the right answer (ADR-0066). Sending it again returns the same answer. */
  checkSlot(attemptId: string, slotId: string): Promise<SlotCheckDto>;
  /** The solution of a checked question, at the depth asked for (`full` may be refused with 402 where the plan does not hold it). A question not yet checked is 412; one with no solution is 404. */
  getSlotSolution(attemptId: string, slotId: string, depth: 'basic' | 'full'): Promise<SlotSolutionDto>;
  /** Adds questions to a practice run in progress (M8-33); the run's package changes, and the caller fetches the new one. */
  growPracticeAttempt(attemptId: string, count: number): Promise<AttemptDto>;
  getPackage(formId: string): Promise<PackageResponse>;
  /** The package of one practice run: the caller's own, signed (M8-23). */
  getPracticePackage(attemptId: string): Promise<PackageResponse>;
  getSigningKey(): Promise<SigningKey>;
}

export interface PracticeRequest {
  readonly examProfileVersionId: string;
  readonly conceptIdentityIds: readonly string[];
  readonly count: number;
  readonly again?: boolean;
}

export interface DiagnosticRequest {
  readonly examProfileVersionId: string;
  readonly count: number;
}

export function createAssessmentApi(client: ApiClient): AssessmentApi {
  const attempt = (id: string, suffix = '') => `/v1/assessment/attempts/${encodeURIComponent(id)}${suffix}`;
  return {
    createAttempt: async (formId, sessionRef, idempotencyKey) =>
      (await client.request({ method: 'POST', path: '/v1/assessment/attempts', body: { formId, sessionRef }, headers: { 'Idempotency-Key': idempotencyKey }, responseSchema: createdAttemptSchema })).attempt,
    createPracticeAttempt: async (request, idempotencyKey) =>
      (
        await client.request({
          method: 'POST',
          path: '/v1/assessment/practice-attempts',
          body: practiceRunBody({ examProfileVersionId: request.examProfileVersionId, conceptIdentityIds: request.conceptIdentityIds, count: request.count, ...(request.again === true ? { again: true } : {}) }),
          headers: { 'Idempotency-Key': idempotencyKey },
          responseSchema: createdAttemptSchema,
        })
      ).attempt,
    getPracticeAvailability: (conceptIdentityIds) =>
      client.request({ path: '/v1/assessment/practice-availability', query: { conceptIdentityIds: conceptIdentityIds.join(',') }, responseSchema: practiceAvailabilitySchema }),
    createDiagnosticAttempt: async (request, idempotencyKey) =>
      (
        await client.request({
          method: 'POST',
          path: '/v1/assessment/practice-attempts',
          body: diagnosticRunBody(request),
          headers: { 'Idempotency-Key': idempotencyKey },
          responseSchema: createdAttemptSchema,
        })
      ).attempt,
    checkSlot: (attemptId, slotId) => client.request({ method: 'POST', path: attempt(attemptId, `/slots/${encodeURIComponent(slotId)}/check`), responseSchema: slotCheckSchema }),
    getSlotSolution: (attemptId, slotId, depth) =>
      client.request({ path: attempt(attemptId, `/slots/${encodeURIComponent(slotId)}/solution`), query: { depth }, responseSchema: slotSolutionSchema }),
    growPracticeAttempt: (attemptId, count) => client.request({ method: 'POST', path: attempt(attemptId, '/practice-items'), body: { count }, responseSchema: attemptSchema }),
    startAttempt: (attemptId) => client.request({ method: 'POST', path: attempt(attemptId, '/start'), responseSchema: attemptSchema }),
    getAttempt: (attemptId) => client.request({ path: attempt(attemptId), responseSchema: attemptWithLogSchema }),
    sendEvents: async (attemptId, deviceRef, events) => {
      const report = await client.request({ method: 'POST', path: attempt(attemptId, '/events'), body: { deviceRef, events }, responseSchema: ingestReportSchema });
      return { acknowledged: report.acknowledged, rejected: report.results.filter((result) => result.outcome === 'rejected').map((result) => result.eventId) };
    },
    submit: (attemptId, reason, idempotencyKey) =>
      client.request({ method: 'POST', path: attempt(attemptId, '/submission'), body: { reason }, headers: { 'Idempotency-Key': idempotencyKey }, responseSchema: attemptSchema }),
    getResult: (attemptId): Promise<ResultDto> => client.request({ path: attempt(attemptId, '/result'), responseSchema: resultSchema }),
    getPackage: async (formId) => {
      const { bytes, headers } = await client.requestBytes({ path: `/v1/assessment/forms/${encodeURIComponent(formId)}/package` });
      return { bytes, signature: headers.get('x-package-signature'), digest: headers.get('x-package-digest'), keyId: headers.get('x-package-key-id') };
    },
    getPracticePackage: async (attemptId) => {
      const { bytes, headers } = await client.requestBytes({ path: `/v1/assessment/practice-attempts/${encodeURIComponent(attemptId)}/package` });
      return { bytes, signature: headers.get('x-package-signature'), digest: headers.get('x-package-digest'), keyId: headers.get('x-package-key-id') };
    },
    getSigningKey: async () => {
      const key = await client.request({ path: '/v1/assessment/package-signing-key', responseSchema: signingKeySchema });
      return { keyId: key.keyId, publicKey: key.publicKey };
    },
  };
}
