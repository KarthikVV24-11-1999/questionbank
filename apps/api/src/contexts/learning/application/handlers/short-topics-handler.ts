import { ROLES } from '../../../../platform/auth/roles.js';
import { err, ok, type Result } from '../../domain/result.js';
import { authorize, policy, type ApplicationError } from '../authorization.js';
import type { ApplicationContext, CurriculumSource, NeededTopicReader, PublishedQuestionCounts } from '../ports.js';

/**
 * `ListTopicsShortOfQuestions` — the topics students are told to practise that have too few published questions to practise them with, for the people who add questions.
 *
 * A topic is one students need when a student's mastery of it is weak or developing, which is what their home screen recommends from. No student is named: the answer says how
 * many, and nothing about who.
 */
export const LIST_TOPICS_SHORT_OF_QUESTIONS_POLICY = policy('ListTopicsShortOfQuestions', [ROLES.author, ROLES.contentOps, ROLES.admin]);

/** A full practice run is ten questions; under that, a student is given a short one. */
export const ENOUGH_QUESTIONS = 10;

export interface ShortTopic {
  readonly conceptIdentityId: string;
  readonly name: string;
  readonly path: readonly string[];
  readonly students: number;
  readonly published: number;
}

export interface ShortTopicDependencies {
  readonly needed: NeededTopicReader;
  readonly questions: PublishedQuestionCounts;
  readonly curriculum: CurriculumSource;
}

export class ListTopicsShortOfQuestionsHandler {
  readonly name = 'ListTopicsShortOfQuestions';
  readonly policy = LIST_TOPICS_SHORT_OF_QUESTIONS_POLICY;

  constructor(private readonly deps: ShortTopicDependencies) {}

  async handle(_query: Record<string, never>, context: ApplicationContext): Promise<Result<{ readonly topics: readonly ShortTopic[] }, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);
    const needed = await this.deps.needed.neededTopics();
    if (!needed.ok) return err(needed.error);
    if (needed.value.length === 0) return ok(Object.freeze({ topics: Object.freeze([]) }));
    const counts = await this.deps.questions.publishedByConcept(needed.value.map((topic) => topic.conceptIdentityId), context);
    if (!counts.ok) return err(counts.error);
    const short = needed.value.filter((topic) => (counts.value.get(topic.conceptIdentityId) ?? 0) < ENOUGH_QUESTIONS);

    const topics: ShortTopic[] = [];
    for (const taxonomyVersionId of new Set(short.map((topic) => topic.taxonomyVersionId))) {
      const here = short.filter((topic) => topic.taxonomyVersionId === taxonomyVersionId);
      const named = await this.deps.curriculum.conceptNames(taxonomyVersionId, here.map((topic) => topic.conceptIdentityId), context);
      if (!named.ok) return err(named.error);
      const names = new Map(named.value.map((concept) => [concept.conceptIdentityId, concept]));
      for (const topic of here) {
        const concept = names.get(topic.conceptIdentityId);
        if (concept === undefined) continue;
        topics.push(Object.freeze({ conceptIdentityId: topic.conceptIdentityId, name: concept.name, path: concept.path, students: topic.students, published: counts.value.get(topic.conceptIdentityId) ?? 0 }));
      }
    }
    // the ones with least to give come first, and among those the ones most students need
    topics.sort((a, b) => a.published - b.published || b.students - a.students || a.name.localeCompare(b.name));
    return ok(Object.freeze({ topics: Object.freeze(topics) }));
  }
}
