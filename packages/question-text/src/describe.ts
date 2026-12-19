/**
 * An equation read as a sentence, from the MathML the renderer draws it as, so that there is one grammar and the reading cannot disagree with the picture. The reading is a
 * first draft for the teacher to correct: it says "x squared", "30 degrees", "the integral from 0 to 1 of", and never anything it does not know (an unknown mark is read as itself).
 */
interface Node {
  readonly tag: string;
  readonly attrs: string;
  readonly kids: readonly (Node | string)[];
}

function parse(mathml: string): Node {
  const root: { tag: string; attrs: string; kids: (Node | string)[] } = { tag: 'root', attrs: '', kids: [] };
  const stack = [root];
  for (const part of mathml.split(/(<[^>]*>)/u)) {
    if (part === '') continue;
    const top = stack[stack.length - 1] as typeof root;
    if (!part.startsWith('<')) {
      top.kids.push(part.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
    } else if (part.startsWith('</')) {
      stack.pop();
    } else {
      const match = /^<([a-z]+)([^>]*?)(\/?)>$/u.exec(part);
      if (match === null) continue;
      const node = { tag: match[1] as string, attrs: match[2] as string, kids: [] as (Node | string)[] };
      top.kids.push(node);
      if (match[3] !== '/') stack.push(node);
    }
  }
  return root;
}

const GREEK: Readonly<Record<string, string>> = {
  α: 'alpha', β: 'beta', γ: 'gamma', δ: 'delta', ε: 'epsilon', ζ: 'zeta', η: 'eta', θ: 'theta', ϑ: 'theta', ι: 'iota', κ: 'kappa', λ: 'lambda', μ: 'mu', ν: 'nu', ξ: 'xi', π: 'pi', ϖ: 'pi', ρ: 'rho', ϱ: 'rho', σ: 'sigma', ς: 'sigma',
  τ: 'tau', υ: 'upsilon', φ: 'phi', ϕ: 'phi', χ: 'chi', ψ: 'psi', ω: 'omega', Γ: 'capital gamma', Δ: 'delta', Θ: 'capital theta', Λ: 'capital lambda', Ξ: 'capital xi', Π: 'capital pi', Σ: 'capital sigma', Υ: 'capital upsilon', Φ: 'capital phi', Ψ: 'capital psi', Ω: 'omega',
  '∞': 'infinity', '∂': 'partial', '∇': 'del', ℏ: 'h bar', ℓ: 'l', ℝ: 'the real numbers', ℕ: 'the natural numbers', ℤ: 'the integers', ℚ: 'the rational numbers', ℂ: 'the complex numbers', '∅': 'the empty set', '∠': 'angle', '△': 'triangle', '∡': 'angle', '∀': 'for all', '∃': 'there exists', '□': 'square',
};

const OPERATORS: Readonly<Record<string, string>> = {
  '+': 'plus', '−': 'minus', '×': 'times', '⋅': 'times', '÷': 'divided by', '=': 'equals', '≠': 'is not equal to', '<': 'is less than', '>': 'is greater than', '≤': 'is less than or equal to', '≥': 'is greater than or equal to',
  '≈': 'is approximately equal to', '∼': 'is similar to', '≅': 'is congruent to', '≡': 'is identical to', '∝': 'is proportional to', '≪': 'is much less than', '≫': 'is much greater than', '∈': 'is in', '∉': 'is not in', '∋': 'contains',
  '⊂': 'is a subset of', '⊃': 'is a superset of', '⊆': 'is a subset of or equal to', '⊇': 'is a superset of or equal to', '∪': 'union', '∩': 'intersection', '∖': 'without', '⊥': 'is perpendicular to', '∥': 'is parallel to', '∣': 'divides',
  '⇒': 'implies', '⟹': 'implies', '⇐': 'is implied by', '⇔': 'if and only if', '⟺': 'if and only if', '→': 'tends to', '←': 'comes from', '↔': 'goes both ways to', '⟶': 'tends to', '↦': 'maps to', '⇌': 'is in equilibrium with',
  '…': 'and so on', '⋯': 'and so on', '∴': 'therefore', '∵': 'because', '±': 'plus or minus', '∓': 'minus or plus', '∠': 'angle', '△': 'triangle', '∡': 'angle', '∀': 'for all', '∃': 'there exists', '¬': 'not', '∧': 'and', '∨': 'or',
  '(': 'open bracket', ')': 'close bracket', '[': 'open square bracket', ']': 'close square bracket', '{': 'open brace', '}': 'close brace', '|': 'bar', '‖': 'double bar', '⟨': 'open angle bracket', '⟩': 'close angle bracket', '%': 'percent', '∘': 'degrees',
  '∑': 'the sum', '∏': 'the product', '∫': 'the integral', '∬': 'the double integral', '∭': 'the triple integral', '∮': 'the contour integral', '⋃': 'the union', '⋂': 'the intersection', '∗': 'times', ',': 'comma', '′': 'prime', '∙': 'dot', '/': 'over',
};

const ACCENTS: Readonly<Record<string, (base: string) => string>> = {
  '^': (b) => `${b} hat`, '¯': (b) => `${b} bar`, '→': (b) => `vector ${b}`, '←': (b) => `${b} with a left arrow over it`, '↔': (b) => `${b} with a double arrow over it`, '˙': (b) => `${b} dot`, '¨': (b) => `${b} double dot`, '~': (b) => `${b} tilde`, 'ˇ': (b) => `${b} check`,
};

/** Whether the notation being read is chemistry, where a small number below a symbol is a count, a mark after one is a charge, and a dash is a bond. */
let chemistry = false;
/** Whether a mark being read stands in a script: only there is a sign after a symbol a charge. */
let inScript = false;
const scripted = (read: () => string): string => {
  inScript = true;
  try {
    return read();
  } finally {
    inScript = false;
  }
};

const text = (node: Node | string): string => (typeof node === 'string' ? node : node.kids.map(text).join(''));
const join = (parts: readonly string[]): string => parts.filter((one) => one !== '').join(' ');

function words(node: Node | string): string {
  if (typeof node === 'string') return node;
  const kids = node.kids.filter((kid): kid is Node => typeof kid !== 'string');
  const say = (kid: Node | undefined): string => (kid === undefined ? '' : words(kid));
  switch (node.tag) {
    case 'mi': {
      const letters = text(node);
      return GREEK[letters] ?? letters.normalize('NFKC');
    }
    case 'mn':
      return text(node);
    case 'mtext':
      return text(node).replaceAll('\u00a0', ' ').trim();
    case 'mo': {
      const mark = text(node);
      if (chemistry) {
        if (mark === '→') return 'gives';
        const charge = /^(\d*)([+−])$/u.exec(mark);
        if (charge !== null && (inScript || mark !== '−')) return join([charge[1] as string, charge[2] === '+' ? 'plus' : 'minus']);
        if (mark === '−') return 'single bond';
        if (mark === '=') return 'double bond';
        if (mark === '≡') return 'triple bond';
      }
      return OPERATORS[mark] ?? mark;
    }
    case 'mspace':
      return '';
    case 'mfrac':
      return node.attrs.includes('linethickness="0"') ? `${say(kids[0])} choose ${say(kids[1])}` : `${say(kids[0])} over ${say(kids[1])}`;
    case 'msqrt':
      return `the square root of ${join(kids.map(words))}`;
    case 'mroot': {
      const index = text(kids[1] as Node);
      return `the ${index === '3' ? 'cube' : index === '2' ? 'square' : `${index}th`} root of ${say(kids[0])}`;
    }
    case 'msup':
      if (chemistry) return `${say(kids[0])} ${scripted(() => say(kids[1]))}`;
      return superscript(say(kids[0]), kids[1] as Node);
    case 'msub':
      if (chemistry) return `${say(kids[0])} ${say(kids[1])}`;
      return `${say(kids[0])} sub ${say(kids[1])}`;
    case 'msubsup': {
      const base = kids[0] as Node;
      if (isOperator(base)) return operatorWords(base, say(kids[1]), say(kids[2]));
      if (chemistry) return `${say(kids[0])} ${say(kids[1])} ${scripted(() => say(kids[2]))}`;
      return `${say(kids[0])} sub ${say(kids[1])} ${superscript('', kids[2] as Node)}`.trim();
    }
    case 'munderover':
      return isOperator(kids[0] as Node) ? operatorWords(kids[0] as Node, say(kids[1]), say(kids[2])) : arrowWords(kids[0] as Node, say(kids[2]), say(kids[1]));
    case 'munder': {
      const base = kids[0] as Node;
      if (isOperator(base)) return operatorWords(base, say(kids[1]), '');
      const mark = text(kids[1] as Node);
      return mark === '_' ? `${say(base)} underlined` : `${say(base)} under ${say(kids[1])}`;
    }
    case 'mover': {
      const base = kids[0] as Node;
      const mark = text(kids[1] as Node);
      if (isOperator(base)) return operatorWords(base, '', say(kids[1]));
      if (base.tag === 'mo' && /^[→←⇌⇒]$/u.test(text(base))) return arrowWords(base, say(kids[1]), '');
      const accent = ACCENTS[mark];
      return accent === undefined ? `${say(base)} with ${say(kids[1])} over it` : accent(say(base));
    }
    case 'mmultiscripts': {
      const base = say(kids[0]);
      const marks = kids.filter((kid) => kid.tag !== 'mprescripts');
      const after = marks.slice(1, 3).map((kid) => (kid.tag === 'none' ? '' : words(kid)));
      const split = kids.findIndex((kid) => kid.tag === 'mprescripts');
      const before = kids.slice(split + 1).map((kid) => (kid.tag === 'none' ? '' : words(kid)));
      return join([base, before[1] === '' || before[1] === undefined ? '' : `with mass number ${before[1]}`, before[0] === '' || before[0] === undefined ? '' : `and atomic number ${before[0]}`, after[0] ?? '', after[1] ?? '']);
    }
    case 'mtable': {
      const rows = kids.map((row) => (row.kids.filter((cell): cell is Node => typeof cell !== 'string') as Node[]).map((cell) => join(cell.kids.map(words))).join(', '));
      return rows.length === 1 ? (rows[0] as string) : `${rows.map((row, index) => `row ${index + 1}: ${row}`).join('; ')}`;
    }
    case 'mrow': {
      // `\mathrm{kg}` is one word, written as letters in a row
      if (kids.length > 1 && kids.every((kid) => kid.tag === 'mi' && kid.attrs.includes('normal'))) return kids.map(words).join('');
      const first = kids[0];
      const last = kids[kids.length - 1];
      const table = kids.find((kid) => kid.tag === 'mtable');
      if (table !== undefined) {
        const open = first !== undefined && first.tag === 'mo' ? text(first) : '';
        const close = last !== undefined && last.tag === 'mo' && last !== first ? text(last) : '';
        const body = words(table);
        if (open === '{' && close === '') return `cases, ${body}`;
        if (open === '|' || open === '‖') return `the determinant with ${body}`;
        return `the matrix with ${body}`;
      }
      if (first !== undefined && first.tag === 'mo' && text(first) === '(' && kids.length === 3 && (kids[1] as Node).tag === 'mfrac' && (kids[1] as Node).attrs.includes('linethickness="0"')) return words(kids[1] as Node);
      return join(kids.map(words));
    }
    default:
      return join(kids.map(words));
  }
}

function isOperator(node: Node): boolean {
  return (node.tag === 'mo' && /^[∑∏∫∬∭∮⋃⋂]$/u.test(text(node))) || (node.tag === 'mi' && /^(lim|max|min|sup|inf|limsup|liminf)$/u.test(text(node)));
}

function operatorWords(op: Node, lower: string, upper: string): string {
  const name = op.tag === 'mi' ? `the ${text(op) === 'lim' ? 'limit' : text(op)}` : (OPERATORS[text(op)] as string);
  if (op.tag === 'mi') return lower === '' ? `${name} of` : `${name} as ${lower} of`;
  const sum = /[∑∏⋃⋂]/u.test(text(op));
  if (lower !== '' && upper !== '') return `${name} from ${lower} to ${upper} of`;
  if (lower !== '') return `${name} ${sum ? 'over' : 'from'} ${lower} of`;
  return upper === '' ? `${name} of` : `${name} up to ${upper} of`;
}

function arrowWords(arrow: Node, above: string, below: string): string {
  const mark = text(arrow);
  const name = mark === '→' ? 'gives' : mark === '⇌' ? 'is in equilibrium with' : (OPERATORS[mark] ?? mark);
  return join([name, above === '' ? '' : `with ${above} on the arrow`, below === '' ? '' : `and ${below} under it`]);
}

function superscript(base: string, exponent: Node): string {
  const shown = text(exponent);
  const spoken = words(exponent);
  if (exponent.tag === 'mo' && shown === '∘') return `${base} degrees`.trim();
  if (/^′+$/u.test(shown)) return `${base} ${['', 'prime', 'double prime', 'triple prime'][shown.length] ?? 'prime'}`.trim();
  if (exponent.tag === 'mo' && shown === '′') return `${base} prime`.trim();
  if (exponent.tag === 'mn' && shown === '2') return `${base} squared`.trim();
  if (exponent.tag === 'mn' && shown === '3') return `${base} cubed`.trim();
  return `${base} to the power ${spoken}`.trim();
}

export function sayMathML(mathml: string, options: { readonly chemistry?: boolean } = {}): string {
  chemistry = options.chemistry === true;
  try {
    return words(parse(mathml)).replace(/\s+/gu, ' ').trim();
  } finally {
    chemistry = false;
  }
}
