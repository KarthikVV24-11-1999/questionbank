import type { LearningApi, ProfileApi } from '../api/learning-api.js';
import { chooseNextAction, type NextAction, type NextActionSources } from '../home/next-action.js';
import { pinsOf, type ExamPins } from '../home/exam-pins.js';
import { nameTopicsSoftly, topicName } from '../names/topic-names.js';

/**
 * What the end of a practice run says besides how many were right: which topic each question was on, and the one thing to do next.
 *
 * **Both come from Learning and neither from the signed package**, which names no topic and must not: a package is the same bytes for any learner and is checked by a signature. The topic of a question is
 * what `getPace` says of it (its analysed slots, and the ones with no answer), keyed by the slot and named in the syllabus's words; a question it says nothing of is listed without one, and a failure to read any of it leaves the result as it was, with the count. The next action is `chooseNextAction`, the one rule the home screen uses, so the two never
 * disagree about what to do next.
 */
export interface PracticeReview {
  /** Topic names by slot, for the questions that have one. */
  readonly topicOf: ReadonlyMap<string, string>;
  /** The one thing to do next, with the name of its topic where it is about one; `null` when it could not be worked out. */
  readonly next: { readonly action: NextAction; readonly topic: string | null } | null;
  /** The learner's exam, which the next practice is made under; `null` where it could not be read or none is chosen. */
  readonly exam: ExamPins | null;
}

export type ReviewReads = Pick<LearningApi, 'getPace' | 'conceptNames' | 'getReviewPlan' | 'suggestRemediation' | 'getConceptMap' | 'getReport'>;

export async function loadReview(learning: ReviewReads, profiles: Pick<ProfileApi, 'getProfile'> | undefined, attemptId: string, availability: NextActionSources['availability']): Promise<PracticeReview> {
  const pace = await learning.getPace(attemptId).catch(() => null);
  const taxonomyOf = new Map((pace?.concepts ?? []).map((concept) => [concept.conceptIdentityId, concept.taxonomyVersionId]));
  const answered = (pace?.slots ?? []).flatMap((slot) => {
    const taxonomyVersionId = taxonomyOf.get(slot.conceptIdentityId);
    return taxonomyVersionId === undefined ? [] : [{ slotRef: slot.slotRef, taxonomyVersionId, conceptIdentityId: slot.conceptIdentityId }];
  });
  // a question with no answer is on a topic all the same, and is listed with it
  const asked = [...answered, ...(pace?.unanswered ?? [])];
  const names = await nameTopicsSoftly(learning, asked.map(({ taxonomyVersionId, conceptIdentityId }) => ({ taxonomyVersionId, conceptIdentityId })));
  const topicOf = new Map(asked.filter((slot) => names.has(slot.conceptIdentityId)).map((slot) => [slot.slotRef, topicName(names, slot.conceptIdentityId)]));

  const profile = profiles === undefined ? null : await profiles.getProfile().catch(() => null);
  const exam = pinsOf(profile);
  const action = await chooseNextAction({ learning, availability, taxonomyVersionId: exam?.taxonomyVersionId ?? null, lastAttemptId: attemptId }).catch(() => null);
  if (action === null) return { topicOf, next: null, exam };
  const actionNames = action.kind === 'practise' ? await nameTopicsSoftly(learning, [{ taxonomyVersionId: action.taxonomyVersionId, conceptIdentityId: action.conceptIdentityId }]) : null;
  return { topicOf, next: { action, topic: action.kind === 'practise' && actionNames?.has(action.conceptIdentityId) ? topicName(actionNames, action.conceptIdentityId) : null }, exam };
}
