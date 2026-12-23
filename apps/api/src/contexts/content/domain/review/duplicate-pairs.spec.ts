import { describe, expect, it } from 'vitest';
import { normalize } from './fingerprint.js';
import { LIKELY_COPY_CUTOFF, likelyCopyScore } from './trigram.js';
import { COPIES, NOT_COPIES } from './duplicate-pairs.js';

const score = (pair: readonly [string, string]): number => likelyCopyScore(pair[0].split('\n').map(normalize).join('\n'), pair[1].split('\n').map(normalize).join('\n'));

describe('the cut-off for a likely copy, chosen from pairs written down', () => {
  it.each(COPIES)('offers %s', (_name, pair) => expect(score(pair)).toBeGreaterThanOrEqual(LIKELY_COPY_CUTOFF));
  it.each(NOT_COPIES)('does not offer %s', (_name, pair) => expect(score(pair)).toBeLessThan(LIKELY_COPY_CUTOFF));
  it('leaves room on both sides of the cut-off', () => {
    expect(Math.min(...COPIES.map(([, pair]) => score(pair)))).toBeGreaterThan(LIKELY_COPY_CUTOFF + 0.03);
    expect(Math.max(...NOT_COPIES.map(([, pair]) => score(pair)))).toBeLessThan(LIKELY_COPY_CUTOFF - 0.05);
  });
});
