/**
 * The order topics are worked on. What the review schedule escalated comes first, whatever else is true of it (M7-48). After that it is what the learner gets wrong: the share of their answers that were wrong, and
 * among equal shares the one got wrong most lately. Confidence says how sure we are and not how well a learner does, so it only settles what nothing else does: a topic with one right answer is not the weakest
 * because little is known about it.
 */
export interface PracticeCandidate {
  readonly conceptIdentityId: string;
  readonly escalated: boolean;
  readonly answered: number;
  readonly wrong: number;
  readonly lastWrongAt: string | null;
  readonly confidence: number;
}

const shareWrong = (candidate: PracticeCandidate): number => (candidate.answered === 0 ? 0 : candidate.wrong / candidate.answered);

export function orderForPractice(candidates: readonly PracticeCandidate[]): readonly string[] {
  return Object.freeze(
    [...candidates]
      .sort(
        (a, b) =>
          Number(b.escalated) - Number(a.escalated) ||
          shareWrong(b) - shareWrong(a) ||
          (b.lastWrongAt ?? '').localeCompare(a.lastWrongAt ?? '') ||
          a.confidence - b.confidence ||
          a.conceptIdentityId.localeCompare(b.conceptIdentityId),
      )
      .map((candidate) => candidate.conceptIdentityId),
  );
}
