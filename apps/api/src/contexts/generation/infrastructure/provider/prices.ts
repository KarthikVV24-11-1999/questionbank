import { CLASSIFIER_MODEL, WRITER_MODEL } from './catalogue.js';

/**
 * What the provider charges, in US dollars per million tokens. Taken from its published price list on the date below; a change of price is a change to this
 * file and nowhere else.
 */
export const PRICES_TAKEN_ON = '2026-12-10';

export interface ModelPrice {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

/** The last is not asked for: it is what a refused request may be passed to, and so what may be billed. */
export const PRICES: Readonly<Record<string, ModelPrice>> = Object.freeze({
  [WRITER_MODEL]: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  [CLASSIFIER_MODEL]: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
});

/** The most any one token can cost. A limit in dollars is held as tokens at this rate, so that what is really spent can never pass it. */
export const DEAREST_PER_MILLION = Math.max(...Object.values(PRICES).flatMap((price) => [price.input, price.output, price.cacheRead, price.cacheWrite]));

export const tokensFor = (dollars: number): number => Math.floor((dollars * 1_000_000) / DEAREST_PER_MILLION);

export const dearestDollars = (tokens: number): number => (tokens * DEAREST_PER_MILLION) / 1_000_000;

/** What one question, written and checked, is expected to use, and what a run holds beyond that so its last call is not refused for want of room. */
export const TOKENS_PER_QUESTION = 40_000;
export const TOKENS_HEADROOM = 60_000;
