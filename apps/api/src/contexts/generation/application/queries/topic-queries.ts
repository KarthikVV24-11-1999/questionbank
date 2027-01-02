import { GENERATION_FEATURE, periodOf } from '../../domain/ai-budget.js';
import { failedBlockingChecks, dispositionOf, type GenerationCandidate } from '../../domain/generation-candidate.js';
import { precheckSeverity } from '../../domain/precheck-vocabulary.js';
import type { EvaluationRunRepository, GenerationCandidateRepository } from '../../domain/repository-ports.js';
import { err, ok, type Result } from '../../domain/result.js';
import { applicationError, authorize, fromGeneration, type ApplicationError } from '../authorization.js';
import type { Handler } from '../handler-registry.js';
import {
  GET_GENERATION_OF_QUESTION_POLICY,
  GET_GENERATION_OVERVIEW_POLICY,
  GET_GENERATION_RUN_POLICY,
  LIST_GENERATION_RUNS_POLICY,
} from '../policies.js';
import type { ApplicationContext, Clock } from '../ports.js';
import type { GenerationTariff, RunBoard, TopicRun } from '../topic-ports.js';

export const RUNS_LISTED = 50;

export interface TopicQueryDependencies {
  readonly switchedOn: boolean;
  readonly board: RunBoard;
  readonly tariff: GenerationTariff;
  readonly candidates: GenerationCandidateRepository;
  readonly evaluations: EvaluationRunRepository;
  readonly clock: Clock;
}

export interface GenerationOverview {
  readonly switchedOn: boolean;
  /** Whether every model and prompt a run uses has passed an evaluation. */
  readonly evaluated: boolean;
  readonly month: string;
  readonly limitDollars?: number;
  readonly usedDollars: number;
  readonly heldDollars: number;
  readonly dollarsPerQuestion: number;
  readonly headroomDollars: number;
  readonly pricesTakenOn: string;
}

export class GetGenerationOverviewHandler implements Handler<Record<string, never>, GenerationOverview> {
  readonly name = 'GetGenerationOverview';
  readonly policy = GET_GENERATION_OVERVIEW_POLICY;

  constructor(private readonly deps: TopicQueryDependencies) {}

  async handle(_query: Record<string, never>, context: ApplicationContext): Promise<Result<GenerationOverview, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    let evaluated = true;
    for (const version of this.deps.tariff.versions) {
      const passing = await this.deps.evaluations.hasPassing(version.kind, version.versionId);
      if (!passing.ok) return err(fromGeneration(passing.error));
      evaluated &&= passing.value;
    }

    const month = periodOf(this.deps.clock.now().toISOString()) as string;
    const figures = await this.deps.board.month(GENERATION_FEATURE, month);
    const { tariff } = this.deps;
    return ok({
      switchedOn: this.deps.switchedOn,
      evaluated,
      month,
      ...(figures.limitTokens === undefined ? {} : { limitDollars: tariff.dollarsFor(figures.limitTokens) }),
      usedDollars: tariff.dollarsFor(figures.spentTokens),
      heldDollars: tariff.dollarsFor(Math.max(0, figures.committedTokens - figures.spentTokens)),
      dollarsPerQuestion: tariff.dollarsFor(tariff.tokensPerQuestion),
      headroomDollars: tariff.dollarsFor(tariff.headroomTokens),
      pricesTakenOn: tariff.pricesTakenOn,
    });
  }
}

export interface RunSummary {
  readonly runId: string;
  readonly topic: string;
  readonly itemType: string;
  readonly difficulty: string;
  readonly count: number;
  readonly status: TopicRun['status'];
  readonly reason?: string;
  readonly waiting: number;
  readonly requestedAt: string;
}

const summaryOf = (run: TopicRun): RunSummary => ({
  runId: run.runId,
  topic: run.request.topic,
  itemType: run.request.itemType,
  difficulty: run.request.difficulty,
  count: run.request.count,
  status: run.status,
  ...(run.reason === undefined ? {} : { reason: run.reason }),
  waiting: run.waiting,
  requestedAt: run.requestedAt,
});

export class ListGenerationRunsHandler implements Handler<Record<string, never>, { readonly runs: readonly RunSummary[] }> {
  readonly name = 'ListGenerationRuns';
  readonly policy = LIST_GENERATION_RUNS_POLICY;

  constructor(private readonly deps: TopicQueryDependencies) {}

