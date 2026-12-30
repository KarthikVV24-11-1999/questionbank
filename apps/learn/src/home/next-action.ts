import type { PracticeAvailabilityDto } from '../api/schemas.js';
import type { LearningApi } from '../api/learning-api.js';

/**
 * The one thing a learner is told to do next (M7-57, DEC-M7-33). It is chosen from what the server answers and by nothing else: what is due and what is weakest
 * are the server's answers (the review plan's order, the remediation route's order), and this module holds no threshold, no count and no score.
 *
 * The order is the roadmap's: **a concept escalated to remediation first**, because it is the one the schedule has stopped repeating; then what is
 * due, most overdue first as the plan gives it; then the weakest concept, if the screen has been told which taxonomy to ask about; then the report of
 * the last sitting, if there is one. A concept whose escalation was resolved is not in the plan (D85), so it is not here.
 *
 * **A learner who has answered nothing is offered the diagnostic** (M8-32, FR-STU-03, DEC-M8-19 in docs/IMPLEMENTATION-DECISIONS.md): after those three, which all come from evidence and so are empty for such a learner, and before the report of a sitting. They are offered
 * it when they have declared what they have studied and the map of their exam's syllabus holds no answer yet; with no scope declared there is nothing to take a short run across, and with any answer on the map
 * they have already begun. The decision is made here and nowhere else: the server knows a breadth strategy and not a diagnostic. If the map cannot be read the invitation is left out, because it must never be why home does not open.
 *
 * **Only a topic that can be practised now is recommended** (DEC-M8-50): a topic with no question ready is passed over for the next, and the first one passed over is named as waiting for more, so
 * that a learner is not left to think it was forgotten.
 *
 * The sources are asked in that order and the asking stops at the first that has an answer: a learner with an escalation has no use for the others.
 */
/** A topic and the syllabus version it belongs to. */
export interface TopicWaiting {
  readonly conceptIdentityId: string;
  readonly taxonomyVersionId: string;
}

export type NextAction = (
  | {
      readonly kind: 'practise';
      readonly why: 'escalated' | 'due' | 'weakest';
      readonly conceptIdentityId: string;
      readonly taxonomyVersionId: string;
      /** The other topics of the same order, offered by name if this one has nothing new when the button is pressed. */
      readonly then: readonly string[];
      /** How many questions are ready on it, or null where that could not be asked. */
      readonly ready: number | null;
    }
  | { readonly kind: 'diagnostic' }
  | { readonly kind: 'read-report'; readonly attemptId: string }
  | { readonly kind: 'nothing' }
) & {
  /** The topic that would have been recommended first and has nothing to give now. */
  readonly waiting?: TopicWaiting;
};

export interface NextActionSources {
  readonly learning: Pick<LearningApi, 'getReviewPlan' | 'suggestRemediation' | 'getConceptMap' | 'getReport'>;
  /** How many questions are ready on each topic. */
  readonly availability: (conceptIdentityIds: readonly string[]) => Promise<PracticeAvailabilityDto>;
  /** Which taxonomy to ask the remediation route about; absent, "weakest" cannot be asked and is skipped. */
  readonly taxonomyVersionId: string | null;
  /** Whether the learner has declared what they have studied: without it a diagnostic has nothing to be taken across. */
  readonly declaredScope?: boolean;
  /** The attempt this device last sat, whose report is looked for last. */
  readonly lastAttemptId: string | null;
}

/** Whether a failure is the server saying there is no such thing, as opposed to the server being out of reach. */
export function isNotFound(error: unknown): boolean {
  return (error as { problem?: { status?: unknown } }).problem?.status === 404;
}

/** The topics of an order other than the one taken, each once. */
function others(order: readonly string[], taken: string): readonly string[] {
  return [...new Set(order)].filter((topic) => topic !== taken);
}

export async function chooseNextAction(sources: NextActionSources): Promise<NextAction> {
  let waiting: TopicWaiting | undefined;
  const told = (action: NextAction): NextAction => (waiting === undefined ? action : { ...action, waiting });

  /** The first of these, in their order, that has a question ready; where it cannot be asked, the first of them. */
  const firstReady = async (candidates: readonly (TopicWaiting & { readonly why: 'escalated' | 'due' | 'weakest' })[], order: readonly string[]): Promise<NextAction | null> => {
    const top = candidates[0];
    if (top === undefined) return null;
    const found = await sources.availability([...new Set(candidates.map((candidate) => candidate.conceptIdentityId))].slice(0, 100)).catch(() => null);
    const readyOn = new Map((found?.topics ?? []).map((topic) => [topic.conceptIdentityId, topic.ready]));
    const chosen = found === null ? top : candidates.find((candidate) => (readyOn.get(candidate.conceptIdentityId) ?? 0) > 0);
    if (chosen !== top) waiting ??= { conceptIdentityId: top.conceptIdentityId, taxonomyVersionId: top.taxonomyVersionId };
    if (chosen === undefined) return null;
    return told({
      kind: 'practise',
      why: chosen.why,
      conceptIdentityId: chosen.conceptIdentityId,
      taxonomyVersionId: chosen.taxonomyVersionId,
      then: others(order, chosen.conceptIdentityId),
      ready: readyOn.get(chosen.conceptIdentityId) ?? null,
    });
  };

  const plan = await sources.learning.getReviewPlan();
  const planned = [
    ...plan.escalated.map((entry) => ({ why: 'escalated' as const, conceptIdentityId: entry.conceptIdentityId, taxonomyVersionId: entry.taxonomyVersionId })),
    ...plan.due.map((entry) => ({ why: 'due' as const, conceptIdentityId: entry.conceptIdentityId, taxonomyVersionId: entry.taxonomyVersionId })),
  ];
  const fromPlan = await firstReady(planned, planned.map((entry) => entry.conceptIdentityId));
  if (fromPlan !== null) return fromPlan;

  if (sources.taxonomyVersionId !== null) {
    const taxonomyVersionId = sources.taxonomyVersionId;
    const weakest = await sources.learning.suggestRemediation(taxonomyVersionId);
    const fromWeakest = await firstReady(weakest.map((conceptIdentityId) => ({ why: 'weakest' as const, conceptIdentityId, taxonomyVersionId })), weakest);
    if (fromWeakest !== null) return fromWeakest;
  }

  if (sources.declaredScope === true && sources.taxonomyVersionId !== null) {
    const map = await sources.learning.getConceptMap().catch(() => null);
    if (map !== null && map.assessedCount === 0) return told({ kind: 'diagnostic' });
  }

  if (sources.lastAttemptId !== null) {
    try {
      await sources.learning.getReport(sources.lastAttemptId);
      return told({ kind: 'read-report', attemptId: sources.lastAttemptId });
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
  return told({ kind: 'nothing' });
}
