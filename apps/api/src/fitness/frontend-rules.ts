import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { stripComments } from './source-scan.js';

/**
 * Fitness functions over the frontend workspaces (`apps/studio`,
 * `packages/*`), run from `apps/api`'s own fitness suite the way every other
 * F-numbered gate in this repository is — one implementation, run in CI
 * (DEC-M0-3). `root` here is the **repository root**, not the API project
 * root, since these rules reach outside `apps/api` on purpose.
 *
 *   F15 — no hand-written API call; everything through the generated client (M0-17)
 *   F24 — no colour literal outside the token layer (§9 rule 16, M0-18)
 *   F26 — the attempt engine imports no framework and reads no ambient clock, randomness or I/O
 *         (M0-25; subject `packages/attempt-engine` since M6-01)
 */
export interface HandwrittenFetchViolation {
  readonly rule: 'F15_HANDWRITTEN_FETCH';
  readonly file: string;
}

const FETCH_PATTERN = /\bfetch\s*\(|\bXMLHttpRequest\b/u;

/**
 * The one file allowed to call `fetch` — everything else reaches the network
 * through the client it builds. Paths are relative to the repository root.
 */
export const HANDWRITTEN_FETCH_ALLOWLIST = ['packages/contracts/src/client.ts'] as const;

const DEFAULT_INCLUDES = ['apps/studio/src', 'apps/learn/src', 'packages/contracts/src', 'packages/content-renderer/src'];
const DEFAULT_EXCLUDES = [/\.spec\.tsx?$/u, /^apps\/(?:studio|learn)\/src\/testing\//u];

function walk(directory: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(directory);
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    // A package's own dependencies are not its source, and are symlinks into
    // the store, so walking them scans other people's code.
    if (entry === 'node_modules') return [];
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return walk(path);
    return path.endsWith('.ts') || path.endsWith('.tsx') ? [path] : [];
  });
}

/**
 * `root` is the repository root (absolute). Overridable `include` is what
 * lets a planted-fixture spec point this at a fixture tree instead of the
 * real frontend source, and is also what proves the scan itself is not
 * vacuous — a non-empty file count is asserted by the caller, not by this
 * function's return value alone.
 */
export function checkNoHandwrittenFetch(
  root: string,
  options: {
    readonly include?: readonly string[];
    readonly allowlist?: readonly string[];
    readonly excludePatterns?: readonly RegExp[];
  } = {},
): { readonly violations: readonly HandwrittenFetchViolation[]; readonly scannedFiles: number } {
  const includes = options.include ?? DEFAULT_INCLUDES;
  const allowlist = options.allowlist ?? HANDWRITTEN_FETCH_ALLOWLIST;
  const excludes = options.excludePatterns ?? DEFAULT_EXCLUDES;

  const files = includes
    .flatMap((directory) => walk(join(root, directory)))
    .map((file) => relative(root, file).replaceAll('\\', '/'))
    .filter((file) => !excludes.some((pattern) => pattern.test(file)))
    .filter((file) => !allowlist.includes(file));

  const violations: HandwrittenFetchViolation[] = [];
  for (const file of files) {
    const code = stripComments(readFileSync(join(root, file), 'utf8'));
    if (FETCH_PATTERN.test(code)) {
      violations.push({ rule: 'F15_HANDWRITTEN_FETCH', file });
    }
  }
  return { violations, scannedFiles: files.length };
}

export interface ColorLiteralViolation {
  readonly rule: 'F24_COLOR_LITERAL';
  readonly file: string;
}

/**
 * The closed set of modules permitted to name a colour value — the token
 * layer itself. Paths are relative to the repository root. A module added to
 * this list is a reviewed diff; a new token file that skips this list still
 * fails the check.
 */
export const COLOR_TOKEN_MODULES = [
  'apps/studio/src/tokens.ts',
  'apps/learn/src/tokens.ts',
  'packages/content-renderer/src/tokens.ts',
] as const;

const HEX_OR_FUNCTIONAL_COLOR_PATTERN = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/u;

