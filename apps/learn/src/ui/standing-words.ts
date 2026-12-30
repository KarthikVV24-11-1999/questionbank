import type { StandingDto } from '../api/learning-schemas.js';

/**
 * How a topic's standing is put to a learner (M8-29, FR-STU-04). A standing with enough answers behind it is said as a state; one without is said as what it is, not enough answers yet, with how many it
 * takes. The two are different sentences and never the same sentence with a hedge added, so a learner is not told they are weak on three answers.
 */
export const STATE_WORDS = { weak: 'Needs work', developing: 'Getting there', strong: 'Strong' } as const;

const answers = (count: number): string => `${count} ${count === 1 ? 'answer' : 'answers'}`;

/** Which shape and colour a standing is drawn with (`theme.css`): the three stated states, and the two that are not a state, which are never drawn as one. */
export function standingKind(standing: StandingDto): 'weak' | 'developing' | 'strong' | 'early' | 'none' {
  return standing.kind === 'asserted' ? standing.state : standing.kind === 'tentative' ? 'early' : 'none';
}

export function standingLine(standing: StandingDto, evidenceCount: number): string {
  if (standing.kind === 'asserted') return `${STATE_WORDS[standing.state]}, from ${answers(evidenceCount)}`;
  if (standing.kind === 'tentative') return `Not enough answers yet: ${evidenceCount} of ${standing.answersNeeded} answers needed to be sure`;
  return 'Not started';
}
