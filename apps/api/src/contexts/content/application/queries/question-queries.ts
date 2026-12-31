import { err, ok, type Result } from '../../domain/result.js';
import type { ContentError } from '../../domain/content-error.js';
import type { ItemRepository, ReviewDecisionRepository, SolutionRepository } from '../../domain/repository-ports.js';
import { latestVersionOf, type Item } from '../../domain/item.js';
import type { LifecycleState } from '../../domain/item-lifecycle.js';
import type { AlternateApproach, DistractorAnalysis, FinalAnswerAssertion, SolutionStep } from '../../domain/solution.js';
import { applicationError, authorize, authorizeDraftAccess, authorizeQuestionAccess, policy, type ApplicationError } from '../authorization.js';
import type { Handler } from '../handler-registry.js';
import type { ApplicationContext } from '../ports.js';
import { ROLES } from '../../../../platform/auth/roles.js';
import { accessFactsOf, AUTHORING_ROLES, toAuthoringItemView, type AuthoringItemView } from './authoring-queries.js';

/**
 * The reads a teacher's own screens stand on: a solution read back by the question it belongs to, a person's questions in every state, and what is approved and waiting.
 *
 * Like every authoring read these carry the answer key and the worked solution, and like them they are named `Authoring*` and are reachable from no delivery controller (ADR-0009).
 */

export const GET_SOLUTION_FOR_QUESTION_POLICY = policy('GetSolutionForQuestion', AUTHORING_ROLES);
export const LIST_MY_QUESTIONS_POLICY = policy('ListMyQuestions', AUTHORING_ROLES);
/** Content Ops publishes, so Content Ops is who is told what is waiting to be published. */
export const LIST_APPROVED_FOR_PUBLICATION_POLICY = policy('ListApprovedForPublication', [ROLES.contentOps]);

export const LIST_LIVE_QUESTIONS_POLICY = policy('ListLiveQuestions', [ROLES.contentOps]);

const WAITING_LIMIT = 200;
export const LIVE_PAGE = 20;

export interface ListLiveQuestions {
  /** Words the question holds; empty for all. */
  readonly q?: string;
  readonly offset?: number;
  readonly subject?: string;
  /** Only questions tagged with one of these. */
  readonly topics?: readonly string[];
}

export interface LiveQuestionsPage {
  readonly questions: readonly AuthoringItemView[];
  readonly total: number;
  readonly offset: number;
  /** Who wrote each. */
  readonly authors: readonly QuestionAuthor[];
}

export interface QuestionAuthor {
  readonly itemId: string;
  readonly by: string;
}

/** What is said of somebody whose account has been deleted: what they wrote and checked stays. */
export const FORMER_STAFF = 'a former staff member';

export interface GetSolutionForQuestion {
  readonly itemId: string;
  readonly itemVersionId: string;
}

export interface ListMyQuestions {
  readonly authorId: string;
}

export type ListApprovedForPublication = Record<string, never>;

/** The latest version of a solution, whatever state it is in, with the key it asserts. */
export interface AuthoringSolutionView {
  readonly solutionId: string;
  readonly itemVersionId: string;
  readonly lifecycleState: LifecycleState;
  readonly versionId: string;
  /** In the shape a solution is written in, so a form that opens it to edit hands it back as it is. */
  readonly content: {
    readonly finalAnswerAssertion: FinalAnswerAssertion;
    readonly steps: readonly SolutionStep[];
    readonly distractorAnalyses: readonly DistractorAnalysis[];
    readonly alternateApproaches: readonly AlternateApproach[];
  };
}

/** What the last reviewer said about a question, to show beside it. */
export interface ReviewerComment {
  readonly outcome: string;
  readonly justification?: string;
  readonly reasonCode?: string;
  readonly decidedAt: string;
}

export interface MyQuestion {
  readonly question: AuthoringItemView;
  /** The latest decision on the question's latest version; absent while nobody has decided. */
  readonly latestComment?: ReviewerComment;
}

