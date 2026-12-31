import type { WriteDraft } from './write-model.js';

/** What a person was writing is kept on this computer under this prefix, and nowhere else, so that signing out can take all of it off. */
export const STORAGE_PREFIX = 'qb-write:';

/**
 * The copy on this computer, with what the account held when the copy last agreed with it. If the account has since moved on (the same question mended from another computer), the copy
 * is older than the account in a way it cannot see, and the page must ask rather than put the older words over the newer.
 */
export interface Remembered {
  readonly draft: WriteDraft;
  /** A fingerprint of the account's version when this copy last matched it; `null` for a question the account has never held. */
  readonly base: string | null;
}

/** The words of a draft and nothing about where it is kept, so that two copies of the same words have the same fingerprint. */
export function copyHash(draft: WriteDraft): string {
  const { itemId: _item, solutionId: _solution, unfinishedId: _unfinished, steps, ...words } = draft;
  // a step's id is made fresh each time a question is opened, so it says nothing of what the step holds
  return JSON.stringify({ ...words, steps: steps.map((step) => step.body) });
}

function keysIn(storage: Pick<Storage, 'key' | 'length'>): string[] {
  const keys: string[] = [];
  for (let at = 0; at < storage.length; at += 1) {
    const key = storage.key(at);
    if (key !== null && key.startsWith(STORAGE_PREFIX)) keys.push(key);
  }
  return keys;
}

/** True when signing out would lose words that the account does not hold. */
export function somethingWouldBeLost(storage: Pick<Storage, 'key' | 'length' | 'getItem'> = window.localStorage): boolean {
  return keysIn(storage).some((key) => {
    try {
      const kept = JSON.parse(storage.getItem(key) ?? 'null') as Remembered | null;
      return kept !== null && kept.draft !== undefined && (kept.draft.stem.trim().length > 0 || kept.draft.options.some((option) => option.body.trim().length > 0) || kept.draft.steps.some((step) => step.body.trim().length > 0));
    } catch {
      return false;
    }
  });
}

/** Signing out takes what was being written off this computer, so that the next person to use it does not find it. */
export function forgetWhatWasWritten(storage: Pick<Storage, 'removeItem' | 'key' | 'length'> = window.localStorage): void {
  for (const key of keysIn(storage)) storage.removeItem(key);
}
