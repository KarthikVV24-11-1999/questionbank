import type { Batch, UploadApi, Verdict } from '../upload/upload-api.js';
import { sameQuestionKey } from '../upload/check.js';

/**
 * An `UploadApi` that behaves as the server does for the three things the page depends on: a check keeps nothing, a keep keeps each row once and says of one it already holds that it does,
 * and a row it is told to refuse is refused with a sentence. `lose` makes the connection fail on the nth call to keep.
 */
export function memoryUpload(options: { refuse?: Readonly<Record<number, string>>; loseOnKeep?: number; holds?: readonly number[] } = {}) {
  const kept = new Map<string, { rowNumber: number; batchId: string }>();
  const calls: string[] = [];
  let keeps = 0;
  const judge = (batch: Batch, keep: boolean): Verdict => {
    const verdict: { kept: number[]; refused: { rowNumber: number; text: string }[]; alreadyInBank: { rowNumber: number; itemId: string; inThisBatch: boolean }[] } = { kept: [], refused: [], alreadyInBank: [] };
    for (const row of batch.rows) {
      const refused = options.refuse?.[row.rowNumber];
      if (refused !== undefined) {
        verdict.refused.push({ rowNumber: row.rowNumber, text: refused });
        continue;
      }
      const key = sameQuestionKey(row.draft);
      const held = kept.get(key);
      if (!row.addAnyway && (held !== undefined || options.holds?.includes(row.rowNumber) === true)) {
        verdict.alreadyInBank.push({ rowNumber: row.rowNumber, itemId: `item-${row.rowNumber}`, inThisBatch: held?.batchId === batch.batchId });
        continue;
      }
      verdict.kept.push(row.rowNumber);
      if (keep) kept.set(row.addAnyway ? `${key}#${row.rowNumber}` : key, { rowNumber: row.rowNumber, batchId: batch.batchId });
    }
    return verdict;
  };
  const api: UploadApi = {
    check: async (batch) => (calls.push(`check ${batch.rows.length}`), judge(batch, false)),
    keep: async (batch) => {
      keeps += 1;
      if (options.loseOnKeep === keeps) {
        calls.push('keep lost');
        throw new Error('The Studio could not reach the service. Check your connection; what you wrote is kept on this computer.');
      }
      calls.push(`keep ${batch.rows.length}`);
      return judge(batch, true);
    },
  };
  return { api, calls, kept };
}
