import { ApiProblemError, type ApiClient } from '@questionbank/contracts/client';
import {
  AuthoringItemSchema,
  AuthoringItemVersionSchema,
  AuthoringSolutionForQuestionSchema,
  AuthoringWaitingForReviewSchema,
  DuplicateCandidatesResultSchema,
  ReviewAssignmentSchema,
  type AuthoringSolutionForQuestion,
} from '@questionbank/contracts/content-schemas';
import { z } from 'zod';
import type { WrittenBy } from '../generate/generate-api.js';
import type { Version } from '../questions/QuestionView.js';

export interface Claim {
  readonly assignmentId: string;
  readonly itemId: string;
  readonly itemVersionId: string;
  readonly subject: string;
  readonly leaseExpiresAt: string;
}

/** A question that may be the same as the one in hand, with its words when the reviewer may read them. */
export interface Similar {
  readonly itemId: string;
  readonly itemVersionId: string;
  readonly version: Version | null;
}

export interface ToReview {
  readonly claim: Claim;
  readonly version: Version;
  readonly solution: AuthoringSolutionForQuestion | null;
  readonly similar: readonly Similar[];
  /** Present when a model wrote the question. */
  readonly writtenBy?: WrittenBy | undefined;
}

export type Decision =
  | { readonly outcome: 'approve' }
  | { readonly outcome: 'request_changes' | 'reject'; readonly reasonCode: string; readonly justification: string; readonly duplicateOfItemId?: string };

export interface Waiting {
  readonly total: number;
  readonly subjects: ReadonlyArray<{ readonly subject: string; readonly waiting: number; readonly held: boolean; readonly oldestSince?: string | undefined }>;
}

export interface ReviewApi {
  /** What waits for this person, by subject, their own questions left out. */
  waiting(): Promise<Waiting>;
  /** The next question for this subject, the one already held if there is one, or `null` when nothing waits. Those in `skip` were passed over and are not handed back. */
  claim(subject: string, skip?: readonly string[]): Promise<Claim | null>;
  read(claim: Claim): Promise<ToReview>;
  decide(toReview: ToReview, decision: Decision): Promise<void>;
  release(claim: Claim): Promise<void>;
}

/** The claim ran out, or someone else decided: said as a sentence, so that the page can offer the next question. */
export class ClaimGone extends Error {
  constructor(message = 'Your time on this question has run out, or someone else has already decided it. Nothing you did is lost. Ask for the next question.') {
    super(message);
    this.name = 'ClaimGone';
  }
}

const BY_REASON: Readonly<Record<string, string>> = Object.freeze({
  REVIEWER_IS_AUTHOR: 'You wrote this question, so someone else must review it.',
  SELF_REVIEW_PROHIBITED: 'You wrote this question, so someone else must review it.',
  REASON_NOT_ELIGIBLE_FOR_OUTCOME: 'That reason does not go with that decision. Choose another.',
  DUPLICATE_REQUIRES_A_TARGET: 'Say which question it is a copy of.',
  REASON_CODE_REQUIRED: 'Say why, in plain words.',
  SOLUTION_DISAGREES_WITH_KEY: 'The solution gives a different final answer from the one marked right. Ask the author to make them agree, rather than approving it.',
  SOLUTION_REQUIRED: 'This question has no worked solution, so it cannot be decided on.',
  OUT_OF_SUBJECT_SCOPE: 'That is not one of your subjects.',
  SUBJECT_DISAGREES_WITH_SCOPE: 'That is not one of your subjects.',
});

/** `holding` is true once a question is held: a refusal then means somebody else has dealt with it, not that the person may not review. */
export function said(error: unknown, holding = false): Error {
  if (error instanceof ApiProblemError) {
    const { status, reason } = error.problem;
    if (reason === 'NOT_THE_ASSIGNMENT_HOLDER' || reason === 'TRANSITION_NOT_PERMITTED' || reason === 'TRANSITION_ILLEGAL' || status === 409 || status === 412) return new ClaimGone();
    if (reason !== undefined && reason in BY_REASON) return new Error(BY_REASON[reason]);
    if (status === 401) return new Error('You have been signed out. Sign in again; the question stays yours for a while.');
    if (status === 403 && holding) return new ClaimGone('Someone else has decided this one. Ask for the next question.');
    if (status === 403) return new Error('You are not allowed to do that.');
    if (status === 404) return new ClaimGone('That question is no longer there to decide on. Ask for the next one.');
    if (status === 429) return new Error('Too many tries. Wait a minute, then try again.');
    if (status === 503) return new Error('The service is busy. Try again in a moment.');
    if (status === 400 || status === 422) return new Error('That could not be done as it stands. Check the decision and the comment, then try again.');
  }
  return new Error('The Studio could not reach the service. Check your connection and try again.');
}