export interface MyQuestionsPage {
  readonly questions: readonly MyQuestion[];
}

export interface ApprovedQuestionsPage {
  readonly questions: readonly AuthoringItemView[];
  /** Who wrote each. */
  readonly authors: readonly QuestionAuthor[];
  /** Who approved each, and when, for those with a decision to read. */
  readonly approvals: readonly { readonly itemId: string; readonly at: string; readonly by?: string }[];
}

function fromContent(error: ContentError): ApplicationError {
  return applicationError(error.kind, error.code, error.message, error.location);
}

export interface QuestionQueryDependencies {
  readonly items: ItemRepository;
  readonly solutions: SolutionRepository;
  readonly reviews: ReviewDecisionRepository;
  /** Who a member of staff is, for the lists that say who did something. Absent, nobody is named. */
  readonly staffNames?: (userIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
}

/** Who wrote each question. Where staff cannot be named nobody is; somebody who can no longer be found is a former member of staff. */
async function authorsOf(deps: QuestionQueryDependencies, items: readonly Item[]): Promise<readonly QuestionAuthor[]> {
  if (deps.staffNames === undefined) return Object.freeze([]);
  const names = await deps.staffNames([...new Set(items.map((item) => latestVersionOf(item).authoredBy.id))]);
  return Object.freeze(items.map((item) => Object.freeze({ itemId: item.itemId, by: names.get(latestVersionOf(item).authoredBy.id) ?? FORMER_STAFF })));
}

/**
 * A draft solution and one in review were readable by nobody: the only read took a solution id the screen never held, and the delivery read refuses anything unpublished. So a reviewer
 * judged a question without its explanation, and an author who closed the tab lost the way back to theirs. It is read here by the version it was written for, under the rule that opens the question.
 */
export class GetSolutionForQuestionHandler implements Handler<GetSolutionForQuestion, AuthoringSolutionView> {
  readonly name = 'GetSolutionForQuestion';
  readonly policy = GET_SOLUTION_FOR_QUESTION_POLICY;

  constructor(private readonly deps: QuestionQueryDependencies) {}

  async handle(query: GetSolutionForQuestion, context: ApplicationContext): Promise<Result<AuthoringSolutionView, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.items.findById(query.itemId);
    if (!found.ok) return err(fromContent(found.error));
    const access = authorizeQuestionAccess(accessFactsOf(found.value), context);
    if (!access.ok) return err(access.error);

    if (!found.value.versions.some((version) => version.versionId === query.itemVersionId)) {
      return err(applicationError('NotFound', 'VERSION_NOT_FOUND', `item ${query.itemId} holds no version ${query.itemVersionId}`, 'itemVersionId'));
    }
    const solution = await this.deps.solutions.findForItemVersion(query.itemVersionId);
    if (!solution.ok) return err(fromContent(solution.error));

    const version = solution.value.versions[solution.value.versions.length - 1]!;
    return ok(
      Object.freeze({
        solutionId: solution.value.solutionId,
        itemVersionId: solution.value.targetItemVersionId,
        lifecycleState: solution.value.lifecycleState,
        versionId: version.versionId,
        content: {
          finalAnswerAssertion: version.finalAnswerAssertion,
          steps: version.steps,
          distractorAnalyses: version.distractorAnalyses,
          alternateApproaches: version.alternateApproaches,
        },
      }),
    );
  }
}

/**
 * Everything a person wrote, in every state, each with the reviewer's latest word. The list of drafts holds drafts alone, so a question left the author's screen the moment it was
 * submitted, and a request for changes had nowhere to be read. Asking for somebody else's is refused, not narrowed, as for drafts.
 */
export class ListMyQuestionsHandler implements Handler<ListMyQuestions, MyQuestionsPage> {
  readonly name = 'ListMyQuestions';
  readonly policy = LIST_MY_QUESTIONS_POLICY;

  constructor(private readonly deps: QuestionQueryDependencies) {}

