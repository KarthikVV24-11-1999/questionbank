import { ROLES } from '../../../../platform/auth/roles.js';
import { givenRecently } from '../../domain/practice-selection.js';
import type { AttemptRepository } from '../../domain/repository-ports.js';
import { err, ok, type Result } from '../../domain/result.js';
import { applicationError, fromAssessment, type ApplicationError } from '../authorization.js';
import type { Handler } from '../handler-registry.js';
import { GET_PRACTICE_AVAILABILITY_POLICY } from '../policies.js';
import type { ApplicationContext, Clock, FormCorpus } from '../ports.js';
import { gate } from './attempt-handlers.js';

/** The most topics one request asks about: a chapter's worth and more. */
export const MAX_AVAILABILITY_TOPICS = 100;

/**
 * **How many questions there are to practise on each topic asked about** (the learner's own view): `published` is all there are, `ready` those a run would be given now, which leaves out the ones given in
 * the last week. A screen uses it so as not to offer a topic it cannot give, to say when a run will be short, and to say how many there are when a learner has had them all. The totals count a question
 * about two of the topics once, as a run over them would give it once. It names no question.
 */
export interface GetPracticeAvailability {
  readonly conceptIdentityIds: readonly string[];
}

export interface TopicAvailability {
  readonly conceptIdentityId: string;
  readonly published: number;
  readonly ready: number;
}

export interface PracticeAvailabilityView {
  readonly topics: readonly TopicAvailability[];
  readonly published: number;
  readonly ready: number;
}

export interface PracticeAvailabilityDependencies {
  readonly attempts: Pick<AttemptRepository, 'lastGivenTo'>;
  readonly corpus: FormCorpus;
  readonly clock: Clock;
}

const PRINCIPAL = { kind: 'system' as const, id: '00000000-0000-4000-8000-0000000000f2', roleContext: [ROLES.system] };

export class GetPracticeAvailabilityHandler implements Handler<GetPracticeAvailability, PracticeAvailabilityView> {
  readonly name = 'GetPracticeAvailability';
  readonly policy = GET_PRACTICE_AVAILABILITY_POLICY;

  constructor(private readonly deps: PracticeAvailabilityDependencies) {}

  async handle(query: GetPracticeAvailability, context: ApplicationContext): Promise<Result<PracticeAvailabilityView, ApplicationError>> {
    const denied = gate(this.policy, context);
    if (denied !== null) return err(denied);
    const asked = [...new Set(query.conceptIdentityIds)];
    if (asked.length < 1 || asked.length > MAX_AVAILABILITY_TOPICS) {
      return err(applicationError('Validation', 'AVAILABILITY_QUERY_INVALID', `between 1 and ${MAX_AVAILABILITY_TOPICS} topics`, 'conceptIdentityIds'));
    }
    const loaded = await this.deps.corpus.load({}, { principal: PRINCIPAL, correlationId: context.correlationId });
    if (!loaded.ok) return loaded;
    const seen = await this.deps.attempts.lastGivenTo(context.principal.id);
    if (!seen.ok) return err(fromAssessment(seen.error));
    const now = this.deps.clock.now().toISOString();
    // the same questions a run would be picked from: published, and never an anchor
    const offered = loaded.value.candidates.filter((candidate) => candidate.isPublished && !candidate.isAnchor);
    const count = (topics: ReadonlySet<string>): { published: number; ready: number } => {
      const items = new Set(offered.filter((candidate) => candidate.conceptIdentityIds.some((concept) => topics.has(concept))).map((candidate) => candidate.itemId));
      return { published: items.size, ready: [...items].filter((itemId) => !givenRecently(seen.value.get(itemId), now)).length };
    };
    return ok(
      Object.freeze({
        topics: Object.freeze(asked.map((conceptIdentityId) => Object.freeze({ conceptIdentityId, ...count(new Set([conceptIdentityId])) }))),
        ...count(new Set(asked)),
      }),
    );
  }
}
