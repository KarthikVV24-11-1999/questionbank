/**
 * LaTeX → **real MathML** (ACC-02, TECH-STACK §1).
 *
 * MathML, not HTML-and-CSS that looks like mathematics: a screen reader can
 * read `<mfrac>` and cannot read a stack of styled `<span>`s, which is the
 * whole reason TECH-STACK chose a MathML emitter over KaTeX.
 *
 * **Why this is written here rather than delegated to Temml** (DEC-M8-45). TECH-STACK names Temml, and this file said to change to it at the first expression its subset could
 * not express. That day came: 29 of 74 expressions JEE and NEET papers use were refused. Temml was tried and draws all of them, with its chemistry extension; it is 214 kB
 * raw and 60 kB gzipped, and the learner app is 620 kB and 189 kB, so it would add a third to what a learner downloads. It cannot be kept out of that download: the first
 * practice question has an equation, and the service worker keeps every script for offline use, so a script loaded later is still a script downloaded. So the subset is
 * extended here instead, behind the same module, to the families those papers use.
 *
 * **Input is untrusted.** The grammar is closed: there are no macros (so nothing expands), no links, no HTML, no `\input`, no colour or size commands, and any command that is
 * not in a table below is refused by name. Source length, nesting and the number of elements are limited.
 *
 * **Deterministic by construction.** A pure function of the source string: no identifiers, no counters, no clock. The same LaTeX yields byte-identical MathML on every call
 * and on every surface, which is what M3-38's parity claim rests on.
 */

export type MathMLResult =
  | { readonly ok: true; readonly mathml: string }
  | { readonly ok: false; readonly reason: string; readonly command?: string };

export const MAX_SOURCE_LENGTH = 2000;
const MAX_DEPTH = 24;
const MAX_NODES = 1000;
const MAX_ROWS = 40;
const MAX_COLUMNS = 16;

/** Greek letters and other single characters that are a letter in a formula. */
const SYMBOLS: Readonly<Record<string, string>> = Object.freeze({
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ',
  pi: 'π', varpi: 'ϖ', rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'ϕ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  infty: '∞', partial: '∂', nabla: '∇', hbar: 'ℏ', ell: 'ℓ', aleph: 'ℵ', emptyset: '∅', varnothing: '∅', Re: 'ℜ', Im: 'ℑ', angle: '∠', measuredangle: '∡', triangle: '△', square: '□',
  forall: '∀', exists: '∃', prime: '′', degree: '°', imath: 'ı', jmath: 'ȷ', wp: '℘',
});

/** Operators, relations, arrows and marks, which become `<mo>`. */
const OPERATORS: Readonly<Record<string, string>> = Object.freeze({
  times: '×', cdot: '⋅', div: '÷', pm: '±', mp: '∓', ast: '∗', star: '⋆', circ: '∘', bullet: '∙', oplus: '⊕', otimes: '⊗', ominus: '⊖', odot: '⊙',
  cup: '∪', cap: '∩', setminus: '∖', wedge: '∧', land: '∧', vee: '∨', lor: '∨', neg: '¬', lnot: '¬', uplus: '⊎', sqcup: '⊔', sqcap: '⊓',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', sim: '∼', simeq: '≃', cong: '≅', equiv: '≡', propto: '∝', ll: '≪', gg: '≫', doteq: '≐', asymp: '≍',
  in: '∈', notin: '∉', ni: '∋', subset: '⊂', supset: '⊃', subseteq: '⊆', supseteq: '⊇', nsubseteq: '⊈', perp: '⊥', parallel: '∥', nparallel: '∦', mid: '∣', vdash: '⊢', models: '⊨',
  to: '→', rightarrow: '→', leftarrow: '←', gets: '←', leftrightarrow: '↔', Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', implies: '⟹', impliedby: '⟸', iff: '⟺',
  longrightarrow: '⟶', longleftarrow: '⟵', mapsto: '↦', uparrow: '↑', downarrow: '↓', updownarrow: '↕', rightleftharpoons: '⇌', leftrightharpoons: '⇋', nearrow: '↗', searrow: '↘', hookrightarrow: '↪',
  ldots: '…', dots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱', therefore: '∴', because: '∵', dagger: '†', ddagger: '‡', top: '⊤', bot: '⊥',
  lbrace: '{', rbrace: '}', langle: '⟨', rangle: '⟩', lceil: '⌈', rceil: '⌉', lfloor: '⌊', rfloor: '⌋', lvert: '|', rvert: '|', lVert: '‖', rVert: '‖', backslash: '\\', '%': '%', '$': '$', '&': '&', '#': '#', _: '_', '{': '{', '}': '}', '|': '‖',
});

