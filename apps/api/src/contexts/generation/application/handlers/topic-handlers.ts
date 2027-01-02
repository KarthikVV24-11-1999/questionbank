import { GENERATION_FEATURE, periodOf, type AIBudget } from '../../domain/ai-budget.js';
import type { GenerationRun } from '../../domain/generation-run.js';
import { err, ok, type Result } from '../../domain/result.js';
import { applicationError, authorize, type ApplicationError } from '../authorization.js';
import type { DeclareAIBudget, RequestTopicQuestions, SetMonthlyLimit, StartGenerationRun } from '../commands/generation-commands.js';
import type { Handler } from '../handler-registry.js';
import { REQUEST_TOPIC_QUESTIONS_POLICY, SET_MONTHLY_LIMIT_POLICY } from '../policies.js';
import type { ApplicationContext, Clock } from '../ports.js';
import type { GenerationTariff, TopicRequest, TopicSource } from '../topic-ports.js';

export const MAX_QUESTIONS_PER_RUN = 10;
export const MAX_LIMIT_DOLLARS = 100_000;
export const TOPIC_QUESTION_KINDS = ['SINGLE_CORRECT_MCQ', 'NUMERIC'] as const;
export const TOPIC_DIFFICULTIES = ['foundational', 'moderate', 'challenging', 'advanced'] as const;

const invalid = (code: string, message: string, location: string): ApplicationError => applicationError('Validation', code, message, location);

export interface TopicDependencies {
  readonly switchedOn: boolean;
  readonly topics: TopicSource;
  readonly tariff: GenerationTariff;
  readonly start: Handler<StartGenerationRun, GenerationRun>;
  readonly declareBudget: Handler<DeclareAIBudget, AIBudget>;
  readonly clock: Clock;
}

/**
 * The Publisher asks for questions on a topic. The run is admitted against the month's limit here, holding what it is expected to cost, and is done afterwards by
 * the background job; nothing on this path calls a model (F33).
 */
export class RequestTopicQuestionsHandler implements Handler<RequestTopicQuestions, { readonly runId: string }> {
  readonly name = 'RequestTopicQuestions';
  readonly policy = REQUEST_TOPIC_QUESTIONS_POLICY;

  constructor(private readonly deps: TopicDependencies) {}

  async handle(command: RequestTopicQuestions, context: ApplicationContext): Promise<Result<{ readonly runId: string }, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    if (!this.deps.switchedOn) {
      return err(applicationError('Unavailable', 'GENERATION_NOT_SWITCHED_ON', 'AI questions are not switched on for this site'));
    }
    if (!(TOPIC_QUESTION_KINDS as readonly string[]).includes(command.itemType)) {
      return err(invalid('QUESTION_KIND_INVALID', 'choose a multiple choice or a number question', 'itemType'));
    }
    if (!(TOPIC_DIFFICULTIES as readonly string[]).includes(command.difficulty)) {
      return err(invalid('DIFFICULTY_INVALID', 'choose a difficulty', 'difficulty'));
    }
    if (!Number.isSafeInteger(command.count) || command.count < 1 || command.count > MAX_QUESTIONS_PER_RUN) {
      return err(invalid('QUESTION_COUNT_INVALID', `ask for 1 to ${MAX_QUESTIONS_PER_RUN} questions`, 'count'));
    }

    const topic = await this.deps.topics.find(command.taxonomyVersionId, command.conceptIdentityId, context);
    if (!topic.ok) return err(topic.error);

    const request: TopicRequest = {
      kind: 'topic_questions',
      requestedBy: context.principal.id,
      taxonomyVersionId: topic.value.taxonomyVersionId,
      conceptIdentityId: topic.value.conceptIdentityId,
      topic: topic.value.name,
      subject: topic.value.subject,
      itemType: command.itemType as TopicRequest['itemType'],
      difficulty: command.difficulty,
      count: command.count,
    };
    const started = await this.deps.start.handle(
      {
        modelVersionId: this.deps.tariff.proposal.modelVersionId,
        promptVersionId: this.deps.tariff.proposal.promptVersionId,
        request: { ...request },
        budgetTokens: command.count * this.deps.tariff.tokensPerQuestion + this.deps.tariff.headroomTokens,
      },
      context,
    );
    return started.ok ? ok({ runId: started.value.pin.runId }) : err(started.error);
  }
}

/** This month's limit, said in dollars and kept as tokens at the dearest price, so what is billed can never pass it (DEC-M8-56). */
export class SetMonthlyLimitHandler implements Handler<SetMonthlyLimit, { readonly limitDollars: number }> {
  readonly name = 'SetMonthlyLimit';
  readonly policy = SET_MONTHLY_LIMIT_POLICY;

  constructor(private readonly deps: TopicDependencies) {}

  async handle(command: SetMonthlyLimit, context: ApplicationContext): Promise<Result<{ readonly limitDollars: number }, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    if (!Number.isFinite(command.dollars) || command.dollars < 1 || command.dollars > MAX_LIMIT_DOLLARS) {
      return err(invalid('LIMIT_INVALID', `the limit is from 1 to ${MAX_LIMIT_DOLLARS} dollars`, 'dollars'));
    }
    const declared = await this.deps.declareBudget.handle(
      {
        feature: GENERATION_FEATURE,
        period: periodOf(this.deps.clock.now().toISOString()) as string,
        ceilingTokens: this.deps.tariff.tokensFor(command.dollars),
      },
      context,
    );
    return declared.ok ? ok({ limitDollars: this.deps.tariff.dollarsFor(declared.value.ceilingTokens) }) : err(declared.error);
  }
}

