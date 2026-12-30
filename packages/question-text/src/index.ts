import { withUnitsSaid } from './units.js';
import { chemToMathML } from '@questionbank/content-renderer/chem-to-mathml';
import type { Block, Inline } from '@questionbank/content-renderer/content-body';
import { latexToMathML } from '@questionbank/content-renderer/latex-to-mathml';
import { sayMathML } from './describe.js';

/**
 * The words a teacher types for a question, an option or a step of a solution, and the document the server keeps, read in both directions.
 *
 * `$…$` is an equation inside the sentence, `$$…$$` one on its own line, and `\ce{…}` standing alone inside either is chemistry; `\$` is a dollar sign; a blank line starts a new
 * paragraph. Nothing else is special, so a teacher who has never heard of LaTeX can write a question with no equation in it and meet none of this.
 *
 * It lives in a package and not in an app because more than one thing writes questions: the Studio's page and, later, a file of them. Both must turn the same words into the same
 * document, and a document read back must give the words it came from.
 */
export interface Body {
  readonly schemaVersion: 1;
  readonly blocks: readonly Block[];
}

export interface Equation {
  /** Names the equation for its description: the same equation is described once, wherever it stands. */
  readonly id: string;
  readonly kind: 'math' | 'chem';
  readonly display: 'inline' | 'block';
  /** What is inside the dollar signs for a formula, and inside `\ce{…}` for chemistry. */
  readonly source: string;
}

type Piece = { readonly text: string } | { readonly equation: Equation; readonly raw: string };

const CHEMISTRY = /^\\ce\{([\s\S]*)\}$/u;

function equationOf(raw: string, display: Equation['display']): Equation {
  const trimmed = raw.trim();
  const chem = CHEMISTRY.exec(trimmed);
  const balanced = chem !== null && depthNeverNegative(chem[1] as string);
  const kind = balanced ? 'chem' : 'math';
  const source = balanced ? (chem?.[1] as string).trim() : trimmed;
  return { id: `${kind}|${source}`, kind, display, source };
}

