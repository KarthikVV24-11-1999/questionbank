/** What a person was writing is kept on this computer under this prefix, and nowhere else, so that signing out can take all of it off. */
export const STORAGE_PREFIX = 'qb-write:';

/** Signing out takes what was being written off this computer, so that the next person to use it does not find it. */
export function forgetWhatWasWritten(storage: Pick<Storage, 'removeItem' | 'key' | 'length'> = window.localStorage): void {
  const keys: string[] = [];
  for (let at = 0; at < storage.length; at += 1) {
    const key = storage.key(at);
    if (key !== null && key.startsWith(STORAGE_PREFIX)) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
}
