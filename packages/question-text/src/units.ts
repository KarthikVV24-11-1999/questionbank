/**
 * SI units written inside `\mathrm{…}` or `\text{…}`, said as words: "20 metres per second", not "20 m over s". Only a group that is wholly units is taken for units, and only where
 * a number stands before it or it is a ratio, so that an upright letter that is a name (a vector A, the d of an integral) is read as it was.
 */
const BASE: Readonly<Record<string, readonly [string, string]>> = {
  m: ['metre', 'metres'], s: ['second', 'seconds'], g: ['gram', 'grams'], N: ['newton', 'newtons'], J: ['joule', 'joules'], W: ['watt', 'watts'], V: ['volt', 'volts'], A: ['ampere', 'amperes'],
  '\\Omega': ['ohm', 'ohms'], Ω: ['ohm', 'ohms'], mol: ['mole', 'moles'], K: ['kelvin', 'kelvin'], C: ['coulomb', 'coulombs'], Hz: ['hertz', 'hertz'], Pa: ['pascal', 'pascals'], L: ['litre', 'litres'],
};
const PREFIXES: Readonly<Record<string, string>> = { k: 'kilo', c: 'centi', m: 'milli', M: 'mega', n: 'nano', '\\mu': 'micro', μ: 'micro' };

function named(symbol: string): readonly [string, string] | null {
  const plain = BASE[symbol];
  if (plain !== undefined) return plain;
  for (const [prefix, word] of Object.entries(PREFIXES)) {
    const rest = symbol.startsWith(prefix) ? BASE[symbol.slice(prefix.length).trim()] : undefined;
    if (rest !== undefined) return [`${word}${rest[0]}`, `${word}${rest[1]}`];
  }
  return null;
}

/** `m`, `s^2`, `s^{-1}`, with the space, dot or thin space that multiplies them. */
const FACTOR = /^(?:\\cdot|\\,|\\;|\\ |~|\.|·|\s)*((?:\\mu\s?)?(?:\\Omega|[A-Za-zΩμ]+))(?:\^(?:\{\s*(-?\d)\s*\}|(\d)))?/u;

const raised = (words: string, power: number): string => (power === 1 ? words : power === 2 ? `${words} squared` : power === 3 ? `${words} cubed` : `${words} to the power ${power}`);

/** The words of a unit expression, or `null` when it is not one. */
export function unitWords(expression: string, one: boolean): string | null {
  const sides = expression.split('/');
  if (sides.length > 2 || expression.trim() === '') return null;
  const above: { readonly name: readonly [string, string]; readonly power: number }[] = [];
  const below: typeof above = [];
  for (const [side, text] of sides.entries()) {
    let rest = text.trim();
    if (rest === '') return null;
    while (rest !== '') {
      const found = FACTOR.exec(rest);
      const name = found === null ? null : named((found[1] as string).replace(/\s/gu, ''));
      if (found === null || name === null) return null;
      const power = Number(found[2] ?? found[3] ?? 1);
      if (power === 0) return null;
      ((side === 0) === power > 0 ? above : below).push({ name, power: Math.abs(power) });
      rest = rest.slice(found[0].length).trim();
    }
  }
  const top = above.map((factor, at) => raised(factor.name[at === above.length - 1 && !one ? 1 : 0], factor.power));
  const bottom = below.map((factor) => raised(factor.name[0], factor.power));
  return [...top, ...(bottom.length === 0 ? [] : ['per', ...bottom])].join(' ');
}

/** The equation with each group that is units written as the words for them, to be read aloud. What is drawn is not touched. */
export function withUnitsSaid(source: string): string {
  return source.replace(/\\(?:mathrm|text)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/gu, (group: string, inside: string, at: number) => {
    const before = source.slice(0, at).replace(/(?:\\,|\\;|\\ |~|\s)+$/u, '');
    const counted = /[\d}]$/u.test(before);
    if (!counted && !inside.includes('/')) return group;
    const said = unitWords(inside, /(?:^|[^\d.])1$/u.test(before));
    return said === null ? group : `\\text{ ${said}}`;
  });
}