/** Operators that carry limits above and below them, set in a line. */
const BIG_OPERATORS: Readonly<Record<string, string>> = Object.freeze({ sum: '∑', prod: '∏', coprod: '∐', bigcup: '⋃', bigcap: '⋂', bigoplus: '⨁', bigvee: '⋁', bigwedge: '⋀' });
/** Integrals, whose limits stand beside them. */
const INTEGRALS: Readonly<Record<string, string>> = Object.freeze({ int: '∫', iint: '∬', iiint: '∭', oint: '∮' });

/** Function names, set upright as `<mi>`; the ones marked carry limits. */
const FUNCTIONS: Readonly<Record<string, boolean>> = Object.freeze({
  sin: false, cos: false, tan: false, cot: false, sec: false, csc: false, arcsin: false, arccos: false, arctan: false, sinh: false, cosh: false, tanh: false, coth: false,
  log: false, ln: false, lg: false, exp: false, det: false, dim: false, ker: false, deg: false, arg: false, gcd: false, hom: false, Pr: false,
  lim: true, max: true, min: true, sup: true, inf: true, limsup: true, liminf: true,
});

const OPEN_DELIMITERS: Readonly<Record<string, string>> = Object.freeze({ '(': '(', '[': '[', '\\{': '{', '\\lbrace': '{', '|': '|', '\\|': '‖', '\\langle': '⟨', '\\lfloor': '⌊', '\\lceil': '⌈', '\\lvert': '|', '\\lVert': '‖', '/': '/', '.': '' });
const CLOSE_DELIMITERS: Readonly<Record<string, string>> = Object.freeze({ ')': ')', ']': ']', '\\}': '}', '\\rbrace': '}', '|': '|', '\\|': '‖', '\\rangle': '⟩', '\\rfloor': '⌋', '\\rceil': '⌉', '\\rvert': '|', '\\rVert': '‖', '/': '/', '.': '' });

/** Accents drawn over the thing they follow. */
const ACCENTS: Readonly<Record<string, { readonly mark: string; readonly stretchy: boolean; readonly under?: boolean }>> = Object.freeze({
  overline: { mark: '¯', stretchy: false }, bar: { mark: '¯', stretchy: false }, vec: { mark: '→', stretchy: false }, hat: { mark: '^', stretchy: false }, widehat: { mark: '^', stretchy: true },
  dot: { mark: '˙', stretchy: false }, ddot: { mark: '¨', stretchy: false }, tilde: { mark: '~', stretchy: false }, widetilde: { mark: '~', stretchy: true }, check: { mark: 'ˇ', stretchy: false },
  acute: { mark: '´', stretchy: false }, grave: { mark: '`', stretchy: false }, breve: { mark: '˘', stretchy: false },
  overrightarrow: { mark: '→', stretchy: true }, overleftarrow: { mark: '←', stretchy: true }, overleftrightarrow: { mark: '↔', stretchy: true },
  underline: { mark: '_', stretchy: true, under: true }, underrightarrow: { mark: '→', stretchy: true, under: true }, underleftarrow: { mark: '←', stretchy: true, under: true },
});

type Font = 'italic' | 'normal' | 'bold' | 'bb' | 'cal' | 'frak';
const FONTS: Readonly<Record<string, Font>> = Object.freeze({
  mathrm: 'normal', textrm: 'normal', mathsf: 'normal', mathtt: 'normal', mathbf: 'bold', textbf: 'bold', boldsymbol: 'bold', bm: 'bold', mathit: 'italic', textit: 'italic', mathbb: 'bb', mathcal: 'cal', mathscr: 'cal', mathfrak: 'frak',
});

