import { describe, expect, it } from 'vitest';
import { checkEquation, describeEquation, findEquations, parseQuestionText, questionTextOf, unclosedDollar } from './index.js';

const text = (value: string) => ({ kind: 'TEXT', value, marks: [] });

describe('the words a teacher types, as a document', () => {
  it('is plain paragraphs when there is no equation, split at a blank line', () => {
    expect(parseQuestionText('A ball falls.\n\nHow fast?').blocks).toEqual([
      { kind: 'PARAGRAPH', inlines: [text('A ball falls.')] },
      { kind: 'PARAGRAPH', inlines: [text('How fast?')] },
    ]);
    expect(parseQuestionText('   \n\n  ').blocks).toEqual([]);
  });

  it('puts an equation inside the sentence, with words before and after it', () => {
    const { blocks } = parseQuestionText('The speed is $v = at$ after one second.');
    expect(blocks).toEqual([{ kind: 'PARAGRAPH', inlines: [text('The speed is '), { kind: 'MATH_INLINE', latex: 'v = at', textAlternative: 'v equals at' }, text(' after one second.')] }]);
  });

  it('puts a double-dollar equation on its own line, between its paragraphs', () => {
    expect(parseQuestionText('Given $$x^2$$ find x.').blocks.map((block) => block.kind)).toEqual(['PARAGRAPH', 'MATH_BLOCK', 'PARAGRAPH']);
  });

  it('reads a lone \\ce{…} as chemistry, inline or on its own line, and any other equation as maths', () => {
    expect(parseQuestionText('Burn $\\ce{CH4 + 2O2 -> CO2 + 2H2O}$.').blocks[0]).toMatchObject({ inlines: [text('Burn '), { kind: 'CHEM_INLINE', notation: 'CH4 + 2O2 -> CO2 + 2H2O' }, text('.')] });
    expect(parseQuestionText('$$\\ce{H2O}$$').blocks).toEqual([{ kind: 'CHEM_BLOCK', notation: 'H2O', textAlternative: 'the chemical formula H2O' }]);
    expect(parseQuestionText('$\\ce{A}+\\ce{B}$').blocks[0]).toMatchObject({ inlines: [{ kind: 'MATH_INLINE' }] });
  });

  it('keeps \\$ as a dollar sign, and a dollar that is never closed as the character it is', () => {
    expect(parseQuestionText('It costs \\$5 and \\$6.').blocks).toEqual([{ kind: 'PARAGRAPH', inlines: [text('It costs $5 and $6.')] }]);
    expect(parseQuestionText('Only $5 here').blocks).toEqual([{ kind: 'PARAGRAPH', inlines: [text('Only $5 here')] }]);
    expect(unclosedDollar('Only $5 here')).toBe(true);
    expect(unclosedDollar('It costs \\$5')).toBe(false);
    expect(unclosedDollar('fine $x$')).toBe(false);
  });

  it('uses the description the teacher gave an equation, and a first reading of it otherwise', () => {
    const [equation] = findEquations('$\\frac{1}{2}mv^2$');
    expect(equation).toMatchObject({ kind: 'math', display: 'inline', source: '\\frac{1}{2}mv^2' });
    expect(describeEquation(equation!)).toBe('1 over 2 mv to the power 2');
    const given = parseQuestionText('$\\frac{1}{2}mv^2$', { [(equation as { id: string }).id]: 'kinetic energy' });
    expect(given.blocks[0]).toMatchObject({ inlines: [{ textAlternative: 'kinetic energy' }] });
  });

  it('lists each equation once, inline and on its own line apart', () => {
    expect(findEquations('$x$ and $x$ and $$x$$').map((one) => one.display)).toEqual(['inline', 'block']);
  });
});

describe('a document, as the words that made it', () => {
  it.each([
    'Plain words.',
    'A $v=at$ B\n\nSecond paragraph with \\$ and $\\ce{H2O}$.',
    '$$\\frac{a}{b}$$',
    'Before\n\n$$\\ce{CO2}$$\n\nAfter',
    '',
  ])('reads back to the same document: %j', (words) => {
    const body = parseQuestionText(words);
    const back = questionTextOf(body);
    expect(back).not.toBeNull();
    expect(parseQuestionText(back!.text, back!.descriptions)).toEqual(body);
    // and the words are stable once written
    expect(questionTextOf(parseQuestionText(back!.text, back!.descriptions))!.text).toBe(back!.text);
  });

  it('says it cannot say a list, a picture, a table or bold text', () => {
    expect(questionTextOf({ blocks: [{ kind: 'LIST', ordered: false, items: [] }] })).toBeNull();
    expect(questionTextOf({ blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'MEDIA_REF', assetVersionId: 'a' }] }] })).toBeNull();
    expect(questionTextOf({ blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value: 'x', marks: ['BOLD'] }] }] })).toBeNull();
  });

  it('keeps the descriptions it holds, so that a question mended later still has the teacher\'s words', () => {
    const back = questionTextOf({ blocks: [{ kind: 'MATH_BLOCK', latex: 'E=mc^2', textAlternative: 'energy equals mass times c squared' }] });
    expect(back).toEqual({ text: '$$E=mc^2$$', descriptions: { 'math|E=mc^2': 'energy equals mass times c squared' } });
  });
});

describe('an equation that cannot be drawn', () => {
  it('is named in plain words as it is typed, and a good one is not', () => {
    expect(checkEquation({ kind: 'math', source: '\\frac{1}{' })).toMatch(/cannot be drawn/u);
    expect(checkEquation({ kind: 'math', source: '\\frac{1}{2}' })).toBeNull();
    expect(checkEquation({ kind: 'chem', source: 'H2O' })).toBeNull();
    expect(checkEquation({ kind: 'chem', source: 'H2O->' })).toMatch(/chemical formula/u);
  });
});
