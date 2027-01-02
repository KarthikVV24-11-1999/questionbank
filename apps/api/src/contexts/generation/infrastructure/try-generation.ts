import type { AuthoredItemContent, ProposalFacts, ValidationReport } from '../../content/public/index.js';
import type { GenerationCandidate } from '../domain/generation-candidate.js';
import type { TokenUsage } from '../domain/ai-spend.js';
import type { JudgementProvider, SyllabusReader } from '../application/ports.js';
import type { PrecheckRunner } from '../application/prechecks/battery.js';
import { judgementCheck } from '../application/prechecks/judgement-checks.js';
import { syllabusScopeCheck } from '../application/prechecks/syllabus-check.js';
import { answerVerificationCheck } from '../application/prechecks/verification-check.js';
import { asWords } from './provider/authored-body.js';
import { AnthropicProvider } from './provider/anthropic-provider.js';
import { CATALOGUE, PROPOSAL_ENTRY, cataloguePrecheckConfig } from './provider/catalogue.js';
import { PRICES, PRICES_TAKEN_ON } from './provider/prices.js';

/**
 * Three questions on a topic that is only a name, with the checks that need no database. For the owner to see what the models write before switching the
 * site on. Nothing is kept.
 */

const QUESTIONS = ['recall', 'application', 'several steps'] as const;
const RUN = '00000000-0000-8000-8000-000000000001';
const VERSION = '00000000-0000-8000-8000-000000000002';
const CONCEPT = '00000000-0000-8000-8000-000000000003';

export interface TryOptions {
  readonly apiKey: string;
  readonly topic: string;
  readonly validate: (content: AuthoredItemContent, facts: ProposalFacts) => ValidationReport;
  readonly write: (line: string) => void;
  readonly fetch?: typeof fetch;
}

/** What one call cost in dollars, at the price of the model that was asked. */
export function costOf(promptVersionId: string, usage: TokenUsage): number {
  const price = PRICES[CATALOGUE.find((entry) => entry.promptVersionId === promptVersionId)?.providerModelId ?? ''];
  if (price === undefined) return 0;
  return (
    (usage.inputTokens * price.input +
      usage.outputTokens * price.output +
      (usage.cacheReadTokens ?? 0) * price.cacheRead +
      (usage.cacheWriteTokens ?? 0) * price.cacheWrite) /
    1_000_000
  );
}

export async function tryGeneration(options: TryOptions): Promise<void> {
  const { topic, write } = options;
  const provider = new AnthropicProvider({ apiKey: options.apiKey, ...(options.fetch === undefined ? {} : { fetch: options.fetch }) });
  let dollars = 0;

  const judge: JudgementProvider = {
    async judge(request) {
      const answered = await provider.judge({ ...request, budgetScope: request.budgetScope });
      if (answered.ok) dollars += costOf(request.promptVersionId, answered.value.usage);
      return answered;
    },
  };
  const syllabus: SyllabusReader = {
    read: async () => ({ ok: true, value: { taxonomyVersionId: VERSION, state: 'published', concepts: [{ conceptIdentityId: CONCEPT, displayName: topic }] } }),
  };
  const config = cataloguePrecheckConfig();
  const checks: PrecheckRunner[] = [
    answerVerificationCheck({ judge, config: config.answer_verification }),
    syllabusScopeCheck({ syllabus, judge, config: config.syllabus_scope }),
    judgementCheck('item_solution_key_consistency', { judge, config: config.item_solution_key_consistency }),
    judgementCheck('distractor_validity', { judge, config: config.distractor_validity }),
    judgementCheck('ambiguity_clarity', { judge, config: config.ambiguity_clarity }),
    judgementCheck('safety_appropriateness', { judge, config: config.safety_appropriateness }),
  ];

  const written: string[] = [];
  for (const [index, thinking] of QUESTIONS.entries()) {
    write(`\n=== Question ${index + 1} of ${QUESTIONS.length} (${thinking})`);
    const proposed = await provider.propose({
      pin: { runId: RUN, modelVersionId: PROPOSAL_ENTRY.modelVersionId, promptVersionId: PROPOSAL_ENTRY.promptVersionId },
      budgetScope: { feature: 'generation', runId: RUN },
      grounding: [{ sourceId: 'topic', text: `Topic: ${topic}` }],
      task: {
        itemType: index === QUESTIONS.length - 1 ? 'NUMERIC' : 'SINGLE_CORRECT_MCQ',
        subject: 'as the topic has it',
        difficulty: 'moderate',
        thinking,
        alreadyWritten: written,
        conceptIdentityId: CONCEPT,
        taxonomyVersionId: VERSION,
      },
    });
    if (!proposed.ok) {
      write(`Not proposed: ${proposed.error.code}: ${proposed.error.message}`);
      continue;
    }
    dollars += costOf(PROPOSAL_ENTRY.promptVersionId, proposed.value.usage);
    const { itemType, body } = proposed.value;
    const said = asWords(body) as Record<string, unknown>;
    written.push(String(said['stem']));
    write(JSON.stringify({ stem: said['stem'], answer: said['responseSpec'], solution: said['solution'] }, null, 2));

    const analyses = (body['solution'] as { distractorAnalyses?: { optionId: string }[] } | undefined)?.distractorAnalyses ?? [];
    const report = options.validate(body as unknown as AuthoredItemContent, {
      asOf: new Date().toISOString(),
      solutionProvided: true,
      analysedDistractorOptionIds: analyses.map((one) => one.optionId),
    });
    write(`  the platform's own rules: ${report.maySubmit ? 'pass' : `fail: ${report.blocking.map((one) => one.message).join('; ')}`}`);

    const candidate = { pin: { runId: RUN, promptVersionId: PROPOSAL_ENTRY.promptVersionId }, content: { itemType, body } } as unknown as GenerationCandidate;
    for (const check of checks) {
      const outcome = await check.run(candidate, { principal: { kind: 'system', id: RUN }, correlationId: RUN } as never);
      write(`  ${check.check}: ${outcome.ok ? `${outcome.value.outcome}: ${outcome.value.detail}` : `did not run: ${outcome.error.message}`}`);
    }
  }
  write(`\nCost: about $${dollars.toFixed(3)} at the prices of ${PRICES_TAKEN_ON}. A call that failed part way is billed by the provider and not counted here.`);
}
