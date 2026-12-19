/**
 * Chemical **notation** → MathML (DEC-6).
 *
 * Formulae, charges, states, arrows and stoichiometry — the things JEE/NEET
 * chemistry items overwhelmingly need — through the same MathML pipeline as
 * mathematics, so a screen reader meets one kind of markup and the parity
 * check has one kind of output to compare.
 *
 * **Chemical *structures* are deliberately out of scope** (DEC-6, debt D19).
 * Benzene rings, reaction schemes and mechanism arrows are authored as
 * `MediaAsset` diagrams with mandatory alt text and long descriptions. A
 * notation string that is asking for a structure is **refused with a reason
 * naming the diagram affordance**, rather than rendered as something broken —
 * a half-drawn ring is worse than an honest "use a diagram asset", because
 * only one of the two tells the author what to do next.
 *
 * Deterministic by construction: a pure function of the source string.
 */

export type ChemMLResult =
  | { readonly ok: true; readonly mathml: string }
  | { readonly ok: false; readonly reason: string; readonly useDiagramAsset: boolean };

/** The arrows a reaction uses. Longest first, so `<=>` never matches as `<`. */
const ARROWS: readonly (readonly [string, string])[] = Object.freeze([
  ['<=>>', '⇌'],
  ['<<=>', '⇌'],
  ['<=>', '⇌'],
  ['<->', '↔'],
  ['->', '→'],
  ['<-', '←'],
  ['=>', '⇒'],
]);

/** State symbols, set upright and parenthesised as chemistry writes them. */
const STATES = new Set(['s', 'l', 'g', 'aq']);

const MAX_NOTATION_LENGTH = 600;
const MAX_DEPTH = 12;

/**
 * Markers that mean somebody is drawing a structure rather than writing a
 * formula. Naming them is what makes the refusal actionable.
 */