const Done = z.object({}).passthrough();

export function createReviewApi(client: ApiClient, originOf: (itemId: string) => Promise<WrittenBy | undefined> = async () => undefined): ReviewApi {
  const guard = <T>(promise: Promise<T>): Promise<T> => promise.then((value) => value, (error: unknown) => Promise.reject(said(error, true)));
  return {
    waiting: () => client.request({ path: '/v1/authoring/review/waiting', responseSchema: AuthoringWaitingForReviewSchema }).catch((error: unknown) => Promise.reject(said(error))),
    claim: (subject, skip = []) =>
      client.request({ path: '/v1/authoring/review/assignments', method: 'POST', body: { subject, ...(skip.length === 0 ? {} : { skip: skip.slice(-200) }) }, responseSchema: ReviewAssignmentSchema }).then(
        (claimed) => ({ assignmentId: claimed.assignmentId, itemId: claimed.itemId, itemVersionId: claimed.itemVersionId, subject: claimed.subject, leaseExpiresAt: claimed.leaseExpiresAt }),
        (error: unknown) => (error instanceof ApiProblemError && error.problem.status === 404 ? null : Promise.reject(said(error))),
      ),
    read: (claim) =>
      guard(
        (async (): Promise<ToReview> => {
          const [version, solution, duplicates, writtenBy] = await Promise.all([
            client.request({ path: `/v1/authoring/items/${claim.itemId}/versions/${claim.itemVersionId}`, responseSchema: AuthoringItemVersionSchema }),
            client
              .request({ path: `/v1/authoring/items/${claim.itemId}/versions/${claim.itemVersionId}/solution`, responseSchema: AuthoringSolutionForQuestionSchema })
              .catch((error: unknown) => (error instanceof ApiProblemError && error.problem.status === 404 ? null : Promise.reject(error))),
            client.request({ path: `/v1/authoring/review/item-versions/${claim.itemVersionId}/duplicate-candidates`, responseSchema: DuplicateCandidatesResultSchema }),
            originOf(claim.itemId),
          ]);
          const seen = new Map<string, { itemId: string; itemVersionId: string }>();
          for (const one of [...duplicates.exactMatches, ...duplicates.skeletonMatches, ...duplicates.trigramMatches]) if (!seen.has(one.itemId)) seen.set(one.itemId, { itemId: one.itemId, itemVersionId: one.itemVersionId });
          const similar = await Promise.all(
            [...seen.values()].map(async (one): Promise<Similar> => ({
              ...one,
              version: await client
                .request({ path: `/v1/authoring/items/${one.itemId}/versions/${one.itemVersionId}`, responseSchema: AuthoringItemVersionSchema })
                .then((found) => found as unknown as Version, () => null),
            })),
          );
          return { claim, version: version as unknown as Version, solution, similar, writtenBy };
        })(),
      ),
    decide: (toReview, decision) =>
      guard(
        client
          .request({
            path: `/v1/authoring/questions/${toReview.claim.itemId}/review-decisions`,
            method: 'POST',
            body: {
              itemVersionId: toReview.claim.itemVersionId,
              assignmentId: toReview.claim.assignmentId,
              outcome: decision.outcome,
              candidatesShownIds: toReview.similar.map((one) => one.itemVersionId),
              ...(decision.outcome === 'approve' ? {} : { reasonCode: decision.reasonCode, justification: decision.justification, ...(decision.duplicateOfItemId === undefined ? {} : { duplicateOfItemId: decision.duplicateOfItemId }) }),
            },
            responseSchema: AuthoringItemSchema,
          })
          .then(() => undefined),
      ),
    release: (claim) => guard(client.request({ path: `/v1/authoring/review/assignments/${claim.assignmentId}/release`, method: 'POST', body: {}, responseSchema: Done }).then(() => undefined)),
  };
}
