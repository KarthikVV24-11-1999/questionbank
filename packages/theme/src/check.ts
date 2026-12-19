/**
 * Whether every `--qb-` custom property the app uses has a value in the theme, in light and in dark (Track Q). An undefined property is not an error in a browser: the declaration that names it is
 * dropped, and what shows is the browser's default. That is how the app stayed unstyled for as long as it did, so it is a check of its own.
 *
 * The theme is the block of the shared `theme.css` between its two markers. A property is defined in light where the block declares it outside the dark `@media` query, and in dark where the query declares it, or where
 * light declares it as another property (`--qb-color-feedback-warning` is `--qb-color-wrong`, which has both). A property that is not a colour needs no dark value: a size is the same in the dark.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const THEME_BEGIN = 'THEME BEGIN';
export const THEME_END = 'THEME END';

const USE = /var\(\s*(--qb-[a-z0-9-]+)|['"`](--qb-[a-z0-9-]+)['"`]/gu;
const DECLARATION = /(--qb-[a-z0-9-]+)\s*:\s*([^;]+);/gu;

/** The custom properties a piece of source uses (`var(--qb-x)`, or the name in quotes), by name. */
export function propertiesUsed(source: string): Set<string> {
  const found = new Set<string>();
  for (const match of source.matchAll(USE)) found.add((match[1] ?? match[2]) as string);
  return found;
}

function declarations(block: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of block.matchAll(DECLARATION)) found.set(match[1] as string, (match[2] as string).trim());
  return found;
}

export interface ThemeReport {
  /** Used, and given no value at all. */
  readonly missingInLight: readonly string[];
  /** Colours that are used and have no value in dark: a literal that dark does not repeat, so that dark would keep the light colour on a dark surface. */
  readonly missingInDark: readonly string[];
  readonly light: ReadonlyMap<string, string>;
  readonly dark: ReadonlyMap<string, string>;
}

export function checkTheme(stylesheet: string, used: ReadonlySet<string>): ThemeReport {
  const begin = stylesheet.indexOf(THEME_BEGIN);
  const end = stylesheet.indexOf(THEME_END);
  const theme = begin === -1 || end <= begin ? '' : stylesheet.slice(begin, end);
  // the dark block is the one `@media (prefers-color-scheme: dark)` query, closed by its matching brace
  const query = /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{/u.exec(theme);
  let darkText = '';
  let lightText = theme;
  if (query !== null) {
    let depth = 1;
    let index = query.index + query[0].length;
    while (index < theme.length && depth > 0) {
      depth += theme[index] === '{' ? 1 : theme[index] === '}' ? -1 : 0;
      index += 1;
    }
    darkText = theme.slice(query.index, index);
    lightText = theme.slice(0, query.index) + theme.slice(index);
  }
  const light = declarations(lightText);
  const dark = declarations(darkText);
  const resolvesInDark = (name: string, seen: ReadonlySet<string> = new Set()): boolean => {
    if (dark.has(name)) return true;
    const value = light.get(name);
    const alias = value === undefined ? null : /^var\(\s*(--qb-[a-z0-9-]+)\s*\)$/u.exec(value);
    return alias !== null && !seen.has(name) && resolvesInDark(alias[1] as string, new Set([...seen, name]));
  };
  const sorted = [...used].sort();
  return {
    missingInLight: sorted.filter((name) => !light.has(name)),
    missingInDark: sorted.filter((name) => name.startsWith('--qb-color-') && light.has(name) && !resolvesInDark(name)),
    light,
    dark,
  };
}

/** The stylesheets and sources under a directory that can name a custom property: not their specs, and not the test support. */
export function sourcesUnder(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (entry === 'node_modules' || entry === 'testing') return [];
    if (statSync(path).isDirectory()) return sourcesUnder(path);
    return /\.(?:tsx?|css)$/u.test(entry) && !/\.spec\.tsx?$/u.test(entry) ? [path] : [];
  });
}

/** Every custom property that the given directories and pages use. */
export function propertiesUsedBy(directories: readonly string[], pages: readonly string[]): Set<string> {
  const used = new Set<string>();
  for (const file of [...directories.flatMap(sourcesUnder), ...pages]) for (const name of propertiesUsed(readFileSync(file, 'utf8'))) used.add(name);
  return used;
}
