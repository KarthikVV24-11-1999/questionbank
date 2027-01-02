import type { Pool } from 'pg';
import type { PrincipalRef } from '@questionbank/domain-types';
import type { AuthoredItemContent, ProposalFacts, ValidationReport } from '../../content/public/index.js';
import { EVALUATION_FEATURE, GENERATION_FEATURE, periodOf } from '../domain/ai-budget.js';
import { createGenerationCandidate } from '../domain/generation-candidate.js';
import { BLOCKING_PRECHECKS } from '../domain/precheck-vocabulary.js';
import { ok } from '../domain/result.js';
import { RecordEvaluationRunHandler } from '../application/handlers/run-handlers.js';
import type { ApplicationContext, AuditRecorder, Clock, IdentifierFactory, JudgementProvider, SyllabusReader } from '../application/ports.js';
import { buildPrechecks } from '../application/prechecks/index.js';
import { PostgresAISpendLedger } from './ai-spend-ledger.repository.js';
import { PostgresEvaluationRunRepository } from './evaluation-run.repository.js';
import { CATALOGUE, PROPOSAL_ENTRY, cataloguePrecheckConfig } from './provider/catalogue.js';
import { TOKENS_PER_QUESTION } from './provider/prices.js';
import { PostgresRunBoard } from './run-board.repository.js';
import { STARTER_CONCEPT, STARTER_CORPUS, STARTER_SET, STARTER_TAXONOMY, type StarterItem } from './starter-set.js';
import { PostgresVersionRegistry } from './version-registry.repository.js';

/**
 * Runs the checks that block over the starter set and, if they did well enough, records that every model and prompt a run uses has passed (DEC-M8-54). The gate
 * of F31 then lets a run name them. What the calls cost goes to the spend ledger and counts against the month's limit.
 */

export const LEAST_BAD_CAUGHT = 0.95;
export const LEAST_GOOD_PASSED = 0.8;

const NOT_A_RUN = '00000000-0000-8000-8000-00000000000e';

export interface EvaluationOptions {
  readonly pool: Pool;
  readonly clock: Clock;
  readonly identifiers: IdentifierFactory;
  readonly audit: AuditRecorder;
  readonly provider: JudgementProvider;
  readonly validate: (content: AuthoredItemContent, facts: ProposalFacts) => ValidationReport;
  /** Who the evaluation is recorded as. */
  readonly publisher: PrincipalRef;
  readonly write: (line: string) => void;
  readonly items?: readonly StarterItem[];
}

export interface EvaluationReport {
  /** `recorded`: it passed and was written down. `below`: it was measured and was not good enough. `stopped`: it could not be measured. */
  readonly outcome: 'recorded' | 'below' | 'stopped';
  readonly caught?: number;
  readonly passed?: number;
}

