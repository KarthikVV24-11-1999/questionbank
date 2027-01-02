import Anthropic from '@anthropic-ai/sdk';
import { err, ok, type Result } from '../../domain/result.js';
import type { TokenUsage } from '../../domain/ai-spend.js';
import { applicationError, type ApplicationError, type ApplicationErrorKind } from '../../application/authorization.js';
import type {
  JudgementProvider,
  JudgementRequest,
  JudgementResponse,
  ProposalProvider,
  ProposalRequest,
  ProposalResponse,
} from '../../application/ports.js';
import { CATALOGUE, CLASSIFIER_MODEL, type CatalogueEntry } from './catalogue.js';
import { asWords, authoredBodyOf, proposalTaskOf } from './authored-body.js';
import {
  CHOICE_PROPOSAL_SCHEMA,
  NUMERIC_PROPOSAL_SCHEMA,
  ONE_ANSWER_SCHEMA,
  SEVERAL_ANSWERS_SCHEMA,
  VERDICT_SCHEMA,
} from './reply-schemas.js';

/**
 * Claude behind both provider ports (EXT-05, D45). The only code in the repository that speaks to a provider.
 *
 * Each request is streamed and read whole, held to a schema, and either becomes a complete answer or a typed error: a refusal, a cut-off answer or one that
 * does not fit is never passed on in part. What a failed call was billed travels with its error, so the meter records it too.
 */

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

type Content = { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } };

interface Call {
  readonly entry: CatalogueEntry;
  readonly schema: Readonly<Record<string, unknown>>;
  readonly content: Content[];
}

interface Reply {
  readonly value: Readonly<Record<string, unknown>>;
  readonly usage: TokenUsage;
}

const failure = (kind: ApplicationErrorKind, code: string, message: string, usage?: TokenUsage): ApplicationError =>
  applicationError(kind, code, message, undefined, usage === undefined ? undefined : { usage });

/** Everything billed for one request, every attempt counted where a fallback made more than one. */
function usageOf(usage: Anthropic.Beta.Messages.BetaUsage): TokenUsage {
  const attempts = (usage.iterations?.length ? usage.iterations : [usage]) as readonly {
    readonly input_tokens?: number | null;
    readonly output_tokens?: number | null;
    readonly cache_read_input_tokens?: number | null;
    readonly cache_creation_input_tokens?: number | null;
  }[];
  const sum = (field: 'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens'): number =>
    attempts.reduce((total, attempt) => total + (attempt[field] ?? 0), 0);
  return {
    inputTokens: sum('input_tokens'),
    outputTokens: sum('output_tokens'),
    cacheReadTokens: sum('cache_read_input_tokens'),
    cacheWriteTokens: sum('cache_creation_input_tokens'),
  };
}

function errorOf(error: unknown): ApplicationError {
  if (error instanceof Anthropic.APIError) {
    if (error.status === 401 || error.status === 403) {
      return failure('Unavailable', 'PROVIDER_CREDENTIAL_REFUSED', 'the provider refused the site’s key');
    }
    if (error.status === 400 || error.status === 404 || error.status === 413 || error.status === 422) {
      return failure('PreconditionFailed', 'PROVIDER_REQUEST_REFUSED', `the provider would not take the request (${error.status}): ${error.message}`);
    }
  }
  return failure('Unavailable', 'PROVIDER_UNAVAILABLE', 'the provider is overloaded, rate limiting or out of reach; try again later');
}

export class AnthropicProvider implements ProposalProvider, JudgementProvider {
  readonly #client: Anthropic;

  constructor(options: { readonly apiKey: string; readonly fetch?: typeof fetch }) {
    this.#client = new Anthropic({
      apiKey: options.apiKey,
      // an authorization token lying about in the environment is not what the site was given
      authToken: null,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
  }

  /** The most tokens one call can be billed, which the meter holds against what the run has left before the call is made. */
  ceilingOf(request: ProposalRequest | JudgementRequest): number {
    const promptVersionId = 'pin' in request ? request.pin.promptVersionId : request.promptVersionId;
    const entry = CATALOGUE.find((one) => one.promptVersionId === promptVersionId);
    if (entry === undefined) return 0;
    const sent = 'pin' in request ? [request.grounding, request.task] : [asWords(request.input)];
    // a token is never less than a byte
    return entry.prompt.maxTokens + Buffer.byteLength(entry.prompt.system) + Buffer.byteLength(JSON.stringify(sent));
  }

