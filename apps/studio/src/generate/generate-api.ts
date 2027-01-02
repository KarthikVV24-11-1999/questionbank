import { z } from 'zod';
import { ApiProblemError, type ApiClient } from '@questionbank/contracts/client';

/** What the Generate screen and the reviewer's note about a generated question ask of the server. Every refusal is turned into a sentence here. */
const Check = z.object({ check: z.string(), outcome: z.enum(['pass', 'fail']), blocking: z.boolean(), detail: z.string().optional() });
const Overview = z.object({
  switchedOn: z.boolean(),
  evaluated: z.boolean(),
  month: z.string(),
  limitDollars: z.number().optional(),
  usedDollars: z.number(),
  heldDollars: z.number(),
  dollarsPerQuestion: z.number(),
  headroomDollars: z.number(),
  pricesTakenOn: z.string(),
});
const Run = z.object({
  runId: z.string(),
  topic: z.string(),
  itemType: z.string(),
  difficulty: z.string(),
  count: z.number().int(),
  status: z.enum(['working', 'ready', 'failed']),
  reason: z.string().optional(),
  waiting: z.number().int(),
  requestedAt: z.string(),
});
const Question = z.object({
  candidateId: z.string(),
  standing: z.enum(['checking', 'waiting', 'stopped', 'accepted', 'rejected']),
  itemType: z.string(),
  body: z.record(z.string(), z.unknown()),
  checks: z.array(Check),
  rejectionReason: z.string().optional(),
  contentItemId: z.string().optional(),
});
const RunDetail = Run.extend({ questions: z.array(Question) });
const Origin = z.object({ writtenBy: z.object({ model: z.string(), checks: z.array(Check) }).optional() });

export type CheckResult = z.infer<typeof Check>;
export type Overview = z.infer<typeof Overview>;
export type Run = z.infer<typeof Run>;
export type GeneratedQuestion = z.infer<typeof Question>;
export type RunDetail = z.infer<typeof RunDetail>;
export type WrittenBy = NonNullable<z.infer<typeof Origin>['writtenBy']>;

export interface Ask {
  readonly taxonomyVersionId: string;
  readonly conceptIdentityId: string;
  readonly itemType: 'SINGLE_CORRECT_MCQ' | 'NUMERIC';
  readonly difficulty: string;
  readonly count: number;
}

export interface GenerateApi {
  overview(): Promise<Overview>;
  setLimit(dollars: number): Promise<void>;
  request(ask: Ask): Promise<void>;
  runs(): Promise<readonly Run[]>;
  run(runId: string): Promise<RunDetail>;
  accept(candidateId: string): Promise<void>;
  reject(candidateId: string, reason: string): Promise<void>;
}

const BY_REASON: Readonly<Record<string, string>> = Object.freeze({
  GENERATION_NOT_SWITCHED_ON: 'AI questions are not switched on for this site.',
  BUDGET_NOT_DECLARED: 'Set this month’s limit first.',
  RUN_EXCEEDS_BUDGET: 'This would pass this month’s limit. Ask for fewer questions, or raise the limit.',
  LIMIT_INVALID: 'Enter a limit from 1 to 100000 dollars.',
  SOLUTION_DISAGREES_WITH_KEY: 'The solution gives a different final answer from the one marked right, so it cannot be sent to review.',
  PROPOSAL_FIELD_MISSING: 'Part of this question is missing, so it cannot be sent to review.',
  CONTENT_AUTHORING_FAILED: 'The question could not be saved. Try again in a moment.',
});

export function said(error: unknown): Error {
  if (error instanceof ApiProblemError) {
    const { status, reason } = error.problem;
    if (reason !== undefined && reason in BY_REASON) return new Error(BY_REASON[reason]);
    // a version that has not passed the evaluation is refused where a run is admitted
    if (status === 422) return new Error('That could not be done. The model may not have passed its evaluation yet.');
    if (status === 401) return new Error('You have been signed out. Sign in again and nothing is lost.');
    if (status === 403) return new Error('You are not allowed to do that.');
    if (status === 404) return new Error('That is no longer there. Reload the page.');
    if (status === 409 || status === 412) return new Error('It has already been decided. Reload the page.');
    if (status === 429) return new Error('Too many tries. Wait a minute, then try again.');
    if (status === 503) return new Error('The service is busy. Try again in a moment.');
    if (status === 400) return new Error('That could not be done. Check what you entered.');
  }
  return new Error('The Studio could not reach the service. Check your connection and try again.');
}

const Done = z.object({}).passthrough();

export function createGenerateApi(client: ApiClient): GenerateApi {
  const call = <T>(options: Parameters<ApiClient['request']>[0] & { responseSchema: z.ZodType<T> }): Promise<T> => client.request(options).then((value) => value as T, (error: unknown) => Promise.reject(said(error)));
  const change = (method: 'POST' | 'PUT', path: string, body: object = {}): Promise<void> => call({ method, path: `/v1/authoring/${path}`, body, responseSchema: Done }).then(() => undefined);
  return {
    overview: () => call({ path: '/v1/authoring/generation', responseSchema: Overview }),
    setLimit: (dollars) => change('PUT', 'generation/limit', { dollars }),
    request: (ask) => change('POST', 'generation-requests', ask),
    runs: () => call({ path: '/v1/authoring/generation-runs', responseSchema: z.object({ runs: z.array(Run) }) }).then((answer) => answer.runs),
    run: (runId) => call({ path: `/v1/authoring/generation-runs/${runId}`, responseSchema: RunDetail }),
    accept: (candidateId) => change('POST', `generation-candidates/${candidateId}/acceptance`),
    reject: (candidateId, reason) => change('POST', `generation-candidates/${candidateId}/rejection`, { reason }),
  };
}

/** Whether a model wrote a question and what the checks said of it; nothing when it cannot be told, so that reviewing never waits on it. */
export function originOf(client: ApiClient, itemId: string): Promise<WrittenBy | undefined> {
  return client.request({ path: `/v1/authoring/generated-questions/${itemId}`, responseSchema: Origin }).then(
    (answer) => (answer as z.infer<typeof Origin>).writtenBy,
    () => undefined,
  );
}
