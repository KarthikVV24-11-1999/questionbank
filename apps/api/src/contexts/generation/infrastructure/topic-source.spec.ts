import { describe, expect, it } from 'vitest';
import { contextFor, principalWith } from '../../../testing/generation-context.js';
import { expectError, expectValue } from '../../../testing/expect-result.js';
import { ok } from '../domain/result.js';
import { forVariety, PUBLISHED_SHOWN, PublishedTopicSource, type TopicSourceDependencies } from './topic-source.js';

const text = (value: string) => ({ schemaVersion: 1, blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value, marks: [] }] }] });
const node = (id: string, name: string, parent: string | null = null) => ({ conceptNodeId: `node-${id}`, conceptIdentityId: id, displayName: name, parentNodeId: parent === null ? null : `node-${parent}` });
const entry = (id: string, difficultyBand: string, itemType: string, extra: object = {}) => ({ itemVersionId: id, difficultyBand, itemType, ...extra });

/** A handler that answers from a table. Only what the source reads of each answer is given. */
const answering = (answer: (query: never) => unknown) => ({ handle: async (query: never) => answer(query) });

function source(options: { state?: string; root?: string; entries?: readonly object[]; withdrawn?: readonly string[]; reasons?: readonly string[] } = {}) {
  const nodes = [node('root', options.root ?? 'Physics'), node('kin', 'Kinematics', 'root'), node('proj', 'Projectiles', 'kin'), node('vec', 'Vectors', 'root')];
  return new PublishedTopicSource({
    taxonomyVersion: answering(() => ok({ state: options.state ?? 'published', nodes })),
    prerequisites: answering(() => ok({ requires: [{ conceptIdentityId: 'vec' }, { conceptIdentityId: 'gone' }] })),
    catalogue: answering(() => ok({ entries: options.entries ?? [] })),
    itemVersion: answering((query: never) => ok({ itemType: 'SINGLE_CORRECT_MCQ', stem: text(`question ${(query as { itemVersionId: string }).itemVersionId}`), options: [{ body: text('first option') }] })),
    solution: answering((query: never) =>
      options.withdrawn?.includes((query as { itemVersionId: string }).itemVersionId) ? { ok: false, error: {} } : ok({ steps: [{ body: text('resolve along the slope') }] }),
    ),
    rejectionReasons: async () => options.reasons ?? [],
    reader: principalWith(['content_ops', 'system']),
  } as unknown as TopicSourceDependencies);
}

const context = contextFor(principalWith(['content_ops']));

describe('forVariety', () => {
  it('takes one of each difficulty and kind before a second of any', () => {
    const entries = [entry('a', 'moderate', 'NUMERIC'), entry('b', 'moderate', 'NUMERIC'), entry('c', 'moderate', 'NUMERIC'), entry('d', 'advanced', 'NUMERIC'), entry('e', 'moderate', 'SINGLE')];
    expect(forVariety(entries, 4).map((chosen) => chosen.itemVersionId)).toEqual(['d', 'a', 'e', 'b']);
    expect(forVariety(entries, 99)).toHaveLength(5);
  });
});

describe('finding a topic', () => {
  it('names it with its path from the subject down', async () => {
    const topic = expectValue(await source().find('tax', 'proj', context));
    expect(topic).toMatchObject({ name: 'Projectiles', path: ['Physics', 'Kinematics', 'Projectiles'], subject: 'physics' });
  });

  it('files botany and zoology under biology', async () => {
    expect(expectValue(await source({ root: 'Botany' }).find('tax', 'kin', context)).subject).toBe('biology');
  });

  it('refuses a syllabus that is not in force, a topic it does not hold, and a subject questions cannot be filed under', async () => {
    expect(expectError(await source({ state: 'draft' }).find('tax', 'kin', context)).code).toBe('TOPIC_NOT_IN_SYLLABUS');
    expect(expectError(await source().find('tax', 'nowhere', context)).code).toBe('TOPIC_NOT_IN_SYLLABUS');
    expect(expectError(await source({ root: 'History' }).find('tax', 'kin', context)).code).toBe('TOPIC_SUBJECT_UNKNOWN');
  });
});

describe('the material for a topic', () => {
  const material = async (options: Parameters<typeof source>[0] = {}) => {
    const from = source(options);
    return expectValue(await from.material(expectValue(await from.find('tax', 'kin', context))));
  };

  it('says where it sits, what is listed under it and what it builds on', async () => {
    const excerpts = await material();
    expect(excerpts.map((excerpt) => excerpt.sourceId)).toEqual(['syllabus', 'builds-on']);
    expect(excerpts[0]!.text).toContain('Where it sits: Physics > Kinematics');
    expect(excerpts[0]!.text).toContain('The syllabus lists under it: Projectiles');
    expect(excerpts[1]!.text).toBe('The topic builds on: Vectors');
  });

  it('shows a few published questions with their solutions as words, skipping ones that lean on a passage or have been withdrawn', async () => {
    const entries = [entry('passage', 'moderate', 'NUMERIC', { stimulusVersionId: 's' }), entry('gone', 'advanced', 'NUMERIC'), ...['1', '2', '3', '4', '5', '6', '7'].map((id) => entry(id, 'moderate', 'NUMERIC'))];
    const shown = (await material({ entries, withdrawn: ['gone'] })).filter((excerpt) => excerpt.sourceId.startsWith('published-'));
    // five are chosen, and the withdrawn one among them is left out
    expect(shown).toHaveLength(PUBLISHED_SHOWN - 1);
    const said = shown.map((excerpt) => excerpt.text).join(' ');
    expect(said).toContain('question 1');
    expect(said).toContain('first option');
    expect(said).toContain('resolve along the slope');
    expect(said).not.toContain('passage');
    expect(said).not.toContain('schemaVersion');
  });

  it('ends with why earlier drafts were turned down', async () => {
    const last = (await material({ reasons: ['The key is wrong.'] })).at(-1)!;
    expect(last).toEqual({ sourceId: 'turned-down', text: 'Do not produce these. Earlier drafts on this topic were turned down because:\n- The key is wrong.' });
  });
});
