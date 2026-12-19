import type { ApiClient } from '@questionbank/contracts/client';
import { describe, expect, it } from 'vitest';
import { toReview } from '../testing/review-fakes.js';
import { createReviewApi } from './review-api.js';

describe('what a decision sends the server', () => {
  it('names the claim it is made under and the questions the reviewer was shown beside it', async () => {
    const sent: Array<{ path: string; body: unknown }> = [];
    const client = { request: async (call: { path: string; body?: unknown }) => (sent.push({ path: call.path, body: call.body }), {}) } as unknown as ApiClient;
    const copy = { itemId: 'other', itemVersionId: 'ov-1', version: null };
    const held = toReview([copy]);
    await createReviewApi(client).decide(held, { outcome: 'reject', reasonCode: 'DUPLICATE', justification: 'Same as the other.', duplicateOfItemId: 'other' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path).toBe(`/v1/authoring/questions/${held.claim.itemId}/review-decisions`);
    expect(sent[0]!.body).toEqual({
      itemVersionId: held.claim.itemVersionId,
      assignmentId: held.claim.assignmentId,
      outcome: 'reject',
      candidatesShownIds: ['ov-1'],
      reasonCode: 'DUPLICATE',
      justification: 'Same as the other.',
      duplicateOfItemId: 'other',
    });
  });

  it('sends only the outcome for an approval, with no reason', async () => {
    const sent: unknown[] = [];
    const client = { request: async (call: { body?: unknown }) => (sent.push(call.body), {}) } as unknown as ApiClient;
    const held = toReview();
    await createReviewApi(client).decide(held, { outcome: 'approve' });
    expect(sent[0]).toEqual({ itemVersionId: held.claim.itemVersionId, assignmentId: held.claim.assignmentId, outcome: 'approve', candidatesShownIds: [] });
  });
});