/** Mathematical alphanumerics, which every browser draws without being told a font variant. */
const LETTER_EXCEPTIONS: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  bb: { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' },
  cal: { B: 'ℬ', E: 'ℰ', F: 'ℱ', H: 'ℋ', I: 'ℐ', L: 'ℒ', M: 'ℳ', R: 'ℛ', e: 'ℯ', g: 'ℊ', o: 'ℴ' },
  frak: { C: 'ℭ', H: 'ℌ', I: 'ℑ', R: 'ℜ', Z: 'ℨ' },
});
const LETTER_STARTS: Readonly<Record<string, readonly [number, number]>> = Object.freeze({ bold: [0x1d400, 0x1d41a], bb: [0x1d538, 0x1d552], cal: [0x1d49c, 0x1d4b6], frak: [0x1d504, 0x1d51e] });

function inFont(letter: string, font: Font): string {
  if (font === 'italic' || font === 'normal') return letter;
  const exception = LETTER_EXCEPTIONS[font]?.[letter];
  if (exception !== undefined) return exception;
  const start = LETTER_STARTS[font] as readonly [number, number];
  if (/[A-Z]/u.test(letter)) return String.fromCodePoint(start[0] + letter.charCodeAt(0) - 65);
  if (/[a-z]/u.test(letter)) return String.fromCodePoint(start[1] + letter.charCodeAt(0) - 97);
  if (/[0-9]/u.test(letter) && (font === 'bold' || font === 'bb')) return String.fromCodePoint((font === 'bold' ? 0x1d7ce : 0x1d7d8) + letter.charCodeAt(0) - 48);
  return letter;
}