function depthNeverNegative(text: string): boolean {
  let depth = 0;
  for (const char of text) {
    if (char === '{') depth += 1;
    if (char === '}') depth -= 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

/** Splits the words into plain text and equations. A dollar sign that is opened and never closed is plain text, so that nothing a teacher typed is lost. */
function pieces(text: string): Piece[] & { unclosed?: boolean } {
  const found: Piece[] & { unclosed?: boolean } = [];
  let plain = '';
  let at = 0;
  const flush = (): void => {
    if (plain.length > 0) found.push({ text: plain });
    plain = '';
  };
  while (at < text.length) {
    const char = text[at] as string;
    if (char === '\\' && text[at + 1] === '$') {
      plain += '$';
      at += 2;
      continue;
    }
    if (char === '$') {
      const block = text[at + 1] === '$';
      const fence = block ? '$$' : '$';
      let end = at + fence.length;
      if (block) {
        while (end < text.length && !(text.startsWith(fence, end) && text[end - 1] !== '\\')) end += 1;
      } else {
        // A closing dollar sign never follows a space and never comes before a digit, so that "it costs $5 and $10" is a price and not an equation. A dollar sign met on the
        // way that cannot close is not skipped: an equation does not hold one, so the one that opened has nothing to close it.
        while (end < text.length && !(text[end] === '$' && text[end - 1] !== '\\')) end += 1;
        const before = text[end - 1] ?? ' ';
        const after = text[end + 1] ?? ' ';
        if (/\s/u.test(text[at + 1] ?? ' ') || /\s/u.test(before) || /[0-9]/u.test(after)) end = text.length;
      }
      if (end < text.length) {
        const raw = text.slice(at + fence.length, end);
        if (raw.trim().length > 0) {
          flush();
          found.push({ equation: equationOf(raw, block ? 'block' : 'inline'), raw });
          at = end + fence.length;
          continue;
        }
      }
    }
    if (char === '$') found.unclosed = true;
    plain += char;
    at += 1;
  }
  flush();
  return found;
}

export function findEquations(text: string): Equation[] {
  const seen = new Set<string>();
  const list: Equation[] = [];
  for (const piece of pieces(text)) {
    if (!('equation' in piece)) continue;
    const key = `${piece.equation.display}|${piece.equation.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(piece.equation);
  }
  return list;
}

/** A first reading of an equation in words, for the teacher to correct: a student who cannot see it is read this. */
export function describeEquation(equation: Pick<Equation, 'kind' | 'source'>): string {
  if (equation.kind === 'chem') {
    const drawn = chemToMathML(equation.source);
    const said = drawn.ok ? sayMathML(drawn.mathml, { chemistry: true }) : equation.source;
    return `${/→|⇌|←|↔|⇒/u.test(drawn.ok ? drawn.mathml : '') ? 'the reaction' : 'the chemical formula'} ${said}`;
  }
  const drawn = latexToMathML(withUnitsSaid(equation.source));
  return drawn.ok ? sayMathML(drawn.mathml) : equation.source.replace(/\\/gu, ' ').replace(/[{}]/gu, ' ').replace(/\s+/gu, ' ').trim();
}

/** What is wrong with an equation, in plain words, or `null` when it can be drawn. */
export function checkEquation(equation: Pick<Equation, 'kind' | 'source'>): string | null {
  if (equation.kind === 'chem') {
    const drawn = chemToMathML(equation.source);
    return drawn.ok ? null : 'This chemical formula cannot be drawn. Check it for a missing bracket or a symbol that is not chemistry.';
  }
  const drawn = latexToMathML(equation.source);
  if (drawn.ok) return null;
  if (drawn.command !== undefined) return `${drawn.reason}`;
  if (/too long|longer than|too many/u.test(drawn.reason)) return 'This equation is too long, or has too many brackets inside brackets, to draw. Split it in two.';
  return 'This equation cannot be drawn. Check that every bracket is closed and every \\frac or \\sqrt has what it needs.';
}

/** Dollar signs that open and never close: the words keep them as they are, and the page can say so. */
export function unclosedDollar(text: string): boolean {
  return pieces(text).unclosed === true;
}

function inlinesOf(parts: Piece[], descriptions: Readonly<Record<string, string>>): Inline[] {
  return parts.map((piece): Inline => {
    if ('text' in piece) return { kind: 'TEXT', value: piece.text, marks: [] };
    const { equation } = piece;
    const textAlternative = descriptions[equation.id]?.trim() || describeEquation(equation);
    return equation.kind === 'chem' ? { kind: 'CHEM_INLINE', notation: equation.source, textAlternative } : { kind: 'MATH_INLINE', latex: equation.source, textAlternative };
  });
}

/** The words as the document the server keeps. An equation's description is the one the teacher gave it, or the first reading of it. */
export function parseQuestionText(text: string, descriptions: Readonly<Record<string, string>> = {}): Body {
  const blocks: Block[] = [];
  for (const paragraph of text.replace(/\r\n/gu, '\n').split(/\n[ \t]*\n/u)) {
    let run: Piece[] = [];
    const endRun = (): void => {
      const first = run[0];
      const last = run[run.length - 1];
      if (first !== undefined && 'text' in first) run[0] = { text: first.text.replace(/^\s+/u, '') };
      if (last !== undefined && 'text' in last) run[run.length - 1] = { text: (run[run.length - 1] as { text: string }).text.replace(/\s+$/u, '') };
      run = run.filter((piece) => !('text' in piece) || piece.text.length > 0);
      if (run.length > 0) blocks.push({ kind: 'PARAGRAPH', inlines: inlinesOf(run, descriptions) });
      run = [];
    };
    for (const piece of pieces(paragraph)) {
      if ('equation' in piece && piece.equation.display === 'block') {
        endRun();
        const { equation } = piece;
        const textAlternative = descriptions[equation.id]?.trim() || describeEquation(equation);
        blocks.push(equation.kind === 'chem' ? { kind: 'CHEM_BLOCK', notation: equation.source, textAlternative } : { kind: 'MATH_BLOCK', latex: equation.source, textAlternative });
      } else run.push(piece);
    }
    endRun();
  }
  return { schemaVersion: 1, blocks };
}

const escapeText = (value: string): string => value.replace(/\$/gu, '\\$');
const formula = (kind: 'math' | 'chem', source: string): string => (kind === 'chem' ? `\\ce{${source}}` : source);

/** The document as the words that make it, with the descriptions it holds; `null` for a document with something these words cannot say (a list, a picture, a table, bold). */
export function questionTextOf(body: { readonly blocks: readonly unknown[] }): { readonly text: string; readonly descriptions: Record<string, string> } | null {
  const descriptions: Record<string, string> = {};
  const remember = (kind: 'math' | 'chem', source: string, alternative: string): void => void (descriptions[`${kind}|${source}`] = alternative);
  const paragraphs: string[] = [];
  for (const block of body.blocks as readonly Block[]) {
    if (block.kind === 'PARAGRAPH') {
      let line = '';
      for (const inline of block.inlines) {
        if (inline.kind === 'TEXT') {
          if (inline.marks.length > 0) return null;
          line += escapeText(inline.value);
        } else if (inline.kind === 'MATH_INLINE') {
          remember('math', inline.latex, inline.textAlternative);
          line += `$${inline.latex}$`;
        } else if (inline.kind === 'CHEM_INLINE') {
          remember('chem', inline.notation, inline.textAlternative);
          line += `$${formula('chem', inline.notation)}$`;
        } else return null;
      }
      paragraphs.push(line);
    } else if (block.kind === 'MATH_BLOCK') {
      remember('math', block.latex, block.textAlternative);
      paragraphs.push(`$$${block.latex}$$`);
    } else if (block.kind === 'CHEM_BLOCK') {
      remember('chem', block.notation, block.textAlternative);
      paragraphs.push(`$$${formula('chem', block.notation)}$$`);
    } else return null;
  }
  return { text: paragraphs.join('\n\n'), descriptions };
}
