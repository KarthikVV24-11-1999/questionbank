import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { PostgresItemRepository } from '../infrastructure/item.repository.js';
import { PostgresReviewAssignmentRepository } from '../infrastructure/review/review-assignment.repository.js';
import { RemoveFromMyListHandler } from './handlers/authoring-handlers.js';
import { ReinstateItemHandler } from './handlers/lifecycle-handlers.js';
import { ListLiveQuestionsHandler } from './queries/question-queries.js';
import { CountWaitingForReviewHandler } from './review/handlers/assignment-handlers.js';

/** What a person is told when the store refuses, or the thing is not theirs, for taking a question off a list, showing one again, and the lists staff read. */

const gone = { code: 'PERSISTENCE_REJECTED', message: 'the pool is gone', field: 'item' };
const refused = async () => ({ ok: false as const, error: gone });
const found = (value: unknown) => async () => ({ ok: true as const, value });
const person = (role: string, id = 'me') => ({ principal: { kind: 'human' as const, id, roleContext: [role, 'subject:physics'] }, correlationId: 'c', stepUpSatisfied: true });
const item = (lifecycleState: string, authoredBy = 'me') => ({ itemId: 'i', lifecycleState, versions: [{ versionNo: 1, versionId: 'v', authoredBy: { id: authoredBy } }] });
const as = <T>(value: unknown): T => value as T;

describe('taking a question off a list', () => {
  const remove = (items: object, context = person('author')) => new RemoveFromMyListHandler(as({ items, audit: { record: async () => undefined }, clock: { now: () => new Date(0) } })).handle({ itemId: 'i' }, context);

  it('says so when the question cannot be read, is another author’s, or cannot be written', async () => {
    expect((await remove({ findById: refused })).ok).toBe(false);
    const other = await remove({ findById: found(item('rejected', 'someone-else')), removeFromAuthorsList: found(true) });
    expect(other.ok === false && other.error.kind).toBe('Authorization');
    expect((await remove({ findById: found(item('rejected')), removeFromAuthorsList: refused })).ok).toBe(false);
  });
});

describe('showing a stopped question again', () => {
  const show = (items: object, context = person('content_ops')) => new ReinstateItemHandler(as({ items })).handle({ itemId: 'i', justification: 'checked' }, context);

  it('is refused to an author, and to a publisher who has not typed their password', async () => {
    expect((await show({}, person('author'))).ok).toBe(false);
    const unasked = await show({}, { ...person('content_ops'), stepUpSatisfied: false });
    expect(unasked.ok === false && unasked.error.kind).toBe('Authorization');
  });

  it('says so when the question cannot be read, was not stopped, or cannot be written', async () => {
    expect((await show({ findById: refused })).ok).toBe(false);
    expect((await show({ findById: found(item('published')), save: found(item('published')) })).ok).toBe(false);
    expect((await show({ findById: found(item('suspended')), save: refused })).ok).toBe(false);
  });
});

describe('the lists staff read', () => {
  it('says so when the live questions cannot be read', async () => {
    expect((await new ListLiveQuestionsHandler(as({ items: { findLive: refused } })).handle({}, person('content_ops'))).ok).toBe(false);
  });

  it('says so when what waits for review cannot be counted', async () => {
    const counted = await new CountWaitingForReviewHandler(as({ assignments: { countWaitingFor: refused }, clock: { now: () => new Date(0) } })).handle({}, person('reviewer'));
    expect(counted.ok).toBe(false);
  });

  it('says not found for a question already off the list, and refuses a count whose held question cannot be looked for', async () => {
    const already = await new PostgresItemRepository(as<Pool>({ query: async () => ({ rowCount: 0, rows: [] }) })).removeFromAuthorsList('i');
    expect(already.ok === false && already.error.code).toBe('NOT_FOUND');
    let asked = 0;
    const once = as<Pool>({ query: async () => (++asked === 1 ? { rows: [{ waiting: '2', oldest: null }] } : Promise.reject(new Error('gone'))) });
    expect((await new PostgresReviewAssignmentRepository(once).countWaitingFor('r', 'physics', new Date(0).toISOString())).ok).toBe(false);
  });

  it('turns a database that is gone into a refusal, not a throw', async () => {
    const pool = as<Pool>({ query: async () => Promise.reject(new Error('gone')), connect: async () => Promise.reject(new Error('gone')) });
    const removed = await new PostgresItemRepository(pool).removeFromAuthorsList('i');
    expect(removed.ok === false && removed.error.code).toBe('PERSISTENCE_REJECTED');
    const counted = await new PostgresReviewAssignmentRepository(pool).countWaitingFor('r', 'physics', new Date(0).toISOString());
    expect(counted.ok === false && counted.error.code).toBe('PERSISTENCE_REJECTED');
  });
});
