import { CHEMISTRY_IN_USE, MATH_IN_USE, MATH_REFUSED } from '@questionbank/content-renderer/testing/equations-in-use';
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
    expect(blocks).toEqual([{ kind: 'PARAGRAPH', inlines: [text('The speed is '), { kind: 'MATH_INLINE', latex: 'v = at', textAlternative: 'v equals a t' }, text(' after one second.')] }]);
  });

  it('puts a double-dollar equation on its own line, between its paragraphs', () => {
    expect(parseQuestionText('Given $$x^2$$ find x.').blocks.map((block) => block.kind)).toEqual(['PARAGRAPH', 'MATH_BLOCK', 'PARAGRAPH']);
  });

  it('reads a lone \\ce{…} as chemistry, inline or on its own line, and any other equation as maths', () => {
    expect(parseQuestionText('Burn $\\ce{CH4 + 2O2 -> CO2 + 2H2O}$.').blocks[0]).toMatchObject({ inlines: [text('Burn '), { kind: 'CHEM_INLINE', notation: 'CH4 + 2O2 -> CO2 + 2H2O' }, text('.')] });
    expect(parseQuestionText('$$\\ce{H2O}$$').blocks).toEqual([{ kind: 'CHEM_BLOCK', notation: 'H2O', textAlternative: 'the chemical formula H 2 O' }]);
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
    expect(describeEquation(equation!)).toBe('1 over 2 m v squared');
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

  it('reads an equation as a sentence', () => {
    const say = (source: string, kind: 'math' | 'chem' = 'math'): string => describeEquation({ kind, source });
    expect(say('x^2')).toBe('x squared');
    expect(say('x^3 + x^n')).toBe('x cubed plus x to the power n');
    expect(say(String.raw`30^\circ`)).toBe('30 degrees');
    expect(say(String.raw`\int_0^1 x\,dx`)).toBe('the integral from 0 to 1 of x d x');
    expect(say(String.raw`\sum_{k=1}^{n} k`)).toBe('the sum from k equals 1 to n of k');
    expect(say(String.raw`\lim_{x \to 0} f(x)`)).toBe('the limit as x tends to 0 of f open bracket x close bracket');
    expect(say(String.raw`x \le 5`)).toBe('x is less than or equal to 5');
    expect(say(String.raw`\hat{i}`)).toBe('i hat');
    expect(say(String.raw`\overrightarrow{AB}`)).toBe('vector A B');
    expect(say(String.raw`\varepsilon_0`)).toBe('epsilon sub 0');
    expect(say(String.raw`\mathbb{R}`)).toBe('the real numbers');
    expect(say(String.raw`\binom{n}{r}`)).toBe('n choose r');
    expect(say(String.raw`\sqrt[3]{x}`)).toBe('the cube root of x');
    expect(say(String.raw`\frac{a}{b}`)).toBe('a over b');
    expect(say(String.raw`\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}`)).toBe('the matrix with row 1: 1, 2; row 2: 3, 4');
    expect(say(String.raw`\text{if } x > 0`)).toBe('if x is greater than 0');
    expect(say('A ->[heat] B', 'chem')).toBe('the reaction A gives with heat on the arrow B');
    expect(say('SO4^2-', 'chem')).toBe('the chemical formula S O 4 2 minus');
  });

  it('does not take a price for an equation: a closing dollar sign never follows a space or comes before a digit', () => {
    expect(findEquations('It costs $5 and $10')).toEqual([]);
    expect(unclosedDollar('It costs $5 and $10')).toBe(true);
    expect(parseQuestionText('It costs $5 and $10').blocks).toEqual([{ kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value: 'It costs $5 and $10', marks: [] }] }]);
    expect(findEquations('It costs $5 and $x$ is the price')).toHaveLength(1);
    expect(findEquations('$ x $')).toEqual([]);
    expect(findEquations('a $b $ c')).toEqual([]);
    expect(findEquations('a$b$5')).toEqual([]);
    expect(findEquations('a $b$, then')).toHaveLength(1);
    expect(findEquations('so $x$ and $30^\\circ$')).toHaveLength(2);
  });

  it('names an unknown command, and a command only', () => {
    expect(checkEquation({ kind: 'math', source: String.raw`\foo + 1` })).toBe('\\foo is not something this page can draw.');
    expect(checkEquation({ kind: 'math', source: 'x'.repeat(2100) })).toMatch(/too long/u);
  });

  it.each(MATH_IN_USE)('accepts %s, and reads it without a backslash in it', (source) => {
    expect(checkEquation({ kind: 'math', source })).toBeNull();
    const said = describeEquation({ kind: 'math', source });
    expect(said.length).toBeGreaterThan(0);
    expect(said).not.toMatch(/[\\{}^_]/u);
  });

  it.each(CHEMISTRY_IN_USE)('accepts the chemistry %s, and reads it without markup in it', (source) => {
    expect(checkEquation({ kind: 'chem', source })).toBeNull();
    expect(describeEquation({ kind: 'chem', source })).not.toMatch(/[\\{}^_]/u);
  });

  it.each(MATH_REFUSED)('refuses %s with a sentence', (source) => {
    expect(checkEquation({ kind: 'math', source })).toMatch(/^This equation|is not something this page can draw\.$/u);
  });
});
