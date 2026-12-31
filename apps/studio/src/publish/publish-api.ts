import { z } from 'zod';
import { ApiProblemError, type ApiClient } from '@questionbank/contracts/client';
import { AuthoringApprovedQuestionsPageSchema, AuthoringItemSchema, AuthoringLiveQuestionsPageSchema, AuthoringSolutionForQuestionSchema, type AuthoringItem, type AuthoringSolutionForQuestion } from '@questionbank/contracts/content-schemas';
import { PasswordNeeded } from '../session/staff-api.js';

const ShortTopicsSchema = z.object({
  topics: z.array(z.object({ conceptIdentityId: z.string(), name: z.string(), path: z.array(z.string()), students: z.number().int(), published: z.number().int() })),
});

/** A topic students are weak on that has too few published questions to practise it with. */
export type ShortTopic = z.infer<typeof ShortTopicsSchema>['topics'][number];
/** Who approved a waiting question, and when. */
export interface Approval {
  readonly itemId: string;
  readonly at: string;
  readonly by?: string | undefined;
}
/** Who wrote a question. */
export interface Author {
  readonly itemId: string;
  readonly by: string;
}
export interface Approved {
  readonly questions: readonly AuthoringItem[];
  readonly authors?: readonly Author[] | undefined;
  readonly approvals: readonly Approval[];
}

/** The part of the syllabus a list is narrowed to: a subject, and the topics of one of its chapters. */
export interface LiveWithin {
  readonly subject?: string;
  readonly topics?: readonly string[];
}

export interface PublishApi {
  /** The topics students need that have fewer than ten published questions, the emptiest first. */
  shortTopics(): Promise<readonly ShortTopic[]>;
  /** The approved questions, oldest first. */
  approved(): Promise<Approved>;
  solution(itemId: string, itemVersionId: string): Promise<AuthoringSolutionForQuestion | null>;
  /** Throws `PasswordNeeded` when the password must be given again first. */
  publish(itemId: string, itemVersionId: string): Promise<void>;
  /** The questions students are given and those stopped, whose words hold `text`, a page at a time. */
  live(text: string, offset: number, within?: LiveWithin): Promise<LiveQuestions>;
  /** Stops showing a question to students, shows a stopped one again, or retires it for good. Each may throw `PasswordNeeded`. */
  stop(itemId: string, reason: string): Promise<void>;
  showAgain(itemId: string, reason: string): Promise<void>;
  retire(itemId: string, reason: string): Promise<void>;
  /** Sends an approved question back to its author, with a reason and a comment: the way out for one that cannot be published as it is. */
  sendBack(itemId: string, itemVersionId: string, reasonCode: string, comment: string): Promise<void>;
}

export interface LiveQuestions {
  readonly questions: readonly AuthoringItem[];
  readonly total: number;
  readonly offset: number;
  readonly authors?: readonly Author[] | undefined;
}

const BY_REASON: Readonly<Record<string, string>> = Object.freeze({
  FINGERPRINT_MISSING: 'This question has not been checked against the others for copies, so it cannot be published. Ask a reviewer to look at it again.',
  REVIEWER_SIGNATURE_MISSING: 'This question has no reviewer’s approval on record, so it cannot be published.',
  SOLUTION_DISAGREES_WITH_KEY: 'The solution gives a different final answer from the one marked right, so it cannot be published.',
  SOLUTION_REQUIRED: 'This question has no worked solution, so it cannot be published.',
});

export function said(error: unknown): Error {
  if (error instanceof ApiProblemError) {
    const { status, reason } = error.problem;
    if (reason === 'STEP_UP_REQUIRED') return new PasswordNeeded();
    if (reason !== undefined && reason in BY_REASON) return new Error(BY_REASON[reason]);
    if (status === 401) return new Error('You have been signed out. Sign in again and nothing is lost.');
    if (status === 403) return new Error('You are not allowed to do that.');
    if (status === 404) return new Error('That question is no longer there. Reload the list.');
    if (status === 409) return new Error('Someone else has just changed that question. Reload the list.');
    if (status === 429) return new Error('Too many tries. Wait a minute, then try again.');
    if (status === 503) return new Error('The service is busy. Try again in a moment.');
    if (status === 400 || status === 412 || status === 422) return new Error('The question did not pass the checks made before publication, so it was not published.');
  }
  return new Error('The Studio could not reach the service. Check your connection and try again.');
}

/** The refusals of acting on a live question, which are not those of publishing one. */
function saidOfLive(error: unknown): Error {
  if (error instanceof ApiProblemError && [400, 412, 422].includes(error.problem.status) && error.problem.reason !== 'STEP_UP_REQUIRED') return new Error('That could not be done with this question as it stands. Reload the list.');
  return said(error);
}

export function createPublishApi(client: ApiClient): PublishApi {
  const act = (path: string, body: Readonly<Record<string, string>>): Promise<void> =>
    client.request({ path, method: 'POST', body, responseSchema: AuthoringItemSchema }).then(
      () => undefined,
      (error: unknown) => Promise.reject(saidOfLive(error)),
    );
  return {
    live: (text, offset, within = {}) =>
      client
        .request({ path: '/v1/authoring/questions/live', query: { ...(text === '' ? {} : { q: text }), ...(within.subject === undefined ? {} : { subject: within.subject }), ...(within.topics === undefined ? {} : { topics: within.topics.join(',') }), offset: String(offset) }, responseSchema: AuthoringLiveQuestionsPageSchema })
        .catch((error: unknown) => Promise.reject(saidOfLive(error))),
    stop: (itemId, reason) => act(`/v1/authoring/items/${itemId}/suspension`, { justification: reason }),
    showAgain: (itemId, reason) => act(`/v1/authoring/items/${itemId}/reinstatement`, { justification: reason }),
    retire: (itemId, reason) => act(`/v1/authoring/items/${itemId}/retirement`, { retirementReason: reason }),
    shortTopics: () => client.request({ path: '/v1/learning/topics-short-of-questions', responseSchema: ShortTopicsSchema }).then((page) => page.topics, (error: unknown) => Promise.reject(said(error))),
    approved: () => client.request({ path: '/v1/authoring/questions/approved', responseSchema: AuthoringApprovedQuestionsPageSchema }).then((page) => ({ questions: page.questions, authors: page.authors ?? [], approvals: page.approvals ?? [] }), (error: unknown) => Promise.reject(said(error))),
    solution: (itemId, itemVersionId) =>
      client
        .request({ path: `/v1/authoring/items/${itemId}/versions/${itemVersionId}/solution`, responseSchema: AuthoringSolutionForQuestionSchema })
        .catch((error: unknown) => (error instanceof ApiProblemError && error.problem.status === 404 ? null : Promise.reject(said(error)))),
    sendBack: (itemId, itemVersionId, reasonCode, comment) =>
      client
        .request({ path: `/v1/authoring/questions/${itemId}/review-decisions`, method: 'POST', body: { itemVersionId, outcome: 'request_changes', reasonCode, justification: comment, candidatesShownIds: [] }, responseSchema: AuthoringItemSchema })
        .then(() => undefined, (error: unknown) => Promise.reject(said(error))),
    publish: (itemId, itemVersionId) =>
      client.request({ path: `/v1/authoring/questions/${itemId}/publication`, method: 'POST', body: { itemVersionId }, responseSchema: AuthoringItemSchema }).then(
        () => undefined,
        (error: unknown) => Promise.reject(said(error)),
      ),
  };
}
