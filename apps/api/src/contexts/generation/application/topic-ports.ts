import type { ApplicationError } from './authorization.js';
import type { ApplicationContext, GroundingExcerpt } from './ports.js';
import type { Result } from '../domain/result.js';

/** What asking for questions on a topic needs from outside the context, beyond what the pipeline already did. */

export interface Topic {
  readonly taxonomyVersionId: string;
  readonly conceptIdentityId: string;
  readonly name: string;
  /** The branches above it, from the subject down, ending at itself. */
  readonly path: readonly string[];
  readonly subject: string;
}

export interface TopicSource {
  /** The topic in a published syllabus, or a refusal. */
  find(taxonomyVersionId: string, conceptIdentityId: string, context: ApplicationContext): Promise<Result<Topic, ApplicationError>>;
  /** What a model is shown about it: built once for a run and the same for every question in it. */
  material(topic: Topic): Promise<Result<readonly GroundingExcerpt[], ApplicationError>>;
}

/** What a run was asked for, as it is kept on the run. */
export interface TopicRequest {
  readonly kind: 'topic_questions';
  readonly requestedBy: string;
  readonly taxonomyVersionId: string;
  readonly conceptIdentityId: string;
  readonly topic: string;
  readonly subject: string;
  readonly itemType: 'SINGLE_CORRECT_MCQ' | 'NUMERIC';
  readonly difficulty: string;
  readonly count: number;
}

export type RunStatus = 'working' | 'ready' | 'failed';

export interface TopicRun {
  readonly runId: string;
  readonly request: TopicRequest;
  readonly requestedAt: string;
  readonly status: RunStatus;
  readonly reason?: string;
  /** Candidates still waiting for a person. */
  readonly waiting: number;
}

export interface MonthFigures {
  readonly limitTokens?: number;
  readonly spentTokens: number;
  /** Spent, plus what runs still open are holding. */
  readonly committedTokens: number;
}

export interface RunBoard {
  month(feature: string, period: string): Promise<MonthFigures>;
  runs(limit: number): Promise<readonly TopicRun[]>;
  run(runId: string): Promise<TopicRun | undefined>;
  /** The candidate a question came from, when a model wrote it. */
  candidateOfQuestion(contentItemId: string): Promise<string | undefined>;
  modelNameOf(modelVersionId: string): Promise<string | undefined>;

  /** Takes the oldest run nobody is working on, so that two instances never work the same one. */
  claim(now: Date, leaseMs: number): Promise<{ readonly runId: string; readonly attempt: number } | undefined>;
  stillWorking(runId: string, now: Date): Promise<void>;
  /** Gives a run back, to be taken again once `retryAt` has passed. */
  giveBack(runId: string, retryAt: Date, leaseMs: number): Promise<void>;
  finish(runId: string, status: 'ready' | 'failed', reason: string | undefined, now: Date): Promise<void>;
}

/** What a question is expected to cost and what the month's dollars come to, all from one dated price list. */
export interface GenerationTariff {
  readonly proposal: { readonly modelVersionId: string; readonly promptVersionId: string };
  /** Every version a run uses: all of them need a passing evaluation before one can finish. */
  readonly versions: readonly { readonly kind: 'model' | 'prompt'; readonly versionId: string }[];
  readonly tokensPerQuestion: number;
  /** Held beyond the estimate so the last call of a run is not refused for want of room. */
  readonly headroomTokens: number;
  readonly pricesTakenOn: string;
  tokensFor(dollars: number): number;
  dollarsFor(tokens: number): number;
}
