import type { ApiClient } from '@questionbank/contracts/client';
import { describe, expect, it } from 'vitest';
import { toReview } from '../testing/review-fakes.js';
import { ApiProblemError } from '@questionbank/contracts/client';
import { ClaimGone, createReviewApi, said } from './review-api.js';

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

const refusal = (status: number, reason?: string) => new ApiProblemError({ type: 'x', title: 'x', status, code: 'X', retryable: false, correlationId: 'c', detail: 'd', ...(reason === undefined ? {} : { reason }) } as never);

describe('when the question is no longer the reviewer\'s', () => {
  it('says someone else has decided it, and offers the next, when a held question is refused to them', async () => {
    const client = { request: async () => Promise.reject(refusal(403)) } as unknown as ApiClient;
    const held = toReview();
    const error = await createReviewApi(client).decide(held, { outcome: 'approve' }).then(() => null, (failed: unknown) => failed);
    expect(error).toBeInstanceOf(ClaimGone);
    expect((error as Error).message).toBe('Someone else has decided this one. Ask for the next question.');
    expect(await createReviewApi(client).release(held.claim).then(() => null, (failed: unknown) => failed)).toBeInstanceOf(ClaimGone);
  });

  it('says the time ran out, and offers the next, when the claim has expired', () => {
    for (const error of [refusal(409), refusal(403, 'NOT_THE_ASSIGNMENT_HOLDER'), refusal(412, 'TRANSITION_NOT_PERMITTED')]) {
      const sentence = said(error, true);
      expect(sentence).toBeInstanceOf(ClaimGone);
      expect(sentence.message).toMatch(/run out/u);
    }
  });

  it('still says a refusal to claim at all is not allowed, because nothing was held', () => {
    expect(said(refusal(403)).message).toBe('You are not allowed to do that.');
    expect(said(refusal(403)) instanceof ClaimGone).toBe(false);
  });
});
