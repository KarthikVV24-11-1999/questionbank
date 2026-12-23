import { describe, expect, it } from 'vitest';
import { clientAnswering } from '../testing/staff-fakes.js';
import { memoryUpload } from '../testing/upload-fakes.js';
import { blankDraft } from '../write/write-model.js';
import { batchIdOf, createUploadApi, InterruptedUpload, keepInChunks, type Batch } from './upload-api.js';

const draft = (stem: string) => ({
  ...blankDraft('physics'),
  topicId: 'c-kin',
  taxonomyVersionId: 'tv-1',
  stem,
  options: ['a', 'b', 'c', 'd'].map((optionId) => ({ optionId, body: `o${optionId} ${stem}`, misconception: '' })),
  correctOptionId: 'b',
  steps: [{ stepId: 's1', body: 'Because.' }],
  source: 'own' as const,
});
const batchOf = (count: number): Batch => ({ batchId: 'b-1', source: 'file.xlsx', subject: 'physics', rows: Array.from({ length: count }, (_, at) => ({ rowNumber: at + 2, draft: draft(`question number ${at}`), addAnyway: false })) });

describe('what is sent for a batch', () => {
  it('is a header saying whose they are and what to do, then each row as Write sends it with its solution beside it', async () => {
    const { client, asked } = clientAnswering(() => ({ batchId: 'b-1', source: 'file.xlsx', totalRecords: 1, imported: [{ lineNumber: 2, recordId: '2', itemId: '00000000-0000-4000-8000-000000000001' }], rejected: [], alreadyInBank: [], valid: [], duplicateCheckState: 'checked' }));
    const api = createUploadApi(client);
    const verdict = await api.keep({ ...batchOf(1), rows: [{ rowNumber: 2, draft: draft('one'), addAnyway: true }] });
    expect(verdict.kept).toEqual([2]);
    const lines = (asked[0]!.body as { contents: string }).contents.split('\n').map((line) => JSON.parse(line));
    expect(asked[0]).toMatchObject({ method: 'POST', path: '/v1/authoring/import-batches' });
    expect(lines[0]).toMatchObject({ kind: 'batch_header', origin: 'authored', batchId: 'b-1', source: 'file.xlsx', subject: 'physics', licensing: { status: 'owned' } });
    expect(lines[0]).not.toHaveProperty('checkOnly');
    expect(lines[1]).toMatchObject({ kind: 'item', recordId: '2', itemType: 'SINGLE_CORRECT_MCQ', allowCopy: true, solution: { finalAnswerAssertion: { kind: 'OPTION', optionId: 'b' } } });
  });

  it('asks only to check, and reads what would be kept, what is refused in a sentence, and what is held already', async () => {
    const { client, asked } = clientAnswering(() => ({ batchId: 'b-1', source: 'f', totalRecords: 3, imported: [], rejected: [{ lineNumber: 3, recordId: '3', code: 'SOLUTION_DISAGREES_WITH_KEY', message: 'x' }, { lineNumber: 4, recordId: '4', code: 'OTHER', message: 'a technical thing' }], alreadyInBank: [{ lineNumber: 5, recordId: '5', itemId: '00000000-0000-4000-8000-000000000002', inThisBatch: false }], valid: ['2'], duplicateCheckState: 'checked' }));
    const verdict = await createUploadApi(client).check(batchOf(1));
    expect(JSON.parse((asked[0]!.body as { contents: string }).contents.split('\n')[0]!)).toMatchObject({ checkOnly: true });
    expect(verdict.kept).toEqual([2]);
    expect(verdict.refused).toEqual([{ rowNumber: 3, text: 'The solution gives a different final answer from the one marked right. Change one so that they agree.' }, { rowNumber: 4, text: 'The question could not be kept as it is: a technical thing.' }]);
    expect(verdict.alreadyInBank).toEqual([{ rowNumber: 5, itemId: '00000000-0000-4000-8000-000000000002', inThisBatch: false }]);
  });

  it('names a batch the same way for the same file, teacher and subject, and differently for any other', async () => {
    const file = new TextEncoder().encode('same').buffer as ArrayBuffer;
    const one = await batchIdOf('u-1', 'physics', file);
    expect(one).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    expect(await batchIdOf('u-1', 'physics', file)).toBe(one);
    expect(await batchIdOf('u-2', 'physics', file)).not.toBe(one);
    expect(await batchIdOf('u-1', 'chemistry', file)).not.toBe(one);
    expect(await batchIdOf('u-1', 'physics', new TextEncoder().encode('other').buffer as ArrayBuffer)).not.toBe(one);
  });
});

describe('keeping in chunks', () => {
  it('keeps a chunk at a time and says how far it has got', async () => {
    const { api, calls } = memoryUpload();
    const seen: number[] = [];
    const verdict = await keepInChunks(api, batchOf(5), (progress) => seen.push(progress.done), 2);
    expect(calls).toEqual(['keep 2', 'keep 2', 'keep 1']);
    expect(seen).toEqual([0, 2, 4, 5]);
    expect(verdict.kept).toEqual([2, 3, 4, 5, 6]);
  });

  it('when the connection is lost, says what was kept, and keeps only the rest when asked again, none twice', async () => {
    const fake = memoryUpload({ loseOnKeep: 2 });
    const batch = batchOf(5);
    const lost = await keepInChunks(fake.api, batch, () => undefined, 2).catch((error: unknown) => error);
    expect(lost).toBeInstanceOf(InterruptedUpload);
    expect((lost as InterruptedUpload).sofar.kept).toEqual([2, 3]);
    const again = await keepInChunks(fake.api, batch, () => undefined, 2);
    // the first chunk is held from this very batch, so it counts as kept; nothing was made twice
    expect([...again.kept].sort()).toEqual([2, 3, 4, 5, 6]);
    expect(fake.kept.size).toBe(5);
  });

  it('keeps a file twice and adds nothing the second time, saying of each that it is already held', async () => {
    const fake = memoryUpload();
    const batch = { ...batchOf(3), batchId: 'first' };
    await keepInChunks(fake.api, batch, () => undefined);
    const second = await keepInChunks(fake.api, { ...batch, batchId: 'second' }, () => undefined);
    expect(second.kept).toEqual([]);
    expect(second.alreadyInBank.map((one) => one.rowNumber)).toEqual([2, 3, 4]);
    expect(fake.kept.size).toBe(3);
  });
});
