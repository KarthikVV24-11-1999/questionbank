// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkTheme, propertiesUsedBy } from '@questionbank/theme/check';

/**
 * The shared theme defines every value the Studio and the content renderer name. The two sets are compared as the files say them, so a property added to a component and not to the theme fails
 * here and not in a reader's browser, where it would be a declaration quietly dropped.
 */
const SRC = import.meta.dirname;
const APP = resolve(SRC, '..');
const THEME = readFileSync(resolve(APP, '../../packages/theme/theme.css'), 'utf8');
const used = propertiesUsedBy([SRC, resolve(APP, '../../packages/content-renderer/src')], [join(APP, 'index.html')]);

describe('the theme defines every custom property that the Studio uses', () => {
  it('reads Studio, its page and the content renderer, and finds the properties they use', () => {
    // non-vacuous: names Studio's own components and stylesheet use
    for (const name of ['--qb-color-text-primary', '--qb-color-feedback-error', '--qb-space-200', '--qb-color-accent']) expect(used.has(name), name).toBe(true);
    expect(used.size).toBeGreaterThan(15);
  });

  it('has a value for each of them in light, and a value for each colour of them in dark', () => {
    const report = checkTheme(THEME, used);
    expect(report.missingInLight).toEqual([]);
    expect(report.missingInDark).toEqual([]);
  });

  it('follows the device in dark, with no switch of its own', () => {
    expect(readFileSync(join(APP, 'index.html'), 'utf8')).toContain('name="color-scheme" content="light dark"');
  });
});
