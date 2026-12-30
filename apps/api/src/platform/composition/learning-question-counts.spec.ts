import { describe, expect, it } from 'vitest';
import { CataloguedQuestionCounts } from './learning-question-counts.js';

const entry = (itemId: string, ...conceptIdentityIds: string[]) => ({ itemId, conceptIdentityIds });
const counting = (pages: ReturnType<typeof entry>[][], asked: unknown[] = []) =>
  new CataloguedQuestionCounts({
    listCatalogue: {
      handle: async (query: { cursor?: string }, context: { principal: { kind: string } }) => {
        asked.push({ query, as: context.principal.kind });
        const at = Number(query.cursor ?? 0);
        return { ok: true as const, value: { entries: pages[at], ...(at + 1 < pages.length ? { nextCursor: String(at + 1) } : {}) } };
      },
    },
  } as never);

describe('how many published questions each topic has', () => {
  it('counts a question once for every topic it is tagged with, over every page, as the system', async () => {
    const asked: { as: string }[] = [];
    const counted = await counting([[entry('i1', 'a', 'b'), entry('i2', 'a', 'z')], [entry('i1', 'a'), entry('i3', 'b')]], asked).publishedByConcept(['a', 'b', 'c'], { correlationId: 'c' });
    expect(counted.ok && [...counted.value]).toEqual([['a', 2], ['b', 2], ['c', 0]]);
    expect(asked.map((call) => call.as)).toEqual(['system', 'system']);
  });

  it('counts nothing where content cannot be read', async () => {
    const down = new CataloguedQuestionCounts({ listCatalogue: { handle: async () => ({ ok: false, error: { code: 'DOWN' } }) } } as never);
    expect(await down.publishedByConcept(['a'], { correlationId: 'c' })).toMatchObject({ ok: false, error: { code: 'SOURCE_UNAVAILABLE' } });
  });
});