  async handle(query: ListMyQuestions, context: ApplicationContext): Promise<Result<MyQuestionsPage, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    const owns = authorizeDraftAccess(query.authorId, context);
    if (!owns.ok) return err(owns.error);

    const found = await this.deps.items.findByAuthor(query.authorId);
    if (!found.ok) return err(fromContent(found.error));

    const questions: MyQuestion[] = [];
    for (const item of found.value) {
      const decisions = await this.deps.reviews.findAllFor('item_version', latestVersionOf(item).versionId);
      if (!decisions.ok) return err(fromContent(decisions.error));
      const latest = decisions.value[0];
      questions.push(
        Object.freeze({
          question: toAuthoringItemView(item),
          ...(latest === undefined
            ? {}
            : {
                latestComment: Object.freeze({
                  outcome: latest.outcome,
                  ...(latest.justification === undefined ? {} : { justification: latest.justification }),
                  ...(latest.reasonCode === undefined ? {} : { reasonCode: latest.reasonCode }),
                  decidedAt: latest.decidedAt,
                }),
              }),
        }),
      );
    }
    return ok({ questions: Object.freeze(questions) });
  }
}

/** What has been approved and is waiting for a person to publish it, oldest first. Nothing listed it, so nobody could know there was something to publish. */
export class ListApprovedForPublicationHandler implements Handler<ListApprovedForPublication, ApprovedQuestionsPage> {
  readonly name = 'ListApprovedForPublication';
  readonly policy = LIST_APPROVED_FOR_PUBLICATION_POLICY;

  constructor(private readonly deps: QuestionQueryDependencies) {}

  async handle(_query: ListApprovedForPublication, context: ApplicationContext): Promise<Result<ApprovedQuestionsPage, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    const found = await this.deps.items.findByState('approved', WAITING_LIMIT);
    if (!found.ok) return err(fromContent(found.error));
    const decided: { itemId: string; at: string; reviewerId: string }[] = [];
    for (const item of found.value) {
      const approval = await this.deps.reviews.findApprovalFor('item_version', latestVersionOf(item).versionId);
      // a question with no decision to read is still listed: what is missing is only who and when
      if (approval.ok) decided.push({ itemId: item.itemId, at: approval.value.decidedAt, reviewerId: approval.value.reviewer.id });
    }
    const names = (await this.deps.staffNames?.([...new Set(decided.map((one) => one.reviewerId))])) ?? new Map<string, string>();
    const approvals = decided.map((one) => {
      return Object.freeze({ itemId: one.itemId, at: one.at, ...(this.deps.staffNames === undefined ? {} : { by: names.get(one.reviewerId) ?? FORMER_STAFF }) });
    });
    return ok({ questions: Object.freeze(found.value.map(toAuthoringItemView)), authors: await authorsOf(this.deps, found.value), approvals: Object.freeze(approvals) });
  }
}

/** The questions students are given, and those that have been stopped, so that one can be found and stopped or shown again. A page at a time: there will be thousands. */
export class ListLiveQuestionsHandler implements Handler<ListLiveQuestions, LiveQuestionsPage> {
  readonly name = 'ListLiveQuestions';
  readonly policy = LIST_LIVE_QUESTIONS_POLICY;

  constructor(private readonly deps: QuestionQueryDependencies) {}

  async handle(query: ListLiveQuestions, context: ApplicationContext): Promise<Result<LiveQuestionsPage, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    const offset = query.offset ?? 0;
    const found = await this.deps.items.findLive({ text: (query.q ?? '').trim(), limit: LIVE_PAGE, offset, ...(query.subject === undefined ? {} : { subject: query.subject }), ...(query.topics === undefined ? {} : { topics: query.topics }) });
    if (!found.ok) return err(fromContent(found.error));
    return ok({ questions: Object.freeze(found.value.items.map(toAuthoringItemView)), total: found.value.total, offset, authors: await authorsOf(this.deps, found.value.items) });
  }
}
