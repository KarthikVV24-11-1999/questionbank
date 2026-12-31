import { ApiProblemError } from '@questionbank/contracts/client';
import { JITTER_MIN, JITTER_SPAN, BUSY_RETRY_DELAYS_MS } from './identity-api.js';

/** A refusal that clears by itself: the server is full just now, or this person has asked too often in the last minute. */
const passes = (error: unknown): boolean => error instanceof ApiProblemError && (error.problem.status === 429 || (error.problem.status === 503 && error.problem.retryable));

/** Asks again once, after a short jittered wait, where the refusal is one that passes. A second refusal is the caller's to show. */
export async function onceMore<T>(run: () => Promise<T>, pause: (ms: number) => Promise<void>, random: () => number): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!passes(error)) throw error;
    await pause((BUSY_RETRY_DELAYS_MS[0] as number) * (JITTER_MIN + JITTER_SPAN * random()));
    return run();
  }
}