/**
 * CSS Level 3's named colours (the full keyword list minus `transparent` and
 * `currentColor`, which are not a *colour choice* the way `crimson` is).
 * Matched only when quoted immediately after a colour-shaped CSS property
 * key — `color: 'crimson'`, never a bare word — so a stimulus about gold
 * foil or a silver nitrate precipitate never trips this scan. That scoping
 * is deliberate: a blanket word match over source that authors exam content
 * in the sciences would be a false positive machine, not a gate.
 */
const CSS_NAMED_COLORS = [
  'aliceblue','antiquewhite','aqua','aquamarine','azure','beige','bisque','black','blanchedalmond','blue','blueviolet','brown','burlywood','cadetblue','chartreuse','chocolate','coral','cornflowerblue','cornsilk','crimson','cyan','darkblue','darkcyan','darkgoldenrod','darkgray','darkgreen','darkgrey','darkkhaki','darkmagenta','darkolivegreen','darkorange','darkorchid','darkred','darksalmon','darkseagreen','darkslateblue','darkslategray','darkslategrey','darkturquoise','darkviolet','deeppink','deepskyblue','dimgray','dimgrey','dodgerblue','firebrick','floralwhite','forestgreen','fuchsia','gainsboro','ghostwhite','gold','goldenrod','gray','green','greenyellow','grey','honeydew','hotpink','indianred','indigo','ivory','khaki','lavender','lavenderblush','lawngreen','lemonchiffon','lightblue','lightcoral','lightcyan','lightgoldenrodyellow','lightgray','lightgreen','lightgrey','lightpink','lightsalmon','lightseagreen','lightskyblue','lightslategray','lightslategrey','lightsteelblue','lightyellow','lime','limegreen','linen','magenta','maroon','mediumaquamarine','mediumblue','mediumorchid','mediumpurple','mediumseagreen','mediumslateblue','mediumspringgreen','mediumturquoise','mediumvioletred','midnightblue','mintcream','mistyrose','moccasin','navajowhite','navy','oldlace','olive','olivedrab','orange','orangered','orchid','palegoldenrod','palegreen','paleturquoise','palevioletred','papayawhip','peachpuff','peru','pink','plum','powderblue','purple','rebeccapurple','red','rosybrown','royalblue','saddlebrown','salmon','sandybrown','seagreen','seashell','sienna','silver','skyblue','slateblue','slategray','slategrey','snow','springgreen','steelblue','tan','teal','thistle','tomato','turquoise','violet','wheat','white','whitesmoke','yellow','yellowgreen',
] as const;

const NAMED_COLOR_ALTERNATION = CSS_NAMED_COLORS.join('|');
const NAMED_COLOR_IN_STYLE_CONTEXT_PATTERN = new RegExp(
  `\\b(?:color|background|background-color|border-color|fill|stroke|outline-color)\\s*:\\s*['"\`](?:${NAMED_COLOR_ALTERNATION})\\b`,
  'iu',
);

const COLOR_DEFAULT_EXCLUDES = [/\.spec\.tsx?$/u, /^apps\/(?:studio|learn)\/src\/testing\//u];

/**
 * `root` is the repository root (absolute). See `checkNoHandwrittenFetch` for
 * why `include`/`allowlist` are overridable, and why the scanned-file count
 * is returned rather than only the violation list.
 */
export function checkNoColorLiterals(
  root: string,
  options: {
    readonly include?: readonly string[];
    readonly tokenModules?: readonly string[];
    readonly excludePatterns?: readonly RegExp[];
    /** The stylesheets and pages read for the same rule; overridable for the same reason `include` is. */
    readonly styleInclude?: readonly string[];
  } = {},
): { readonly violations: readonly ColorLiteralViolation[]; readonly scannedFiles: number } {
  const includes = options.include ?? DEFAULT_INCLUDES;
  const tokenModules = options.tokenModules ?? COLOR_TOKEN_MODULES;
  const excludes = options.excludePatterns ?? COLOR_DEFAULT_EXCLUDES;

  const files = includes
    .flatMap((directory) => walk(join(root, directory)))
    .map((file) => relative(root, file).replaceAll('\\', '/'))
    .filter((file) => !excludes.some((pattern) => pattern.test(file)))
    .filter((file) => !tokenModules.includes(file));

  const violations: ColorLiteralViolation[] = [];
  for (const file of files) {
    const code = stripComments(readFileSync(join(root, file), 'utf8'));
    if (HEX_OR_FUNCTIONAL_COLOR_PATTERN.test(code) || NAMED_COLOR_IN_STYLE_CONTEXT_PATTERN.test(code)) {
      violations.push({ rule: 'F24_COLOR_LITERAL', file });
    }
  }

  // The stylesheets, and the page's own <style>: the same rule, with one place a colour may be named, the theme block (Track Q).
  const styled = (options.styleInclude ?? STYLE_INCLUDES)
    .flatMap((entry) => walkStyles(join(root, entry)))
    .map((file) => relative(root, file).replaceAll('\\', '/'))
    .filter((file) => !excludes.some((pattern) => pattern.test(file)))
    .filter((file) => !tokenModules.includes(file));
  for (const file of styled) {
    const text = readFileSync(join(root, file), 'utf8');
    const sheets = file.endsWith('.css') ? [text] : [...text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/giu)].map((match) => match[1] ?? '');
    if (sheets.some((sheet) => colourOutsideTheme(sheet))) violations.push({ rule: 'F24_COLOR_LITERAL', file });
  }
  return { violations, scannedFiles: files.length + styled.length };
}

