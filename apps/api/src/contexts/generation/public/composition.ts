import type { Pool } from 'pg';
import type { DynamicModule } from '@nestjs/common';
import type {
  AuthoredItemContent,
  CreateItemDraft,
  CreateSolutionDraft,
  DeliveryItemView,
  DeliverySolutionView,
  DuplicateCandidatesResult,
  GetDuplicateCandidatesForProposal,
  GetPublishedItemVersion,
  GetPublishedSolution,
  ListPublishedCatalogue,
  ProposalFacts,
  PublishedCatalogueView,
  SubmitQuestionForReview,
  ValidationReport,
} from '../../content/public/index.js';
import type { ConceptPrerequisiteView, GetConceptPrerequisites, GetTaxonomyVersion, TaxonomyVersionDetailView } from '../../curriculum/public/index.js';
import { PIPELINE_PRINCIPAL, TopicRunJob } from '../application/jobs/topic-run-job.js';
import type { GenerationTariff } from '../application/topic-ports.js';
import { BLOCKING_PRECHECKS } from '../domain/precheck-vocabulary.js';
import { CATALOGUE_TARIFF } from '../infrastructure/provider/tariff.js';
import { PostgresRunBoard } from '../infrastructure/run-board.repository.js';
import { PublishedTopicSource } from '../infrastructure/topic-source.js';
import type { PrincipalResolver } from '../api/generation.controller.js';
import { GenerationModule } from '../api/generation.module.js';
import { MeteredProvider } from '../application/metered-provider.js';
import { composeGenerationHandlers } from '../application/compose-handlers.js';
import type { AuditRecorder, Clock, IdentifierFactory, JudgementProvider, ProposalProvider } from '../application/ports.js';
import { buildPrechecks, unconfiguredPrechecks } from '../application/prechecks/index.js';
import type { PrecheckConfig } from '../application/prechecks/judge.js';
import { ContentCommandAuthoring, type CommandHandler } from '../infrastructure/content-command-authoring.js';
import { ContentProposalChecker } from '../infrastructure/content-proposal-checks.js';
import { CurriculumSyllabusReader } from '../infrastructure/curriculum-syllabus-reader.js';
import { PostgresEvaluationRunRepository } from '../infrastructure/evaluation-run.repository.js';
import { PostgresAISpendLedger } from '../infrastructure/ai-spend-ledger.repository.js';
import { PostgresAIBudgetRepository } from '../infrastructure/ai-budget.repository.js';
import { PostgresGenerationCandidateRepository } from '../infrastructure/generation-candidate.repository.js';
import { PostgresGenerationRunRepository } from '../infrastructure/generation-run.repository.js';
import { UnconfiguredProvider } from '../infrastructure/provider/unconfigured-provider.js';
import { AnthropicProvider } from '../infrastructure/provider/anthropic-provider.js';
import { cataloguePrecheckConfig } from '../infrastructure/provider/catalogue.js';
import { PostgresVersionRegistry } from '../infrastructure/version-registry.repository.js';

/**
 * The composition seam (DEC-M0-5, ADR-0015), following `contexts/content/public/composition.ts`.
 * `register` builds generation's repositories, its adapters over content and
 * curriculum, and its handlers, and returns the module that carries them.
 *
 * **Generation holds no content or curriculum code.** What it calls in those
 * contexts arrives in `deps` as handlers they chose to hand over
 * (`contentForGeneration`, `curriculumForGeneration` in their own seams), declared
 * here by the shape generation needs of them and nothing else (ADR-0025). The root
 * passes one context's output to the other's input and decides nothing.
 *
 * **The provider is optional, and absent means unconfigured.** A deployment with a
 * provider key gets the live adapter (`liveGeneration`); one without is composed with
 * `UnconfiguredProvider`, which answers every call as unavailable. The recorded adapter
 * is a test fixture and the root never chooses it — a test passes it in.
 *
 * **The pre-check configuration is optional, and absent means nothing can be
 * accepted.** Present, it is validated here when the battery is built, and one that
 * cannot be right refuses boot (`InvalidPrecheckConfigurationError`) rather than
 * producing a battery that fails at its first check.
 */
export { tryGeneration } from '../infrastructure/try-generation.js';
export { evaluateStarterSet } from '../infrastructure/evaluate-starter-set.js';

/**
 * What a deployment composes generation with, given its provider key: Claude and the registry rows its checks run under, or nothing at all without a key.
 * A pre-check configuration the deployment supplies itself still wins.
 */
export function liveGeneration(
  apiKey: string | undefined,
  precheckConfig?: GenerationCompositionDeps['precheckConfig'],
): Pick<GenerationCompositionDeps, 'provider' | 'precheckConfig'> {
  if (apiKey === undefined) return precheckConfig === undefined ? {} : { precheckConfig };
  return { provider: new AnthropicProvider({ apiKey }), precheckConfig: precheckConfig ?? cataloguePrecheckConfig() };
}

