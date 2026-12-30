import { describe, expect, it } from 'vitest';
import { ListTopicsShortOfQuestionsHandler } from './short-topics-handler.js';

const as = (role: string) => ({ principal: { kind: 'human' as const, id: 'p', roleContext: [role] }, correlationId: 'c' });
const need = (conceptIdentityId: string, students: number) => ({ taxonomyVersionId: 't', conceptIdentityId, students });
const handler = (needed: ReturnType<typeof need>[], published: Record<string, number>) =>
  new ListTopicsShortOfQuestionsHandler({
    needed: { neededTopics: async () => ({ ok: true, value: needed }) },
    questions: { publishedByConcept: async () => ({ ok: true, value: new Map(Object.entries(published)) }) },
    curriculum: { conceptNames: async (_t: string, ids: readonly string[]) => ({ ok: true, value: ids.map((id) => ({ conceptIdentityId: id, name: `topic ${id}`, path: ['Physics'] })) }) } as never,
  });

describe('topics students need that have too few questions', () => {
  it('lists those under ten, the emptiest first and then the most needed', async () => {
    const answer = await handler([need('a', 9), need('b', 2), need('c', 5), need('d', 7)], { a: 9, b: 0, c: 10, d: 0 }).handle({}, as('content_ops'));
    expect(answer.ok && answer.value.topics.map((topic) => [topic.name, topic.published, topic.students])).toEqual([['topic d', 0, 7], ['topic b', 0, 2], ['topic a', 9, 9]]);
  });

  it('is for the people who add questions, not for students or writers', async () => {
    for (const role of ['learner', 'author', 'reviewer']) {
      const refused = await handler([], {}).handle({}, as(role));
      expect(!refused.ok && refused.error.kind).toBe('Authorization');
    }
  });
});