const STRUCTURE_MARKERS: readonly (readonly [RegExp, string])[] = Object.freeze([
  [/\\chemfig\b/u, 'a \\chemfig structure'],
  [/\\smiles\b/u, 'a SMILES structure'],
  [/(?:^|[^A-Za-z])[cC]1(?:cc|CC)/u, 'a ring closure written in SMILES'],
  [/\{\s*-\s*\[/u, 'a bond-angle drawing'],
  [/[-=#]\s*\[[^\]]*\]/u, 'a bond with an explicit angle'],
]);

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Strips a `\ce{...}` wrapper, which is how chemistry is usually authored. */
function unwrap(source: string): string | undefined {
  const match = /^\s*\\ce\s*\{([\s\S]*)\}\s*$/u.exec(source);
  return match === null ? undefined : (match[1] as string);
}


class NotChemistry extends Error {}

interface Cursor {
  readonly w: string;
  i: number;
  depth: number;
}

const rest = (c: Cursor): string => c.w.slice(c.i);
const upright = (symbol: string): string => `<mi mathvariant="normal">${symbol}</mi>`;
const SIGN = { '+': '+', '-': '−' } as const;

interface Scripts {
  sub?: string;
  sup?: string;
}

/** What stands after a charge or a count in braces: a charge, a number, or words. */
function scriptContent(raw: string): string {
  const charge = /^(\d*)([+-])$/u.exec(raw);
  if (charge !== null) return `<mo>${charge[1] as string}${SIGN[charge[2] as '+' | '-']}</mo>`;
  if (/^\d+$/u.test(raw)) return `<mn>${raw}</mn>`;
  throw new NotChemistry(`"${raw}" is not a count or a charge`);
}

function braced(c: Cursor): string {
  if (c.w[c.i] === '{') {
    const end = c.w.indexOf('}', c.i);
    if (end < 0) throw new NotChemistry('an unclosed {');
    const inner = c.w.slice(c.i + 1, end);
    c.i = end + 1;
    return inner;
  }
  const digits = /^[+-]?\d*[+-]?/u.exec(rest(c))?.[0] ?? '';
  if (digits === '') throw new NotChemistry('a ^ or _ with nothing after it');
  c.i += digits.length;
  return digits;
}

/** The count and the charge that follow an element or a bracketed group. */
function scriptsAfter(c: Cursor): Scripts {
  const found: Scripts = {};
  for (;;) {
    const char = c.w[c.i];
    if (char === '_') {
      c.i += 1;
      found.sub = scriptContent(braced(c));
      continue;
    }
    if (char === '^') {
      c.i += 1;
      found.sup = scriptContent(braced(c));
      continue;
    }
    // A bare run of digits is a count, unless a sign follows it, which makes it the size of a charge: `H2O` and `Ca2+`.
    const digits = /^\d+/u.exec(rest(c))?.[0] ?? '';
    const charge = /^(\d*)(\+|-(?![A-Z(\[]))/u.exec(rest(c));
    if (charge !== null && found.sup === undefined) {
      c.i += charge[0].length;
      found.sup = `<mo>${charge[1] as string}${SIGN[charge[2] as '+' | '-']}</mo>`;
      continue;
    }
    if (digits !== '' && found.sub === undefined && found.sup === undefined) {
      c.i += digits.length;
      found.sub = `<mn>${digits}</mn>`;
      continue;
    }
    return found;
  }
}

function compose(base: string, scripts: Scripts, before?: Scripts): string {
  if (before !== undefined && (before.sub !== undefined || before.sup !== undefined)) {
    return `<mmultiscripts>${base}${scripts.sub ?? '<none/>'}${scripts.sup ?? '<none/>'}<mprescripts/>${before.sub ?? '<none/>'}${before.sup ?? '<none/>'}</mmultiscripts>`;
  }
  if (scripts.sub !== undefined && scripts.sup !== undefined) return `<msubsup>${base}${scripts.sub}${scripts.sup}</msubsup>`;
  if (scripts.sub !== undefined) return `<msub>${base}${scripts.sub}</msub>`;
  if (scripts.sup !== undefined) return `<msup>${base}${scripts.sup}</msup>`;
  return base;
}

/** Scripts written in front of an element, for an isotope: `^{14}_{6}C`. */
function scriptsBefore(c: Cursor): Scripts {
  const found: Scripts = {};
  while ((c.w[c.i] === '^' || c.w[c.i] === '_') && /^[_^][{\d]/u.test(rest(c))) {
    const which = c.w[c.i] === '^' ? 'sup' : 'sub';
    c.i += 1;
    found[which] = scriptContent(braced(c));
  }
  return found;
}

/** A run of units: elements, groups, coefficients, bonds, states, the electron. Stops before `closer`. */
function sequence(c: Cursor, closer: ')' | ']' | null): string {
  if (c.depth > MAX_DEPTH) throw new NotChemistry('brackets inside brackets too deep');
  const out: string[] = [];
  let lastIsBase = false;
  while (c.i < c.w.length) {
    const char = c.w[c.i] as string;
    if (char === closer) break;

    const fraction = /^(\d+)\/(\d+)/u.exec(rest(c));
    if (fraction !== null) {
      c.i += fraction[0].length;
      out.push(`<mfrac><mn>${fraction[1] as string}</mn><mn>${fraction[2] as string}</mn></mfrac>`);
      lastIsBase = false;
      continue;
    }
    if (/[0-9]/u.test(char)) {
      const digits = /^\d+/u.exec(rest(c))?.[0] as string;
      c.i += digits.length;
      out.push(`<mn>${digits}</mn>`);
      lastIsBase = false;
      continue;
    }
    const state = /^\(([a-z]{1,2})\)/u.exec(rest(c));
    if (state !== null && STATES.has(state[1] as string)) {
      c.i += state[0].length;
      out.push(`<mo>(</mo>${upright(state[1] as string)}<mo>)</mo>`);
      lastIsBase = false;
      continue;
    }
    if (char === '(' || char === '[') {
      c.i += 1;
      c.depth += 1;
      const inner = sequence(c, char === '(' ? ')' : ']');
      c.depth -= 1;
      if (c.w[c.i] !== (char === '(' ? ')' : ']')) throw new NotChemistry(`an unclosed ${char}`);
      c.i += 1;
      const group = `<mrow><mo>${char}</mo>${inner}<mo>${char === '(' ? ')' : ']'}</mo></mrow>`;
      out.push(compose(group, scriptsAfter(c)));
      lastIsBase = true;
      continue;
    }
    if (char === '.' || char === '*') {
      // A hydrate dot, as in CuSO4.5H2O.
      out.push('<mo>⋅</mo>');
      c.i += 1;
      lastIsBase = false;
      continue;
    }
    if ((char === '-' || char === '=' || char === '#') && lastIsBase && /^[-=#][A-Z(\[]/u.test(rest(c))) {
      out.push(`<mo>${char === '-' ? '−' : char === '=' ? '=' : '≡'}</mo>`);
      c.i += 1;
      lastIsBase = false;
      continue;
    }
    const before = scriptsBefore(c);
    const symbol = /^[A-Z][a-z]*/u.exec(rest(c))?.[0];
    if (symbol !== undefined) {
      c.i += symbol.length;
      out.push(compose(upright(symbol), scriptsAfter(c), before));
      lastIsBase = true;
      continue;
    }
    if (before.sub === undefined && before.sup === undefined && /^e(?![a-z])/u.test(rest(c))) {
      c.i += 1;
      out.push(compose('<mi>e</mi>', scriptsAfter(c)));
      lastIsBase = true;
      continue;
    }
    throw new NotChemistry(`"${rest(c).slice(0, 8)}" is not chemical notation`);
  }
  return out.join('');
}

function formula(word: string): string {
  const c: Cursor = { w: word, i: 0, depth: 0 };
  const out = sequence(c, null);
  if (c.i < word.length) throw new NotChemistry(`"${word}" is not chemical notation`);
  if (out === '') throw new NotChemistry(`"${word}" is not chemical notation`);
  return out;
}

interface Piece {
  readonly kind: 'word' | 'arrow';
  readonly text: string;
  readonly above?: string;
  readonly below?: string;
}

/** Splits the notation into words and arrows; an arrow takes the `[words]` written on it, which may hold spaces. */
function pieces(source: string): Piece[] {
  const list: Piece[] = [];
  let i = 0;
  while (i < source.length) {
    if (/\s/u.test(source[i] as string)) {
      i += 1;
      continue;
    }
    const here = source.slice(i);
    const arrow = ARROWS.find(([symbol]) => here.startsWith(symbol) && !/^[A-Za-z0-9(]/u.test(here.slice(symbol.length, symbol.length + 1)) );
    if (arrow !== undefined && (i === 0 || /\s/u.test(source[i - 1] as string))) {
      i += arrow[0].length;
      const labels: string[] = [];
      while (labels.length < 2 && source[i] === '[') {
        const end = source.indexOf(']', i);
        if (end < 0) throw new NotChemistry('an unclosed [ on an arrow');
        labels.push(source.slice(i + 1, end));
        i = end + 1;
      }
      list.push({ kind: 'arrow', text: arrow[1], ...(labels[0] === undefined ? {} : { above: labels[0] }), ...(labels[1] === undefined ? {} : { below: labels[1] }) });
      continue;
    }
    let end = i;
    while (end < source.length && !/\s/u.test(source[end] as string)) end += 1;
    list.push({ kind: 'word', text: source.slice(i, end) });
    i = end;
  }
  return list;
}

/** What is written on an arrow: a formula if it is one, and words if it is not (`heat`). */
function label(text: string): string {
  try {
    return `<mrow>${convert(text)}</mrow>`;
  } catch (error) {
    if (!(error instanceof NotChemistry)) throw error;
    return `<mtext>${escapeXml(text.trim())}</mtext>`;
  }
}

function convert(source: string): string {
  const out: string[] = [];
  for (const piece of pieces(source)) {
    if (piece.kind === 'arrow') {
      const mark = `<mo${piece.above === undefined ? '' : ' stretchy="true"'}>${piece.text}</mo>`;
      if (piece.above === undefined) out.push(mark);
      else if (piece.below === undefined) out.push(`<mover>${mark}${label(piece.above)}</mover>`);
      else out.push(`<munderover>${mark}${label(piece.below)}${label(piece.above)}</munderover>`);
      continue;
    }
    if (piece.text === '+') {
      out.push('<mo>+</mo>');
      continue;
    }
    out.push(formula(piece.text));
  }
  return out.join('');
}

/**
 * Converts chemical notation to a MathML fragment.
 *
 * `useDiagramAsset` on a refusal is what the affordance keys on: it separates
 * "this is malformed" from "this is a structure, and structures are diagrams".
 */
export function chemToMathML(notation: string): ChemMLResult {
  const source = unwrap(notation) ?? notation;
  if (source.trim().length === 0) {
    return { ok: false, reason: 'the notation is empty', useDiagramAsset: false };
  }
  if (source.length > MAX_NOTATION_LENGTH) return { ok: false, reason: `the notation is longer than ${MAX_NOTATION_LENGTH} characters`, useDiagramAsset: false };

  for (const [pattern, description] of STRUCTURE_MARKERS) {
    if (pattern.test(source)) {
      return {
        ok: false,
        reason: `${description} is a chemical structure, not notation — author it as a diagram asset with alt text and a long description (DEC-6)`,
        useDiagramAsset: true,
      };
    }
  }

  try {
    return { ok: true, mathml: convert(source) };
  } catch (error) {
    if (error instanceof NotChemistry) return { ok: false, reason: error.message, useDiagramAsset: false };
    throw error;
  }
}
