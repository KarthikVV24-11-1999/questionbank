import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { ContentRenderer } from './content-renderer.js';
import { chemToMathML } from './chem-to-mathml.js';
import { latexToMathML } from './latex-to-mathml.js';
import { CHEMISTRY_IN_USE, MATH_IN_USE, MATH_REFUSED } from './testing/equations-in-use.js';

/** The markup is read as XML: a stray or unclosed element is an error, which is what a browser would quietly mend into something else. */
function wellFormed(mathml: string): { readonly elements: string[] } {
  const parser = new DOMParser();
  const parsed = parser.parseFromString(`<math xmlns="http://www.w3.org/1998/Math/MathML">${mathml}</math>`, 'application/xml');
  expect(parsed.getElementsByTagName('parsererror').length, mathml).toBe(0);
  return { elements: [...parsed.getElementsByTagName('*')].map((one) => one.tagName) };
}

const ALLOWED = new Set(['math', 'mrow', 'mi', 'mn', 'mo', 'mtext', 'mfrac', 'msqrt', 'mroot', 'msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover', 'mmultiscripts', 'mprescripts', 'none', 'mtable', 'mtr', 'mtd', 'mspace', 'mstyle']);

describe('the expressions JEE and NEET papers use', () => {
  it.each(MATH_IN_USE)('draws %s', (source) => {
    const drawn = latexToMathML(source);
    expect(drawn, source).toMatchObject({ ok: true });
    if (drawn.ok) for (const name of wellFormed(drawn.mathml).elements) expect(ALLOWED.has(name), `${source}: <${name}>`).toBe(true);
  });

  it.each(CHEMISTRY_IN_USE)('draws the chemistry %s', (source) => {
    const drawn = chemToMathML(source);
    expect(drawn, source).toMatchObject({ ok: true });
    if (drawn.ok) for (const name of wellFormed(drawn.mathml).elements) expect(ALLOWED.has(name), `${source}: <${name}>`).toBe(true);
  });

  it.each(MATH_REFUSED)('refuses %s, naming the command when it is one', (source, command) => {
    const drawn = latexToMathML(source);
    expect(drawn.ok).toBe(false);
    if (!drawn.ok && command !== null) {
      expect(drawn.command).toBe(command);
      expect(drawn.reason).toBe(`${command} is not something this page can draw.`);
    }
  });

  it('draws what it was asked to, and not something near it', () => {
    const at = (source: string): string => {
      const drawn = latexToMathML(source);
      return drawn.ok ? drawn.mathml : drawn.reason;
    };
    expect(at(String.raw`30^\circ`)).toBe('<msup><mn>30</mn><mo>∘</mo></msup>');
    expect(at(String.raw`x \le 5`)).toBe('<mi>x</mi><mo>≤</mo><mn>5</mn>');
    expect(at(String.raw`\hat{i}`)).toBe('<mover><mi>i</mi><mo>^</mo></mover>');
    expect(at(String.raw`\mathbb{R}`)).toBe('<mi>ℝ</mi>');
    expect(at(String.raw`\mathrm{kg}`)).toBe('<mrow><mi mathvariant="normal">k</mi><mi mathvariant="normal">g</mi></mrow>');
    expect(at(String.raw`\binom{n}{r}`)).toBe('<mrow><mo>(</mo><mfrac linethickness="0"><mi>n</mi><mi>r</mi></mfrac><mo>)</mo></mrow>');
    expect(at(String.raw`\sum_{k=1}^{n} k`)).toContain('<munderover><mo>∑</mo>');
    expect(at(String.raw`\int_0^1`)).toContain('<msubsup><mo>∫</mo>');
    expect(at(String.raw`\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}`)).toBe('<mrow><mo>(</mo><mtable><mtr><mtd><mn>1</mn></mtd><mtd><mn>2</mn></mtd></mtr><mtr><mtd><mn>3</mn></mtd><mtd><mn>4</mn></mtd></mtr></mtable><mo>)</mo></mrow>');
    expect(at(String.raw`\text{if } x`)).toBe('<mtext>if\u00a0</mtext><mi>x</mi>');
    expect(at(String.raw`\frac12`)).toBe('<mfrac><mn>1</mn><mn>2</mn></mfrac>');
  });

  it('keeps expressions that were stored before drawing as they drew', () => {
    expect(latexToMathML(String.raw`a = \frac{v^2}{r}`)).toEqual({ ok: true, mathml: '<mi>a</mi><mo>=</mo><mfrac><msup><mi>v</mi><mn>2</mn></msup><mi>r</mi></mfrac>' });
    expect(latexToMathML(String.raw`\frac{1}{2}mv^2`)).toEqual({ ok: true, mathml: '<mfrac><mn>1</mn><mn>2</mn></mfrac><mi>m</mi><msup><mi>v</mi><mn>2</mn></msup>' });
    expect(latexToMathML(String.raw`\sqrt{2}`)).toEqual({ ok: true, mathml: '<msqrt><mn>2</mn></msqrt>' });
    expect(chemToMathML('H2O')).toEqual({ ok: true, mathml: '<msub><mi mathvariant="normal">H</mi><mn>2</mn></msub><mi mathvariant="normal">O</mi>' });
  });

  it('draws the chemistry that was asked for as that chemistry', () => {
    const at = (source: string): string => {
      const drawn = chemToMathML(source);
      return drawn.ok ? drawn.mathml : drawn.reason;
    };
    expect(at('HC#CH')).toBe('<mi mathvariant="normal">H</mi><mi mathvariant="normal">C</mi><mo>≡</mo><mi mathvariant="normal">C</mi><mi mathvariant="normal">H</mi>');
    expect(at('e-')).toBe('<msup><mi>e</mi><mo>−</mo></msup>');
    expect(at(String.raw`^{14}_{6}C`)).toBe('<mmultiscripts><mi mathvariant="normal">C</mi><none/><none/><mprescripts/><mn>6</mn><mn>14</mn></mmultiscripts>');
    expect(at('A ->[heat] B')).toBe('<mi mathvariant="normal">A</mi><mover><mo stretchy="true">→</mo><mtext>heat</mtext></mover><mi mathvariant="normal">B</mi>');
    expect(at('[Cu(NH3)4]^2+')).toContain('<msup><mrow><mo>[</mo>');
    expect(at('[Cu(NH3)4]^2+')).toContain('<mo>2+</mo>');
    expect(at('CH3CH=CH2')).toContain('<mo>=</mo>');
    expect(at('CH3-CH2-OH')).toContain('<mo>−</mo>');
    expect(at('Na+')).toBe('<msup><mi mathvariant="normal">Na</mi><mo>+</mo></msup>');
    expect(at('Ca2+')).toBe('<msup><mi mathvariant="normal">Ca</mi><mo>2+</mo></msup>');
  });

  it('is bounded: deep nesting, long sources and large tables are refused, not attempted', () => {
    expect(latexToMathML('{'.repeat(60) + 'x' + '}'.repeat(60))).toMatchObject({ ok: false });
    expect(latexToMathML('x'.repeat(2500))).toMatchObject({ ok: false });
    expect(latexToMathML(`x${' '.repeat(2100)}`)).toEqual({ ok: false, reason: 'the expression is longer than 2000 characters' });
    expect(latexToMathML(`\\begin{matrix}${'1 &'.repeat(30)} 1\\end{matrix}`)).toMatchObject({ ok: false });
    // every x carries two scripts, each of which counts: well inside the length limit, past the limit on elements
    expect(latexToMathML('x_1^2 '.repeat(330))).toMatchObject({ ok: false, reason: 'the expression is too long to draw' });
    expect(chemToMathML('('.repeat(40) + 'H' + ')'.repeat(40))).toMatchObject({ ok: false });
  });

  it('emits no link, no script and no attribute but the few it writes itself', () => {
    for (const source of [...MATH_IN_USE, String.raw`a < b > c & d`.replace('&', String.raw`\&`)]) {
      const drawn = latexToMathML(source);
      if (drawn.ok) expect(drawn.mathml, source).not.toMatch(/href|script|on[a-z]+=|javascript:/iu);
    }
    expect(latexToMathML('a<b')).toEqual({ ok: true, mathml: '<mi>a</mi><mo>&lt;</mo><mi>b</mi>' });
  });

  it('is drawn by the renderer the learner app and the Studio both use, with nothing reported as undrawable', () => {
    const issues: unknown[] = [];
    const blocks = [
      ...MATH_IN_USE.map((latex) => ({ kind: 'MATH_BLOCK' as const, latex, textAlternative: 'the equation, in words' })),
      ...CHEMISTRY_IN_USE.map((notation) => ({ kind: 'CHEM_BLOCK' as const, notation, textAlternative: 'the formula, in words' })),
    ];
    const { container } = render(<ContentRenderer body={{ schemaVersion: 1, blocks }} surface="mobile" onIssue={(issue) => issues.push(issue)} />);
    expect(issues).toEqual([]);
    expect(container.querySelectorAll('[role="math"]').length).toBe(blocks.length);
    expect(container.querySelectorAll('.qb-notation--unrenderable').length).toBe(0);
  });
});
