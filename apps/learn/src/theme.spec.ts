// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkTheme, propertiesUsed } from './testing/theme-check.js';

/**
 * The theme defines every value the app and the content renderer name (Track Q). The two sets are compared as the files say them, so a property added to a component and not to `theme.css` fails here and
 * not in a reader's browser, where it would be a declaration quietly dropped.
 */
const SRC = import.meta.dirname;
const APP = resolve(SRC, '..');
const RENDERER = resolve(APP, '../../packages/content-renderer/src');
const THEME = readFileSync(join(SRC, 'theme.css'), 'utf8');

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (entry === 'node_modules' || entry === 'testing') return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(?:tsx?|css)$/u.test(entry) && !/\.spec\.tsx?$/u.test(entry) ? [path] : [];
  });
}

const used = new Set<string>();
for (const file of [...sources(SRC), ...sources(RENDERER), join(APP, 'index.html')]) for (const name of propertiesUsed(readFileSync(file, 'utf8'))) used.add(name);

describe('the theme defines every custom property that is used (Track Q)', () => {
  it('reads the app, its page and the content renderer, and finds the properties they use', () => {
    // non-vacuous: the names the components have always used, and the ones the stylesheet uses of its own
    for (const name of ['--qb-color-text-primary', '--qb-color-surface-raised', '--qb-space-200', '--qb-color-accent', '--qb-color-right', '--qb-target']) expect(used.has(name), name).toBe(true);
    expect(used.size).toBeGreaterThan(20);
  });

  it('has a value for each of them in light, and a value for each colour of them in dark', () => {
    const report = checkTheme(THEME, used);
    expect(report.missingInLight).toEqual([]);
    expect(report.missingInDark).toEqual([]);
  });

  it('holds the colours it was asked to hold, light and dark', () => {
    const { light, dark } = checkTheme(THEME, used);
    const roles: ReadonlyArray<readonly [string, string, string]> = [
      ['--qb-color-surface', '#F7F8FA', '#12161C'],
      ['--qb-color-surface-raised', '#FFFFFF', '#1B212A'],
      ['--qb-color-text-primary', '#1B2430', '#E8ECF1'],
      ['--qb-color-text-muted', '#55606E', '#A5AFBC'],
      ['--qb-color-border-subtle', '#D5DAE1', '#333C48'],
      ['--qb-color-control-border', '#7A8594', '#7D8897'],
      ['--qb-color-accent', '#1F5FBF', '#8AB4F8'],
      ['--qb-color-on-accent', '#FFFFFF', '#12161C'],
      ['--qb-color-right', '#1E7A4C', '#6FCF9A'],
      ['--qb-color-wrong', '#B3402A', '#F09A86'],
    ];
    for (const [name, inLight, inDark] of roles) {
      expect(light.get(name)?.toUpperCase(), `${name} in light`).toBe(inLight);
      expect(dark.get(name)?.toUpperCase(), `${name} in dark`).toBe(inDark);
    }
  });

  it('uses a system font stack and no web font, icon font or import', () => {
    expect(THEME).not.toMatch(/@font-face|@import|url\(/u);
    expect(checkTheme(THEME, used).light.get('--qb-font-family')).toMatch(/system-ui/u);
  });

  it('follows the device in dark, with no switch of its own', () => {
    expect(THEME).toContain('prefers-color-scheme: dark');
    expect(readFileSync(join(APP, 'index.html'), 'utf8')).toContain('name="color-scheme" content="light dark"');
  });

  describe('is red on a gap, planted', () => {
    const sheet = (light: string, dark: string) => `/* THEME BEGIN */\n:root { ${light} }\n@media (prefers-color-scheme: dark) { :root { ${dark} } }\n/* THEME END */`;

    it('a property used and not defined at all', () => {
      const report = checkTheme(sheet('--qb-color-surface: #fff;', '--qb-color-surface: #000;'), new Set(['--qb-color-surface', '--qb-color-nowhere']));
      expect(report.missingInLight).toEqual(['--qb-color-nowhere']);
      expect(report.missingInDark).toEqual([]);
    });

    it('a colour defined in light and not repeated in dark', () => {
      const report = checkTheme(sheet('--qb-color-surface: #fff; --qb-color-accent: #00f;', '--qb-color-surface: #000;'), new Set(['--qb-color-surface', '--qb-color-accent']));
      expect(report.missingInLight).toEqual([]);
      expect(report.missingInDark).toEqual(['--qb-color-accent']);
    });

    it('an alias takes dark from what it names, and fails where that has none', () => {
      const ok = checkTheme(sheet('--qb-color-wrong: #f00; --qb-color-warning: var(--qb-color-wrong);', '--qb-color-wrong: #f99;'), new Set(['--qb-color-warning']));
      expect(ok.missingInDark).toEqual([]);
      const bad = checkTheme(sheet('--qb-color-wrong: #f00; --qb-color-warning: var(--qb-color-wrong);', ''), new Set(['--qb-color-warning']));
      expect(bad.missingInDark).toEqual(['--qb-color-warning']);
    });

    it('a size needs no dark value, and a value outside the theme block is no value', () => {
      expect(checkTheme(sheet('--qb-space-200: 1rem;', ''), new Set(['--qb-space-200'])).missingInDark).toEqual([]);
      const outside = `/* THEME BEGIN */\n:root { --qb-space-100: 1rem; }\n/* THEME END */\n.x { --qb-space-200: 2rem; }`;
      expect(checkTheme(outside, new Set(['--qb-space-200'])).missingInLight).toEqual(['--qb-space-200']);
    });

    it('a property found in source, whether named in a var() or in quotes', () => {
      expect([...propertiesUsed("color: var(--qb-color-accent); const x = 'var(--qb-space-100)'; const y = \"--qb-radius-100\";")].sort()).toEqual(['--qb-color-accent', '--qb-radius-100', '--qb-space-100']);
    });
  });
});
