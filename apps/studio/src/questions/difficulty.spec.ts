import { describe, expect, it } from 'vitest';
import { DIFFICULTY_ACCEPTED, DIFFICULTY_BANDS, DIFFICULTY_LIST, DIFFICULTY_WORDS } from './difficulty.js';

describe('the words for how hard a question is', () => {
  it('are Easy, Medium, Hard and Very hard, over the stored values unchanged', () => {
    expect(DIFFICULTY_BANDS.map((band) => [band, DIFFICULTY_WORDS[band]])).toEqual([['foundational', 'Easy'], ['moderate', 'Medium'], ['challenging', 'Hard'], ['advanced', 'Very hard']]);
    expect(DIFFICULTY_LIST).toBe('Easy, Medium, Hard or Very hard');
  });

  it('are each accepted in a file, and so is every older word', () => {
    for (const band of DIFFICULTY_BANDS) expect(DIFFICULTY_ACCEPTED[DIFFICULTY_WORDS[band].toLowerCase().replace(/\s/gu, '')]).toBe(band);
    expect(['foundational', 'moderate', 'challenging', 'advanced', 'simple', 'difficult'].map((word) => DIFFICULTY_ACCEPTED[word])).toEqual(['foundational', 'moderate', 'challenging', 'advanced', 'foundational', 'challenging']);
  });
});