export async function evaluateStarterSet(options: EvaluationOptions): Promise<EvaluationReport> {
  const { pool, clock, write } = options;
  const items = options.items ?? STARTER_SET;
  const stopped = (why: string): EvaluationReport => {
    write(`Stopped: ${why}. Nothing is recorded.`);
    return { outcome: 'stopped' };
  };

  const registry = new PostgresVersionRegistry(pool);
  for (const entry of CATALOGUE) {
    const model = await registry.findModelVersion(entry.modelVersionId);
    const prompt = await registry.findPromptVersion(entry.promptVersionId);
    if (!model.ok || !prompt.ok) return stopped('the model and prompt versions are not published here; run the seed command first');
  }

  const ledger = new PostgresAISpendLedger(pool);
  const judge: JudgementProvider = {
    async judge(request) {
      // charged to the evaluation and to no run; the room for it in the month was asked about before each question
      const answered = await options.provider.judge({ ...request, budgetScope: { feature: EVALUATION_FEATURE, runId: NOT_A_RUN } });
      if (answered.ok) {
        const recorded = await ledger.append({
          ledgerId: options.identifiers.next(),
          feature: EVALUATION_FEATURE,
          runId: null,
          modelVersionId: request.modelVersionId,
          promptVersionId: request.promptVersionId,
          kind: 'judge',
          usage: answered.value.usage,
          occurredAt: clock.now().toISOString(),
        });
        if (!recorded.ok) throw new Error(`the spend could not be recorded: ${recorded.error.message}`);
      }
      return answered;
    },
  };

  // the syllabus the set is written against: one topic at a time, each item's own
  let topic = '';
  const syllabus: SyllabusReader = {
    read: async () => ok({ taxonomyVersionId: STARTER_TAXONOMY, state: 'published', concepts: [{ conceptIdentityId: STARTER_CONCEPT, displayName: topic }] }),
  };
  const { runners } = buildPrechecks({
    registry,
    judge,
    syllabus,
    // duplicates are advisory and are not among the checks run here, so nothing asks for them
    content: { validate: options.validate, duplicates: async () => ok({ exactMatches: [], skeletonMatches: [], trigramMatches: [] } as never) },
    clock,
    config: cataloguePrecheckConfig(),
  });
  const blocking = runners.filter((runner) => (BLOCKING_PRECHECKS as readonly string[]).includes(runner.check));

  const board = new PostgresRunBoard(pool, BLOCKING_PRECHECKS);
  const context: ApplicationContext = { principal: options.publisher, correlationId: options.identifiers.next() };
  let caught = 0;
  let passed = 0;

  for (const item of items) {
    const month = await board.month(GENERATION_FEATURE, periodOf(clock.now().toISOString()) as string);
    if (month.limitTokens === undefined) return stopped('this month has no limit yet; set one on the Generate page first');
    if (month.committedTokens + TOKENS_PER_QUESTION > month.limitTokens) return stopped("this month's limit has too little left; raise it on the Generate page");

    topic = item.topic;
    const candidate = createGenerationCandidate({
      candidateId: options.identifiers.next(),
      pin: { runId: NOT_A_RUN, modelVersionId: PROPOSAL_ENTRY.modelVersionId, promptVersionId: PROPOSAL_ENTRY.promptVersionId },
      content: { itemType: item.itemType, body: item.body },
      confidence: 1,
      verdicts: [],
    });
    if (!candidate.ok) return stopped(`the starter question ${item.name} could not be read: ${candidate.error.message}`);

    const failed: string[] = [];
    for (const runner of blocking) {
      const result = await runner.run(candidate.value, context);
      if (!result.ok) return stopped(`${runner.check} could not run on ${item.name}: ${result.error.message}`);
      if (result.value.outcome === 'fail') failed.push(`${runner.check}: ${result.value.detail ?? ''}`);
    }
    if (item.fault !== undefined && failed.length > 0) caught += 1;
    if (item.fault === undefined && failed.length === 0) passed += 1;
    const wrong = item.fault === undefined ? failed.length > 0 : failed.length === 0;
    write(`${wrong ? 'MISSED' : 'right '}  ${item.name}${wrong ? `  ${item.fault === undefined ? failed.join('; ') : 'passed every check'}` : ''}`);
  }

  const bad = items.filter((item) => item.fault !== undefined).length;
  const good = items.length - bad;
  write(`\nBad questions caught: ${caught} of ${bad}. Good questions passed: ${passed} of ${good}.`);
  const catchRate = bad === 0 ? 0 : caught / bad;
  const acceptance = good === 0 ? 0 : passed / good;
  if (catchRate < LEAST_BAD_CAUGHT || acceptance < LEAST_GOOD_PASSED) {
    write(`Not good enough: ${LEAST_BAD_CAUGHT * 100}% of the bad ones must be caught and ${LEAST_GOOD_PASSED * 100}% of the good ones must pass. Nothing is recorded.`);
    return { outcome: 'below', caught: catchRate, passed: acceptance };
  }

  const record = new RecordEvaluationRunHandler({
    evaluations: new PostgresEvaluationRunRepository(pool),
    clock,
    identifiers: options.identifiers,
    audit: options.audit,
  } as ConstructorParameters<typeof RecordEvaluationRunHandler>[0]);
  const subjects = [
    ...[...new Set(CATALOGUE.map((entry) => entry.modelVersionId))].map((versionId) => ({ kind: 'model' as const, versionId })),
    ...CATALOGUE.map((entry) => ({ kind: 'prompt' as const, versionId: entry.promptVersionId })),
  ];
  for (const subject of subjects) {
    const recorded = await record.handle({ subject, corpus: STARTER_CORPUS, scores: { verification_catch_rate: catchRate, generation_acceptance: acceptance } }, context);
    if (!recorded.ok) return stopped(recorded.error.message);
  }
  write(`Recorded as passing for ${subjects.length} model and prompt versions. Questions can now be generated.`);
  return { outcome: 'recorded', caught: catchRate, passed: acceptance };
}