  async propose(request: ProposalRequest): Promise<Result<ProposalResponse, ApplicationError>> {
    const entry = this.#entry(request.pin.modelVersionId, request.pin.promptVersionId);
    if (!entry.ok) return entry;
    const task = proposalTaskOf(request.task);
    if (task === undefined) {
      return err(failure('Validation', 'PROPOSAL_TASK_INVALID', 'a proposal is asked for a choice or numeric question on a named concept'));
    }

    const grounding = request.grounding.map((excerpt) => `<source id="${excerpt.sourceId}">\n${excerpt.text}\n</source>`).join('\n\n');
    // identifiers mean nothing to a model and are put back on the answer here
    const { conceptIdentityId: _concept, taxonomyVersionId: _taxonomy, ...asked } = request.task;
    const answered = await this.#ask({
      entry: entry.value,
      schema: task.itemType === 'NUMERIC' ? NUMERIC_PROPOSAL_SCHEMA : CHOICE_PROPOSAL_SCHEMA,
      content: [
        // the same for every question of a run, so it is cached up to here
        ...(grounding.length > 0 ? [{ type: 'text', text: grounding, cache_control: { type: 'ephemeral' } } as const] : []),
        { type: 'text', text: `The task:\n${JSON.stringify(asWords(asked), null, 2)}` },
      ],
    });
    if (!answered.ok) return answered;

    const { value, usage } = answered.value;
    const body = authoredBodyOf(value, task);
    const confidence = value['confidence'];
    if (body === undefined || typeof confidence !== 'number' || !Number.isFinite(confidence)) {
      return err(failure('Unavailable', 'PROVIDER_REPLY_MALFORMED', 'the question that came back was not a whole question', usage));
    }
    return ok({ itemType: task.itemType, body, confidence: Math.min(1, Math.max(0, confidence)), usage });
  }

  async judge(request: JudgementRequest): Promise<Result<JudgementResponse, ApplicationError>> {
    const entry = this.#entry(request.modelVersionId, request.promptVersionId);
    if (!entry.ok) return entry;

    const answered = await this.#ask({
      entry: entry.value,
      schema:
        entry.value.task !== 'answer_verification'
          ? VERDICT_SCHEMA
          : request.input['itemType'] === 'MULTIPLE_CORRECT_MCQ'
            ? SEVERAL_ANSWERS_SCHEMA
            : ONE_ANSWER_SCHEMA,
      content: [{ type: 'text', text: JSON.stringify(asWords(request.input), null, 2) }],
    });
    if (!answered.ok) return answered;
    return ok({ output: answered.value.value, usage: answered.value.usage });
  }

  #entry(modelVersionId: string, promptVersionId: string): Result<CatalogueEntry, ApplicationError> {
    const entry = CATALOGUE.find((one) => one.modelVersionId === modelVersionId && one.promptVersionId === promptVersionId);
    return entry === undefined
      ? err(failure('PreconditionFailed', 'PROMPT_VERSION_UNAVAILABLE', 'this release does not hold the model and prompt versions the call names'))
      : ok(entry);
  }

  async #ask(call: Call): Promise<Result<Reply, ApplicationError>> {
    const { entry } = call;
    let message: Anthropic.Beta.Messages.BetaMessage;
    try {
      message = await this.#client.beta.messages
        .stream({
          model: entry.providerModelId,
          max_tokens: entry.prompt.maxTokens,
          thinking: { type: 'adaptive' },
          output_config: { effort: entry.prompt.effort, format: { type: 'json_schema', schema: { ...call.schema } } },
          system: [{ type: 'text', text: entry.prompt.system, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: call.content }],
          // a request refused by a safety classifier is passed to another model by the provider; the small model has no such fallback
          ...(entry.providerModelId === CLASSIFIER_MODEL ? {} : { betas: [FALLBACK_BETA], fallbacks: 'default' as const }),
        })
        .finalMessage();
    } catch (error) {
      return err(errorOf(error));
    }

    const usage = usageOf(message.usage);
    if (message.stop_reason === 'refusal') {
      return err(failure('RuleViolation', 'PROVIDER_REFUSED', 'the model declined the request', usage));
    }
    if (message.stop_reason === 'max_tokens' || message.stop_reason === 'model_context_window_exceeded') {
      return err(failure('PreconditionFailed', 'PROVIDER_REPLY_CUT_OFF', 'the answer ran out of room before it finished', usage));
    }
    const malformed = err(failure('Unavailable', 'PROVIDER_REPLY_MALFORMED', 'the answer did not have the shape asked for', usage));
    if (message.stop_reason !== 'end_turn') return malformed;

    // after a fallback, only what follows it is the answer
    const from = message.content.map((block) => block.type).lastIndexOf('fallback') + 1;
    const said = message.content
      .slice(from)
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('');
    try {
      const value: unknown = JSON.parse(said);
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return malformed;
      return ok({ value: value as Record<string, unknown>, usage });
    } catch {
      return malformed;
    }
  }
}