  async handle(_query: Record<string, never>, context: ApplicationContext): Promise<Result<{ readonly runs: readonly RunSummary[] }, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    return ok({ runs: (await this.deps.board.runs(RUNS_LISTED)).map(summaryOf) });
  }
}

export interface CheckResult {
  readonly check: string;
  readonly outcome: 'pass' | 'fail';
  readonly blocking: boolean;
  readonly detail?: string;
}

const checksOf = (candidate: GenerationCandidate): readonly CheckResult[] =>
  candidate.verdicts.map((verdict) => ({
    check: verdict.check,
    outcome: verdict.outcome,
    blocking: precheckSeverity(verdict.check) === 'blocking',
    ...(verdict.detail === undefined ? {} : { detail: verdict.detail }),
  }));

/**
 * `waiting` passed every check that blocks and is the person's to decide; `stopped` was turned down by a check, or could not be checked at all once the run was
 * over; `checking` is not through yet.
 */
export type QuestionStanding = 'checking' | 'waiting' | 'stopped' | 'accepted' | 'rejected';

function standingOf(candidate: GenerationCandidate, run: TopicRun): QuestionStanding {
  if (candidate.state === 'accepted') return 'accepted';
  if (failedBlockingChecks(candidate).length > 0) return 'stopped';
  if (candidate.state === 'rejected') return 'rejected';
  if (dispositionOf(candidate) === 'await_person') return 'waiting';
  return run.status === 'working' ? 'checking' : 'stopped';
}

export interface GeneratedQuestion {
  readonly candidateId: string;
  readonly standing: QuestionStanding;
  readonly itemType: string;
  /** The question as it would be authored: stem, options or expected value, and the worked solution. */
  readonly body: Readonly<Record<string, unknown>>;
  readonly checks: readonly CheckResult[];
  readonly rejectionReason?: string;
  readonly contentItemId?: string;
}

export interface RunDetail extends RunSummary {
  readonly questions: readonly GeneratedQuestion[];
}

export class GetGenerationRunHandler implements Handler<{ readonly runId: string }, RunDetail> {
  readonly name = 'GetGenerationRun';
  readonly policy = GET_GENERATION_RUN_POLICY;

  constructor(private readonly deps: TopicQueryDependencies) {}

  async handle(query: { readonly runId: string }, context: ApplicationContext): Promise<Result<RunDetail, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const run = await this.deps.board.run(query.runId);
    if (run === undefined) return err(applicationError('NotFound', 'RUN_NOT_FOUND', 'there is no such run', 'runId'));
    const candidates = await this.deps.candidates.findByRun(query.runId);
    if (!candidates.ok) return err(fromGeneration(candidates.error));

    return ok({
      ...summaryOf(run),
      questions: candidates.value.map((candidate) => ({
        candidateId: candidate.candidateId,
        standing: standingOf(candidate, run),
        itemType: candidate.content.itemType,
        body: candidate.content.body,
        checks: checksOf(candidate),
        ...(candidate.rejectionReason === undefined ? {} : { rejectionReason: candidate.rejectionReason }),
        ...(candidate.contentItemId === undefined ? {} : { contentItemId: candidate.contentItemId }),
      })),
    });
  }
}

export interface QuestionOrigin {
  /** Absent when a person wrote the question. */
  readonly writtenBy?: {
    readonly model: string;
    readonly modelVersionId: string;
    readonly promptVersionId: string;
    readonly runId: string;
    readonly checks: readonly CheckResult[];
  };
}

export class GetGenerationOfQuestionHandler implements Handler<{ readonly itemId: string }, QuestionOrigin> {
  readonly name = 'GetGenerationOfQuestion';
  readonly policy = GET_GENERATION_OF_QUESTION_POLICY;

  constructor(private readonly deps: TopicQueryDependencies) {}

  async handle(query: { readonly itemId: string }, context: ApplicationContext): Promise<Result<QuestionOrigin, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const candidateId = await this.deps.board.candidateOfQuestion(query.itemId);
    if (candidateId === undefined) return ok({});
    const found = await this.deps.candidates.findById(candidateId);
    if (!found.ok) return err(fromGeneration(found.error));
    const { pin } = found.value;
    return ok({
      writtenBy: {
        model: (await this.deps.board.modelNameOf(pin.modelVersionId)) ?? 'an AI model',
        modelVersionId: pin.modelVersionId,
        promptVersionId: pin.promptVersionId,
        runId: pin.runId,
        checks: checksOf(found.value),
      },
    });
  }
}
