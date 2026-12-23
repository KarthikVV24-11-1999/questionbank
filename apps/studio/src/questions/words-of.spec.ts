import { describe, expect, it } from 'vitest';
import { wordsOf } from './words-of.js';

describe('a question in one line for a list', () => {
  it('keeps an equation in the sentence as its description', () => {
    const stem = { blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value: 'A cart of mass ' }, { kind: 'MATH_INLINE', latex: 'm', textAlternative: 'm' }, { kind: 'TEXT', value: ' moves at ' }, { kind: 'MATH_INLINE', latex: 'v', textAlternative: 'v' }, { kind: 'TEXT', value: '.' }] }] };
    expect(wordsOf(stem)).toBe('A cart of mass m moves at v.');
  });
  it('says a chemical formula and a display equation by their descriptions, and leaves a gap for one without', () => {
    const stem = { blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'CHEM_INLINE', notation: 'H2O', textAlternative: 'the chemical formula H 2 O' }] }, { kind: 'MATH_BLOCK', latex: 'x^2', textAlternative: 'x squared' }, { kind: 'MATH_BLOCK', latex: 'y' }] };
    expect(wordsOf(stem)).toBe('the chemical formula H 2 O x squared …');
  });
  it('is empty for no words', () => expect(wordsOf(undefined)).toBe(''));
});
