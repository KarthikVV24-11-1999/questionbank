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
 * The sources are asked in that order and the asking stops at the first that has an answer: a learner with an escalation has no use for the others.
 */
export type NextAction =
  | {
      readonly kind: 'practise';
      readonly why: 'escalated' | 'due' | 'weakest';
      readonly conceptIdentityId: string;
      readonly taxonomyVersionId: string;
      /** The topics after this one, in the same order, which the button offers if this one has no question left to give. */
      readonly then: readonly string[];
    }
  | { readonly kind: 'diagnostic' }
  | { readonly kind: 'read-report'; readonly attemptId: string }
  | { readonly kind: 'nothing' };

export interface NextActionSources {
  readonly learning: Pick<LearningApi, 'getReviewPlan' | 'suggestRemediation' | 'getConceptMap' | 'getReport'>;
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
  const plan = await sources.learning.getReviewPlan();
  // What the plan holds, in order: the topics that follow the one chosen are what a button falls back to when that one has nothing left to give.
  const planned = [...plan.escalated, ...plan.due].map((entry) => entry.conceptIdentityId);
  const escalated = plan.escalated[0];
  if (escalated !== undefined) return { kind: 'practise', why: 'escalated', conceptIdentityId: escalated.conceptIdentityId, taxonomyVersionId: escalated.taxonomyVersionId, then: others(planned, escalated.conceptIdentityId) };
  const due = plan.due[0];
  if (due !== undefined) return { kind: 'practise', why: 'due', conceptIdentityId: due.conceptIdentityId, taxonomyVersionId: due.taxonomyVersionId, then: others(planned, due.conceptIdentityId) };

  if (sources.taxonomyVersionId !== null) {
    const weakest = await sources.learning.suggestRemediation(sources.taxonomyVersionId);
    if (weakest[0] !== undefined) return { kind: 'practise', why: 'weakest', conceptIdentityId: weakest[0], taxonomyVersionId: sources.taxonomyVersionId, then: others(weakest, weakest[0]) };
  }

  if (sources.declaredScope === true && sources.taxonomyVersionId !== null) {
    const map = await sources.learning.getConceptMap().catch(() => null);
    if (map !== null && map.assessedCount === 0) return { kind: 'diagnostic' };
  }

  if (sources.lastAttemptId !== null) {
    try {
      await sources.learning.getReport(sources.lastAttemptId);
      return { kind: 'read-report', attemptId: sources.lastAttemptId };
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
  return { kind: 'nothing' };
}
