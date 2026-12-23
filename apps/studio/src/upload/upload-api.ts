import type { ApiClient } from '@questionbank/contracts/client';
import { AuthoringImportReportSchema } from '@questionbank/contracts/content-schemas';
import { said } from '../write/write-api.js';
import { DISAGREEMENT, toItemContent, toSolutionContent, type WriteDraft } from '../write/write-model.js';

/**
 * What an upload asks of the server (DEC-M8-47): the existing import, in its new kind of batch. A batch is a header (who it is for, the one statement of rights, a name for the batch)
 * and one record per row, each the same thing Write sends, with the solution beside it. The server judges each row with the constructors Write's save uses, and says what it left out.
 */
export interface Row {
  readonly rowNumber: number;
  readonly draft: WriteDraft;
  /** The author has seen that the bank holds this question already, and wants it added all the same. */
  readonly addAnyway: boolean;
}

export interface Batch {
  readonly batchId: string;
  /** The file's own name, which the batch is known by. */
  readonly source: string;
  readonly subject: string;
  readonly rows: readonly Row[];
}

export interface Verdict {
  /** For a check: the rows that would be kept. For a keep: the rows that were. */
  readonly kept: readonly number[];
  readonly refused: readonly { readonly rowNumber: number; readonly text: string }[];
  readonly alreadyInBank: readonly { readonly rowNumber: number; readonly itemId: string; readonly inThisBatch: boolean }[];
}

export interface UploadApi {
  /** Judges the rows as keeping them would, and keeps nothing. */
  check(batch: Batch): Promise<Verdict>;
  keep(batch: Batch): Promise<Verdict>;
}

const sentenceFor = (code: string, message: string): string => {
  if (code === 'SOLUTION_DISAGREES_WITH_KEY') return DISAGREEMENT;
  if (code === 'RECORD_FIELD_MISSING') return 'Something the question needs is missing from this row.';
  return `The question could not be kept as it is: ${message}.`;
};

export function createUploadApi(client: ApiClient): UploadApi {
  const send = async (batch: Batch, checkOnly: boolean): Promise<Verdict> => {
    const first = batch.rows[0]?.draft;
    const licensing = first === undefined ? { status: 'owned' } : toItemContent(first).licensing;
    const lines = [
      { kind: 'batch_header', origin: 'authored', batchId: batch.batchId, source: batch.source, subject: batch.subject, licensing, ...(checkOnly ? { checkOnly: true } : {}) },
      ...batch.rows.map((row) => {
        const content = toItemContent(row.draft);
        return {
          kind: 'item',
          recordId: String(row.rowNumber),
          itemType: row.draft.kind,
          stem: content.stem,
          responseSpec: content.responseSpec,
          taxonomyTags: content.taxonomyTags,
          difficultyEstimate: content.difficultyEstimate,
          solution: toSolutionContent(row.draft),
          ...(row.addAnyway ? { allowCopy: true } : {}),
        };
      }),
    ];
    const report = await client
      .request({ path: '/v1/authoring/import-batches', method: 'POST', body: { contents: lines.map((line) => JSON.stringify(line)).join('\n') }, responseSchema: AuthoringImportReportSchema })
      .then((found) => found, (error: unknown) => Promise.reject(said(error)));
    return {
      kept: (checkOnly ? report.valid : report.imported.map((one) => one.recordId)).map(Number),
      refused: report.rejected.map((one) => ({ rowNumber: Number(one.recordId), text: sentenceFor(one.code, one.message) })),
      alreadyInBank: report.alreadyInBank.map((one) => ({ rowNumber: Number(one.recordId), itemId: one.itemId, inThisBatch: one.inThisBatch })),
    };
  };
  return { check: (batch) => send(batch, true), keep: (batch) => send(batch, false) };
}

/** A name for the batch that is the same for the same file, the same teacher and the same subject, and so tells a second upload of one file from a first. */
export async function batchIdOf(userId: string, subject: string, bytes: ArrayBuffer): Promise<string> {
  const head = new TextEncoder().encode(`${userId}|${subject}|`);
  const whole = new Uint8Array(head.length + bytes.byteLength);
  whole.set(head, 0);
  whole.set(new Uint8Array(bytes), head.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', whole)).subarray(0, 16);
  // shaped as a version-4 identifier, which is what the server stores a batch under
  digest[6] = ((digest[6] as number) & 0x0f) | 0x40;
  digest[8] = ((digest[8] as number) & 0x3f) | 0x80;
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const CHUNK = 20;

export interface KeepProgress {
  readonly done: number;
  readonly total: number;
}

/**
 * Keeps the rows a chunk at a time, saying how far it has got. If the connection is lost, what had been kept stays kept; it throws with what was done so far, and calling it again with
 * the same rows keeps only the rest: the server says of each row already held from this very batch that it is, and that counts as kept.
 */
export async function keepInChunks(api: UploadApi, batch: Batch, progress: (progress: KeepProgress) => void, size = CHUNK): Promise<Verdict> {
  const kept: number[] = [];
  const refused: Verdict['refused'][number][] = [];
  const left: Verdict['alreadyInBank'][number][] = [];
  progress({ done: 0, total: batch.rows.length });
  for (let at = 0; at < batch.rows.length; at += size) {
    const chunk = batch.rows.slice(at, at + size);
    let verdict: Verdict;
    try {
      verdict = await api.keep({ ...batch, rows: chunk });
    } catch (error) {
      throw new InterruptedUpload(error instanceof Error ? error.message : 'The connection was lost.', { kept, refused, alreadyInBank: left });
    }
    kept.push(...verdict.kept);
    refused.push(...verdict.refused);
    for (const one of verdict.alreadyInBank) {
      // already held from this very batch: an earlier attempt kept it, so it counts as kept
      if (one.inThisBatch) kept.push(one.rowNumber);
      else left.push(one);
    }
    progress({ done: Math.min(at + size, batch.rows.length), total: batch.rows.length });
  }
  return { kept, refused, alreadyInBank: left };
}

export class InterruptedUpload extends Error {
  constructor(message: string, readonly sofar: Verdict) {
    super(message);
    this.name = 'InterruptedUpload';
  }
}
