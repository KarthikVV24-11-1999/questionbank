import type { AuthoringMyQuestion } from '@questionbank/contracts/content-schemas';

/**
 * What a reviewer's reasons and a question's states are called when a teacher reads them. The codes are the server's and never reach a screen.
 */
const REASONS: Readonly<Record<string, string>> = Object.freeze({
  FACTUALLY_INCORRECT: 'Something in the question or its solution is factually wrong.',
  KEY_WRONG: 'The answer marked right is not the right one.',
  AMBIGUOUS_STEM: 'The question can be read two ways.',
  NOTATION_BROKEN: 'An equation or symbol does not show correctly.',
  SOLUTION_INADEQUATE: 'The worked solution does not explain enough.',
  DIFFICULTY_MISCALIBRATED: 'The question is easier or harder than it says.',
  LICENSING_UNRESOLVED: 'It is not clear that the question may be used. Say where it came from.',
  ACCESSIBILITY_DEFECT: 'Someone using a screen reader could not follow it.',
  DUPLICATE: 'It is too like a question already in the bank.',
  OUT_OF_SYLLABUS: 'It is outside the syllabus.',
});

export const reasonWords = (code: string | undefined): string | null => (code === undefined ? null : (REASONS[code] ?? null));

const STATES: Readonly<Record<string, string>> = Object.freeze({
  draft: 'Draft',
  in_review: 'Waiting for review',
  changes_requested: 'Changes asked for',
  approved: 'Approved',
  published: 'Published',
  rejected: 'Not accepted',
  suspended: 'Withdrawn from students',
  retired: 'Retired',
});
export const stateWords = (state: string): string => STATES[state] ?? 'In progress';

export type Comment = NonNullable<AuthoringMyQuestion['latestComment']>;