/** The stylesheets and pages the colour rule reads, beyond the sources: a directory is walked for `.css`, and an `index.html` is read for its `<style>`. */
export const STYLE_INCLUDES = ['apps/learn/src', 'apps/learn/index.html', 'apps/studio/src', 'apps/studio/index.html', 'packages/theme', 'packages/content-renderer/src'] as const;

/** The one place a stylesheet may name a colour: between these two comments, which is where the theme's values are (`packages/theme/theme.css`). */
export const THEME_BEGIN = 'THEME BEGIN';
export const THEME_END = 'THEME END';

const CSS_HEX_PATTERN = /[: \t,(]#[0-9a-fA-F]{3,8}\b(?![\w-])/u;
const CSS_NAMED_PATTERN = new RegExp(`\\b(?:color|background(?:-color)?|border(?:-[a-z]+)*|outline(?:-color)?|fill|stroke|box-shadow|text-shadow)\\s*:[^;{}]*\\b(?:${NAMED_COLOR_ALTERNATION})\\b`, 'iu');

/** Whether a stylesheet names a colour anywhere but the theme block. A block that is opened and not closed, or opened twice, is not a theme block, so it excuses nothing after it. */
export function colourOutsideTheme(sheet: string): boolean {
  let rest = sheet;
  const begin = sheet.indexOf(THEME_BEGIN);
  const end = sheet.indexOf(THEME_END);
  if (begin !== -1 && end > begin && sheet.indexOf(THEME_BEGIN, begin + 1) === -1) {
    const from = sheet.lastIndexOf('/*', begin);
    const to = sheet.indexOf('*/', end);
    rest = sheet.slice(0, from === -1 ? begin : from) + sheet.slice(to === -1 ? end : to + 2);
  }
  const code = rest.replace(/\/\*[\s\S]*?\*\//gu, '');
  return CSS_HEX_PATTERN.test(code) || /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/iu.test(code) || CSS_NAMED_PATTERN.test(code);
}

function walkStyles(path: string): string[] {
  let status;
  try {
    status = statSync(path);
  } catch {
    return [];
  }
  if (status.isFile()) return path.endsWith('.css') || path.endsWith('.html') ? [path] : [];
  return readdirSync(path).flatMap((entry) => (entry === 'node_modules' ? [] : walkStyles(join(path, entry))));
}

export interface FrameworkImportViolation {
  readonly rule: 'F26_FRAMEWORK_IMPORT_IN_ATTEMPT_ENGINE';
  readonly file: string;
  readonly detail: string;
}

/**
 * ROADMAP M0 lists F26 — the offline attempt engine (`packages/attempt-engine`)
 * imports no framework. The gate ran with nothing to gate from M0 until the
 * package was created in M6-01; it now scans a real package, and the planted
 * violations in `fitness-fixtures/` are what prove it can still go red.
 */
export const ATTEMPT_ENGINE_PACKAGES = ['packages/attempt-engine'] as const;

export const FRAMEWORK_IMPORT_PATTERN = /from\s+['"](react|react-dom|@nestjs\/[^'"]*)['"]|\bdocument\s*\.|(?<![.\w])window\s*\./u;

function packagesMatchingAttemptEngine(root: string, packagesDir: string): readonly string[] {
  let entries: string[];
  try {
    entries = readdirSync(join(root, packagesDir));
  } catch {
    return [];
  }
  return entries.filter((name) => /attempt.?engine/iu.test(name)).map((name) => `${packagesDir}/${name}`);
}

/**
 * Two things, not one: every named package's own files (if it exists) are
 * scanned for a framework import, **and** `packages/` itself is scanned for
 * anything matching the package's own name that is not on the named list —
 * a directory appearing without the list being updated is exactly the
 * silent-widening this check exists to catch, the same shape of guard
 * `HANDWRITTEN_FETCH_ALLOWLIST` and `COLOR_TOKEN_MODULES` are.
 */
export function checkAttemptEngineFrameworkFree(
  root: string,
  options: { readonly packages?: readonly string[]; readonly packagesDir?: string } = {},
): {
  readonly violations: readonly FrameworkImportViolation[];
  readonly presentPackages: readonly string[];
  readonly unconfirmedPackages: readonly string[];
} {
  const named = options.packages ?? ATTEMPT_ENGINE_PACKAGES;
  const violations: FrameworkImportViolation[] = [];
  const presentPackages: string[] = [];

  for (const pkg of named) {
    const files = walk(join(root, pkg))
      .map((file) => relative(root, file).replaceAll('\\', '/'))
      .filter((file) => file.endsWith('.ts') || file.endsWith('.tsx'));
    if (files.length === 0) continue;
    presentPackages.push(pkg);
    for (const file of files) {
      const code = stripComments(readFileSync(join(root, file), 'utf8'));
      const match = FRAMEWORK_IMPORT_PATTERN.exec(code);
      if (match !== null) {
        violations.push({ rule: 'F26_FRAMEWORK_IMPORT_IN_ATTEMPT_ENGINE', file, detail: match[0] });
      }
    }
  }

  const matchingReal = packagesMatchingAttemptEngine(root, options.packagesDir ?? 'packages');
  const unconfirmedPackages = matchingReal.filter((pkg) => !named.includes(pkg));

  return { violations, presentPackages, unconfirmedPackages };
}

export interface AmbientEffectViolation {
  readonly rule: 'F26_AMBIENT_EFFECT_IN_ATTEMPT_ENGINE';
  readonly file: string;
  readonly detail: string;
}

/**
 * The engine is pure: time, randomness and I/O all enter as parameters.
 * Anything below in non-test source is that rule broken — a wall-clock read
 * (the clock is user-settable, so the engine enforces against monotonic
 * readings it is handed), a timer the engine would own, randomness, the
 * network, storage, or the host process.
 */
export const AMBIENT_EFFECT_PATTERN =
  /\bDate\b|\bperformance\s*\.|\bsetTimeout\b|\bsetInterval\b|\bsetImmediate\b|\brequestAnimationFrame\b|\bMath\s*\.\s*random\b|\bcrypto\s*\.|\bfetch\s*\(|\bXMLHttpRequest\b|\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|from\s+['"]node:|\bprocess\s*\.|\bglobalThis\b/u;

/**
 * Scans each named package's non-test source. Spec files are exempt on
 * purpose: a test stubs the clock to prove the engine ignores it, and that
 * is the one place a clock may be named.
 */
export function checkAttemptEnginePure(
  root: string,
  options: { readonly packages?: readonly string[] } = {},
): { readonly violations: readonly AmbientEffectViolation[]; readonly scannedFiles: number } {
  const violations: AmbientEffectViolation[] = [];
  let scannedFiles = 0;
  for (const pkg of options.packages ?? ATTEMPT_ENGINE_PACKAGES) {
    const files = walk(join(root, pkg))
      .map((file) => relative(root, file).replaceAll('\\', '/'))
      .filter((file) => !/\.spec\.tsx?$/u.test(file));
    for (const file of files) {
      scannedFiles += 1;
      const match = AMBIENT_EFFECT_PATTERN.exec(stripComments(readFileSync(join(root, file), 'utf8')));
      if (match !== null) {
        violations.push({ rule: 'F26_AMBIENT_EFFECT_IN_ATTEMPT_ENGINE', file, detail: match[0] });
      }
    }
  }
  return { violations, scannedFiles };
}
