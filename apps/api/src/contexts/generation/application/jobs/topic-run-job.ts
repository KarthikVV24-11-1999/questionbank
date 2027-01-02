import type { PrincipalRef } from '@questionbank/domain-types';
import { dispositionOf, type GenerationCandidate } from '../../domain/generation-candidate.js';
import type { GenerationCandidateRepository } from '../../domain/repository-ports.js';
import type { ApplicationError } from '../authorization.js';
import type { ProposeCandidate, RunPrecheckBattery } from '../commands/generation-commands.js';
import type { Handler } from '../handler-registry.js';
import { GENERATION_PIPELINE_ROLE } from '../policies.js';
import type { ApplicationContext, Clock, IdentifierFactory } from '../ports.js';
import type { BatteryReport } from '../prechecks/battery.js';
import type { RunBoard, TopicRun, TopicSource } from '../topic-ports.js';

/** Varied across a run's questions so that ten of them do not test one thing ten times. */
export const KINDS_OF_THINKING = ['recall', 'application', 'several steps', 'a trap that a common mistake falls into'] as const;

/** How long a run may go without a sign of life before another instance takes it over. A single call can run for many minutes. */
export const LEASE_MS = 30 * 60_000;
export const RETRY_AFTER_MS = 2 * 60_000;
export const MAX_ATTEMPTS = 3;

export const PIPELINE_PRINCIPAL: PrincipalRef = Object.freeze({
  kind: 'system',
  id: '00000000-0000-7000-8000-000000000009',
  roleContext: [GENERATION_PIPELINE_ROLE],
}) as unknown as PrincipalRef;

export interface TopicRunDependencies {
  readonly board: RunBoard;
  readonly topics: TopicSource;
  readonly candidates: GenerationCandidateRepository;
  readonly propose: Handler<ProposeCandidate, GenerationCandidate>;
  readonly battery: Handler<RunPrecheckBattery, BatteryReport>;
  readonly clock: Clock;
  readonly identifiers: IdentifierFactory;
}

/** What went wrong with part of a run: `passing` is worth another try later, and the rest would go the same way again. */
interface Problem {
  readonly message: string;
  readonly passing: boolean;
}

const problemOf = (error: Pick<ApplicationError, 'kind' | 'message'>): Problem => ({ message: error.message, passing: error.kind === 'Unavailable' });

/**
 * Works one run that a person asked for: one lot of material for the topic, a proposal for each question still missing, and the checks on each one not yet
 * through them. A question that fails a check that blocks is turned down by the battery's own disposition; one that passes is left for the person.
 *
 * It picks up where it stopped. What is already proposed is not proposed again and a recorded check is not run again, so a restart or a busy provider costs
 * only the call that was in flight (DEC-M8-57).
 */
export class TopicRunJob {
  constructor(private readonly deps: TopicRunDependencies) {}

  /** The run it worked on, if one was waiting. */
  async runOnce(): Promise<string | undefined> {
    const claimed = await this.deps.board.claim(this.deps.clock.now(), LEASE_MS);
    if (claimed === undefined) return undefined;
    const { runId, attempt } = claimed;

    let problem: Problem | undefined;
    let made = 0;
    try {
      const run = await this.deps.board.run(runId);
      if (run === undefined) return undefined;
      problem = await this.#work(run);
      const held = await this.deps.candidates.findByRun(runId);
      made = held.ok ? held.value.length : 0;
    } catch (error) {
      problem = { message: error instanceof Error ? error.message : String(error), passing: true };
    }

    const now = this.deps.clock.now();
    if (problem?.passing === true && attempt < MAX_ATTEMPTS) {
      await this.deps.board.giveBack(runId, new Date(now.getTime() + RETRY_AFTER_MS), LEASE_MS);
    } else if (made > 0) {
      await this.deps.board.finish(runId, 'ready', problem?.message, now);
    } else {
      await this.deps.board.finish(runId, 'failed', problem?.message ?? 'no question could be written', now);
    }
    return runId;
  }

  async #work(run: TopicRun): Promise<Problem | undefined> {
    const context: ApplicationContext = { principal: PIPELINE_PRINCIPAL, correlationId: this.deps.identifiers.next() };
    const { request, runId } = run;

    const topic = await this.deps.topics.find(request.taxonomyVersionId, request.conceptIdentityId, context);
    if (!topic.ok) return problemOf(topic.error);
    const material = await this.deps.topics.material(topic.value);
    if (!material.ok) return problemOf(material.error);

    const held = await this.deps.candidates.findByRun(runId);
    if (!held.ok) return { message: held.error.message, passing: true };
    const candidates = [...held.value];

    let problem: Problem | undefined;
    for (let index = candidates.length; index < request.count; index += 1) {
      const proposed = await this.deps.propose.handle(
        {
          runId,
          grounding: material.value,
          task: {
            itemType: request.itemType,
            subject: request.subject,
            difficulty: request.difficulty,
            conceptIdentityId: request.conceptIdentityId,
            taxonomyVersionId: request.taxonomyVersionId,
            thinking: KINDS_OF_THINKING[index % KINDS_OF_THINKING.length],
            ...(candidates.length === 0 ? {} : { alreadyWritten: candidates.map((candidate) => candidate.content.body['stem']) }),
          },
        },
        context,
      );
      await this.deps.board.stillWorking(runId, this.deps.clock.now());
      if (proposed.ok) {
        candidates.push(proposed.value);
        continue;
      }
      problem = problemOf(proposed.error);
      // a provider that is busy, or a run with no budget left, would answer the next one the same way
      if (problem.passing || proposed.error.code === 'RUN_BUDGET_EXHAUSTED') break;
    }

    for (const candidate of candidates) {
      if (candidate.state !== 'proposed' || dispositionOf(candidate) !== 'undecided') continue;
      const report = await this.deps.battery.handle({ candidateId: candidate.candidateId }, context);
      await this.deps.board.stillWorking(runId, this.deps.clock.now());
      if (!report.ok) {
        problem = problemOf(report.error);
        continue;
      }
      const stuck = report.value.checks.find((check) => check.status === 'could_not_run');
      if (stuck !== undefined && report.value.disposition.status === 'undecided') {
        problem = { message: stuck.error?.message ?? 'a check could not run', passing: true };
      }
    }
    return problem;
  }
}