export interface GenerationCompositionDeps {
  readonly pool: Pool;
  readonly clock: Clock;
  readonly identifiers: IdentifierFactory;
  readonly audit: AuditRecorder;
  readonly principals: PrincipalResolver;
  /** Content's handlers generation may call — content's `contentForGeneration`, passed through. */
  readonly content: {
    readonly createDraft: CommandHandler<CreateItemDraft, { readonly itemId: string; readonly versions: readonly { readonly versionId: string }[] }>;
    readonly createSolution: CommandHandler<CreateSolutionDraft, unknown>;
    readonly submitForReview: CommandHandler<SubmitQuestionForReview, unknown>;
    readonly duplicatesForProposal: CommandHandler<GetDuplicateCandidatesForProposal, DuplicateCandidatesResult>;
    readonly validateProposal: (content: AuthoredItemContent, facts: ProposalFacts) => ValidationReport;
    readonly listCatalogue: CommandHandler<ListPublishedCatalogue, PublishedCatalogueView>;
    readonly itemVersion: CommandHandler<GetPublishedItemVersion, DeliveryItemView>;
    readonly solution: CommandHandler<GetPublishedSolution, DeliverySolutionView>;
  };
  /** Curriculum's read generation may call — curriculum's `curriculumForGeneration`, passed through. */
  readonly curriculum: {
    readonly taxonomyVersion: CommandHandler<GetTaxonomyVersion, TaxonomyVersionDetailView>;
    readonly prerequisites: CommandHandler<GetConceptPrerequisites, ConceptPrerequisiteView>;
  };
  /** The versions and prices a run is asked for under; the catalogue's unless a test says otherwise. */
  readonly tariff?: GenerationTariff;
  readonly provider?: ProposalProvider & JudgementProvider;
  readonly precheckConfig?: Readonly<Record<string, { readonly modelVersionId: string; readonly promptVersionId: string }>>;
}

const REQUIRED_DEPS_KEYS = [
  'pool',
  'clock',
  'identifiers',
  'audit',
  'principals',
  'content',
  'curriculum',
] as const satisfies readonly (keyof GenerationCompositionDeps)[];

/** The background work: the runs people have asked for, one at a time. A site with no provider has none. */
export function generationJobs(deps: GenerationCompositionDeps): readonly { readonly name: string; readonly everyMs: number; run(now: Date): Promise<void> }[] {
  if (deps.provider === undefined || deps.precheckConfig === undefined) return [];
  const { job } = assemble(deps);
  return [{ name: 'generation.topic-runs', everyMs: 5_000, run: async () => void (await job.runOnce()) }];
}

export function register(deps: GenerationCompositionDeps): DynamicModule {
  const { registry } = assemble(deps);
  return GenerationModule.register({ registry, principals: deps.principals });
}

function assemble(deps: GenerationCompositionDeps) {
  for (const key of REQUIRED_DEPS_KEYS) {
    if (deps[key] === undefined) {
      throw new Error(`generation composition is missing required dependency: ${key}`);
    }
  }

  const runs = new PostgresGenerationRunRepository(deps.pool);
  const evaluations = new PostgresEvaluationRunRepository(deps.pool);
  // Everything that calls a provider — the proposer and every judged check — gets the *metered* one, so
  // there is no path to the adapter that does not check the run's budget before the call and write its
  // spend to the ledger after it (M5-42). The adapter itself is never handed to a handler.
  const provider = new MeteredProvider({
    inner: deps.provider ?? new UnconfiguredProvider(),
    runs,
    evaluations,
    ledger: new PostgresAISpendLedger(deps.pool),
    clock: deps.clock,
    identifiers: deps.identifiers,
  });
  const prechecks =
    deps.precheckConfig === undefined
      ? unconfiguredPrechecks()
      : buildPrechecks({
          registry: new PostgresVersionRegistry(deps.pool),
          judge: provider,
          syllabus: new CurriculumSyllabusReader(deps.curriculum.taxonomyVersion),
          content: new ContentProposalChecker({ validate: deps.content.validateProposal, duplicates: deps.content.duplicatesForProposal }),
          clock: deps.clock,
          // Shape was checked by config; the registry ids and distinct prompts are checked by buildPrechecks, which refuses boot on a failure.
          config: deps.precheckConfig as PrecheckConfig,
        });

  const candidates = new PostgresGenerationCandidateRepository(deps.pool);
  const board = new PostgresRunBoard(deps.pool, BLOCKING_PRECHECKS);
  const topics = new PublishedTopicSource({
    taxonomyVersion: deps.curriculum.taxonomyVersion,
    prerequisites: deps.curriculum.prerequisites,
    catalogue: deps.content.listCatalogue,
    itemVersion: deps.content.itemVersion,
    solution: deps.content.solution,
    rejectionReasons: (conceptIdentityId, limit) => board.rejectionReasons(conceptIdentityId, limit),
    // reading only: the published catalogue is the Publisher's and the system's to list, and the pipeline's own role is not given it
    reader: { ...PIPELINE_PRINCIPAL, roleContext: ['content_ops', 'system'] },
  });
  const registry = composeGenerationHandlers({
    runs,
    evaluations,
    budgets: new PostgresAIBudgetRepository(deps.pool),
    candidates,
    switchedOn: deps.provider !== undefined && deps.precheckConfig !== undefined,
    topics,
    board,
    tariff: deps.tariff ?? CATALOGUE_TARIFF,
    clock: deps.clock,
    identifiers: deps.identifiers,
    audit: deps.audit,
    provider,
    content: new ContentCommandAuthoring({
      createDraft: deps.content.createDraft,
      createSolution: deps.content.createSolution,
      submitForReview: deps.content.submitForReview,
    }),
    ...prechecks,
  });

  const job = new TopicRunJob({
    board,
    topics,
    candidates,
    propose: registry.get('ProposeCandidate') as never,
    battery: registry.get('RunPrecheckBattery') as never,
    clock: deps.clock,
    identifiers: deps.identifiers,
  });
  return { registry, job };
}