/** A table's own entry, never one a plain object inherits (`\constructor`). */
function own<T>(table: Readonly<Record<string, T>>, name: string): T | undefined {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

function escapeXml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

class LatexError extends Error {
  constructor(
    message: string,
    readonly command?: string,
  ) {
    super(message);
  }
}

interface State {
  readonly src: string;
  at: number;
  depth: number;
  nodes: number;
}

interface Piece {
  readonly ml: string;
  /** A big operator or a limit-like function: scripts go above and below it. */
  readonly limits?: boolean;
}

function spend(st: State, count = 1): void {
  st.nodes += count;
  if (st.nodes > MAX_NODES) throw new LatexError('the expression is too long to draw');
}

function skipSpace(st: State): void {
  while (st.at < st.src.length && /\s/u.test(st.src[st.at] as string)) st.at += 1;
}

function descend<T>(st: State, work: () => T): T {
  st.depth += 1;
  if (st.depth > MAX_DEPTH) throw new LatexError('the expression has too many brackets inside brackets');
  try {
    return work();
  } finally {
    st.depth -= 1;
  }
}

function commandAt(st: State): string {
  const match = /^\\([A-Za-z]+|[^A-Za-z])/u.exec(st.src.slice(st.at, st.at + 40));
  if (match === null) throw new LatexError('a stray backslash at the end');
  return match[1] as string;
}

/** The raw text of a braced argument, for `\text` and `\operatorname`, where nothing inside is a formula. */
function rawGroup(st: State): string {
  skipSpace(st);
  if (st.src[st.at] !== '{') throw new LatexError('a command that needs {…} after it does not have it');
  const end = st.src.indexOf('}', st.at);
  if (end < 0) throw new LatexError('an unclosed group');
  const text = st.src.slice(st.at + 1, end);
  if (text.includes('{') || text.includes('\\')) throw new LatexError('text inside \\text{…} cannot hold a command or another group');
  st.at = end + 1;
  return text;
}

function optionalSquare(st: State, ctx: Font): string | undefined {
  skipSpace(st);
  if (st.src[st.at] !== '[') return undefined;
  const end = st.src.indexOf(']', st.at);
  if (end < 0) throw new LatexError('an unclosed [');
  const inner: State = { src: st.src.slice(st.at + 1, end), at: 0, depth: st.depth, nodes: st.nodes };
  st.at = end + 1;
  const row = parseRow(inner, ctx, new Set());
  st.nodes = inner.nodes;
  return `<mrow>${row.ml}</mrow>`;
}

/** One argument: a braced group, or a single character or command. */
function parseArgument(st: State, ctx: Font): string {
  skipSpace(st);
  if (st.at >= st.src.length) throw new LatexError('the expression ends where an argument was expected');
  const char = st.src[st.at] as string;
  if (char === '{') return parseGroup(st, ctx);
  if (/[0-9]/u.test(char)) {
    st.at += 1;
    spend(st);
    return `<mn>${inFont(char, ctx)}</mn>`;
  }
  return parseAtom(st, ctx).ml;
}

function parseGroup(st: State, ctx: Font): string {
  st.at += 1;
  const row = descend(st, () => parseRow(st, ctx, new Set(['}'])));
  if (row.stop !== '}') throw new LatexError('an unclosed group');
  st.at += 1;
  return row.count === 1 ? row.ml : `<mrow>${row.ml}</mrow>`;
}

interface Row {
  readonly ml: string;
  /** What ended the row, left unread: `}`, `&`, a row break, `\right`, `\end`; `null` at the end of the source. */
  readonly stop: string | null;
  /** How many elements it holds: a group of one is that element, not a row around it. */
  readonly count: number;
}

function parseRow(st: State, ctx: Font, stops: ReadonlySet<string>): Row {
  const parts: string[] = [];
  for (;;) {
    skipSpace(st);
    if (st.at >= st.src.length) return { ml: parts.join(''), stop: null, count: parts.length };
    const char = st.src[st.at] as string;
    if (char === '}') {
      if (stops.has('}')) return { ml: parts.join(''), stop: '}', count: parts.length };
      throw new LatexError('a closing brace with no group');
    }
    if (char === '&') {
      if (stops.has('&')) return { ml: parts.join(''), stop: '&', count: parts.length };
      throw new LatexError('an & outside a matrix or a table');
    }
    if (char === '\\') {
      const name = commandAt(st);
      if (name === '\\') {
        if (stops.has('\\\\')) return { ml: parts.join(''), stop: '\\\\', count: parts.length };
        throw new LatexError('a line break outside a matrix or a table');
      }
      if (name === 'right') {
        if (stops.has('right')) return { ml: parts.join(''), stop: 'right', count: parts.length };
        throw new LatexError('a \\right with no \\left');
      }
      if (name === 'end') {
        if (stops.has('end')) return { ml: parts.join(''), stop: 'end', count: parts.length };
        throw new LatexError('an \\end with no \\begin');
      }
      if (name === 'displaystyle' || name === 'textstyle' || name === 'scriptstyle') {
        st.at += 1 + name.length;
        const rest = parseRow(st, ctx, stops);
        parts.push(`<mstyle displaystyle="${name === 'displaystyle' ? 'true' : 'false'}">${rest.ml}</mstyle>`);
        return { ml: parts.join(''), stop: rest.stop, count: parts.length };
      }
    }
    parts.push(parseScripted(st, ctx));
  }
}

/** An atom with whatever scripts follow it. */
function parseScripted(st: State, ctx: Font): string {
  skipSpace(st);
  const first = st.src[st.at];
  const base: Piece = first === '^' || first === '_' ? { ml: '<mrow></mrow>' } : parseAtom(st, ctx);
  let sub: string | undefined;
  let sup: string | undefined;
  for (;;) {
    skipSpace(st);
    const char = st.src[st.at];
    if (char === '_' && sub === undefined) {
      st.at += 1;
      sub = parseArgument(st, ctx);
    } else if (char === '^' && sup === undefined) {
      st.at += 1;
      sup = parseArgument(st, ctx);
    } else if (char === "'") {
      st.at += 1;
      spend(st);
      sup = sup === undefined ? '<mo>′</mo>' : `<mrow>${sup}<mo>′</mo></mrow>`;
    } else if (char === '\\' && /^\\(limits|nolimits)(?![A-Za-z])/u.test(st.src.slice(st.at, st.at + 10))) {
      st.at += commandAt(st).length + 1;
    } else break;
  }
  spend(st);
  if (sub === undefined && sup === undefined) return base.ml;
  if (base.limits === true) {
    if (sub !== undefined && sup !== undefined) return `<munderover>${base.ml}${sub}${sup}</munderover>`;
    return sub !== undefined ? `<munder>${base.ml}${sub}</munder>` : `<mover>${base.ml}${sup as string}</mover>`;
  }
  if (sub !== undefined && sup !== undefined) return `<msubsup>${base.ml}${sub}${sup}</msubsup>`;
  return sub !== undefined ? `<msub>${base.ml}${sub}</msub>` : `<msup>${base.ml}${sup as string}</msup>`;
}

const mo = (value: string): string => `<mo>${escapeXml(value)}</mo>`;

function parseDelimiter(st: State, table: Readonly<Record<string, string>>, what: string): string {
  skipSpace(st);
  const char = st.src[st.at];
  if (char === undefined) throw new LatexError(`a \\${what} with no bracket after it`);
  const key = char === '\\' ? `\\${commandAt(st)}` : char;
  const shown = table[key];
  if (shown === undefined) throw new LatexError(`"${key}" is not a bracket that can follow \\${what}`);
  st.at += key.length;
  return shown;
}

function parseEnvironment(st: State, ctx: Font): Piece {
  const name = rawGroup(st);
  const fences: Readonly<Record<string, readonly [string, string]>> = { pmatrix: ['(', ')'], bmatrix: ['[', ']'], Bmatrix: ['{', '}'], vmatrix: ['|', '|'], Vmatrix: ['‖', '‖'], matrix: ['', ''], smallmatrix: ['', ''], cases: ['{', ''], array: ['', ''], aligned: ['', ''], align: ['', ''], split: ['', ''], gathered: ['', ''] };
  const fence = fences[name];
  if (fence === undefined) throw new LatexError(`\\begin{${name}} is not something this page can draw.`, `\\begin{${name}}`);
  if (name === 'array') rawGroup(st);
  const rows: string[][] = [];
  let cells: string[] = [];
  for (;;) {
    const row = descend(st, () => parseRow(st, ctx, new Set(['&', '\\\\', 'end'])));
    if (row.stop === null) throw new LatexError(`a \\begin{${name}} with no \\end{${name}}`);
    cells.push(row.ml);
    if (cells.length > MAX_COLUMNS) throw new LatexError('a matrix with too many columns');
    if (row.stop === '&') {
      st.at += 1;
      continue;
    }
    if (row.stop === '\\\\') {
      st.at += 2;
      rows.push(cells);
      cells = [];
      if (rows.length > MAX_ROWS) throw new LatexError('a matrix with too many rows');
      continue;
    }
    st.at += 4;
    const closing = rawGroup(st);
    if (closing !== name) throw new LatexError(`\\begin{${name}} closed by \\end{${closing}}`);
    if (cells.length > 1 || (cells[0] ?? '') !== '') rows.push(cells);
    break;
  }
  spend(st, rows.length * 2);
  const align = name === 'cases' ? ' columnalign="left"' : name === 'aligned' || name === 'align' || name === 'split' ? ' columnalign="right left"' : '';
  const table = `<mtable${align}>${rows.map((one) => `<mtr>${one.map((cell) => `<mtd>${cell}</mtd>`).join('')}</mtr>`).join('')}</mtable>`;
  return { ml: `<mrow>${fence[0] === '' ? '' : mo(fence[0])}${table}${fence[1] === '' ? '' : mo(fence[1])}</mrow>` };
}

/** An atom, before any script attaches to it. */
function parseAtom(st: State, ctx: Font): Piece {
  skipSpace(st);
  if (st.at >= st.src.length) throw new LatexError('the expression ends where an argument was expected');
  const char = st.src[st.at] as string;
  spend(st);

  if (char === '{') return { ml: parseGroup(st, ctx) };
  if (char === '}') throw new LatexError('a closing brace with no group');

  if (char === '\\') {
    const name = commandAt(st);
    st.at += 1 + name.length;
    return parseCommand(st, ctx, name);
  }

  st.at += 1;
  if (/[0-9]/u.test(char) || (char === '.' && /[0-9]/u.test(st.src[st.at] ?? ''))) {
    // Digits run together into one `<mn>`, so 981 is a number and not three.
    let number = char;
    while (st.at < st.src.length && /[0-9]/u.test(st.src[st.at] as string)) number += st.src[st.at++];
    if (st.src[st.at] === '.' && /[0-9]/u.test(st.src[st.at + 1] ?? '') && !number.includes('.')) {
      number += '.';
      st.at += 1;
      while (st.at < st.src.length && /[0-9]/u.test(st.src[st.at] as string)) number += st.src[st.at++];
    }
    return { ml: `<mn>${[...number].map((digit) => inFont(digit, ctx)).join('')}</mn>` };
  }
  if (/\p{L}/u.test(char)) return { ml: ctx === 'normal' ? `<mi mathvariant="normal">${char}</mi>` : `<mi>${escapeXml(inFont(char, ctx))}</mi>` };
  if (char === '-') return { ml: mo('−') };
  if (char === '*') return { ml: mo('∗') };
  if (char === '~') return { ml: '<mspace width="0.3em"/>' };
  if (char === '&' || char === '#' || char === '%' || char === '$') throw new LatexError(`"${char}" on its own is not something this page can draw; write \\${char} for the sign`);
  if (char === "'") return { ml: mo('′') };
  return { ml: mo(char) };
}

function parseCommand(st: State, ctx: Font, name: string): Piece {
  switch (name) {
    case 'frac':
    case 'dfrac':
    case 'tfrac':
    case 'cfrac': {
      const numerator = parseArgument(st, ctx);
      const denominator = parseArgument(st, ctx);
      return { ml: `<mfrac>${numerator}${denominator}</mfrac>` };
    }
    case 'binom':
    case 'dbinom':
    case 'tbinom': {
      const top = parseArgument(st, ctx);
      const bottom = parseArgument(st, ctx);
      return { ml: `<mrow>${mo('(')}<mfrac linethickness="0">${top}${bottom}</mfrac>${mo(')')}</mrow>` };
    }
    case 'sqrt': {
      const index = optionalSquare(st, ctx);
      const body = parseArgument(st, ctx);
      return { ml: index === undefined ? `<msqrt>${body}</msqrt>` : `<mroot>${body}${index}</mroot>` };
    }
    case 'left': {
      const open = parseDelimiter(st, OPEN_DELIMITERS, 'left');
      const row = descend(st, () => parseRow(st, ctx, new Set(['right'])));
      if (row.stop !== 'right') throw new LatexError('a \\left with no matching \\right');
      st.at += 6;
      const close = parseDelimiter(st, CLOSE_DELIMITERS, 'right');
      return { ml: `<mrow>${open === '' ? '' : mo(open)}${row.ml}${close === '' ? '' : mo(close)}</mrow>` };
    }
    case 'big': case 'Big': case 'bigg': case 'Bigg': case 'bigl': case 'Bigl': case 'biggl': case 'Biggl': case 'bigr': case 'Bigr': case 'biggr': case 'Biggr': {
      skipSpace(st);
      const char = st.src[st.at];
      const key = char === '\\' ? `\\${commandAt(st)}` : (char ?? '');
      const shown = OPEN_DELIMITERS[key] ?? CLOSE_DELIMITERS[key];
      if (shown === undefined) throw new LatexError(`"${key}" is not a bracket that can follow \\${name}`);
      st.at += key.length;
      return { ml: mo(shown) };
    }
    case 'begin':
      return parseEnvironment(st, ctx);
    case 'text':
    case 'mbox':
    case 'textnormal':
      return { ml: `<mtext>${escapeXml(rawGroup(st)).replaceAll(' ', '\u00a0')}</mtext>` };
    case 'operatorname':
      return { ml: `<mi>${escapeXml(rawGroup(st))}</mi>` };
    case 'xrightarrow':
    case 'xleftarrow': {
      const below = optionalSquare(st, ctx);
      const above = parseArgument(st, ctx);
      const arrow = `<mo stretchy="true">${name === 'xrightarrow' ? '→' : '←'}</mo>`;
      return { ml: below === undefined ? `<mover>${arrow}${above}</mover>` : `<munderover>${arrow}${below}${above}</munderover>` };
    }
    case 'overset':
    case 'stackrel': {
      const over = parseArgument(st, ctx);
      return { ml: `<mover>${parseArgument(st, ctx)}${over}</mover>` };
    }
    case 'underset': {
      const under = parseArgument(st, ctx);
      return { ml: `<munder>${parseArgument(st, ctx)}${under}</munder>` };
    }
    case ',': case ';': case ' ':
      return { ml: '<mspace width="0.2em"/>' };
    case ':':
      return { ml: '<mspace width="0.22em"/>' };
    case '!':
      return { ml: '' };
    case 'quad':
      return { ml: '<mspace width="1em"/>' };
    case 'qquad':
      return { ml: '<mspace width="2em"/>' };
    case 'limits':
    case 'nolimits':
      return { ml: '' };
    default:
  }
  const font = own(FONTS, name);
  if (font !== undefined) return { ml: parseArgument(st, font) };
  const accent = own(ACCENTS, name);
  if (accent !== undefined) {
    const body = parseArgument(st, ctx);
    const mark = `<mo${accent.stretchy ? ' stretchy="true"' : ''}>${escapeXml(accent.mark)}</mo>`;
    if (accent.under === true) return { ml: `<munder>${body}${mark}</munder>` };
    return { ml: `<mover>${body}${mark}</mover>` };
  }
  const symbol = own(SYMBOLS, name);
  if (symbol !== undefined) return { ml: `<mi>${escapeXml(symbol)}</mi>` };
  const big = own(BIG_OPERATORS, name);
  if (big !== undefined) return { ml: `<mo>${big}</mo>`, limits: true as const };
  const integral = own(INTEGRALS, name);
  if (integral !== undefined) return { ml: `<mo>${integral}</mo>` };
  if (Object.hasOwn(FUNCTIONS, name)) return FUNCTIONS[name] === true ? { ml: `<mi>${name}</mi>`, limits: true } : { ml: `<mi>${name}</mi>` };
  const operator = own(OPERATORS, name);
  if (operator !== undefined) return { ml: mo(operator) };
  // Refused rather than passed through: a command nobody taught the renderer would reach a student as literal backslash text, and a page that quietly dropped it would
  // change what the question says. The name is given so that the teacher can see which one it is.
  throw new LatexError(`\\${name} is not something this page can draw.`, `\\${name}`);
}

/**
 * Converts LaTeX to a MathML fragment.
 *
 * Returns a reason rather than throwing: an unrenderable expression is a publication precondition (FR-QM-14 rule 2), and a precondition that arrives as an exception is one
 * the caller handles by crashing. A command that is not known is named in `command`, so that a page can say which.
 */
export function latexToMathML(latex: string): MathMLResult {
  if (latex.trim().length === 0) return { ok: false, reason: 'the expression is empty' };
  if (latex.length > MAX_SOURCE_LENGTH) return { ok: false, reason: `the expression is longer than ${MAX_SOURCE_LENGTH} characters` };

  try {
    const st: State = { src: latex, at: 0, depth: 0, nodes: 0 };
    const row = parseRow(st, 'italic', new Set());
    return { ok: true, mathml: row.ml };
  } catch (error) {
    if (error instanceof LatexError) return error.command === undefined ? { ok: false, reason: error.message } : { ok: false, reason: error.message, command: error.command };
    throw error;
  }
}
