import type { DifficultyBand } from '@questionbank/contracts/content-schemas';

/** How hard a question is, in the one set of words used wherever a person reads or writes it. What is stored does not change. */
export const DIFFICULTY_WORDS: Readonly<Record<DifficultyBand, string>> = Object.freeze({ foundational: 'Easy', moderate: 'Medium', challenging: 'Hard', advanced: 'Very hard' });

export const DIFFICULTY_BANDS = Object.keys(DIFFICULTY_WORDS) as readonly DifficultyBand[];

/** The words as a sentence lists them: "Easy, Medium, Hard or Very hard". */
export const DIFFICULTY_LIST = `${DIFFICULTY_BANDS.slice(0, -1).map((band) => DIFFICULTY_WORDS[band]).join(', ')} or ${DIFFICULTY_WORDS.advanced}`;

/** Every word an uploaded file may use for each, with case, spacing and punctuation set aside: the words above, and the older ones, which files already written still hold. */
export const DIFFICULTY_ACCEPTED: Readonly<Record<string, DifficultyBand>> = Object.freeze({
  easy: 'foundational',
  foundational: 'foundational',
  simple: 'foundational',
  medium: 'moderate',
  moderate: 'moderate',
  average: 'moderate',
  hard: 'challenging',
  challenging: 'challenging',
  difficult: 'challenging',
  veryhard: 'advanced',
  advanced: 'advanced',
  verydifficult: 'advanced',
});
