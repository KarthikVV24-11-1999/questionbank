import { ApiProblemError } from '@questionbank/contracts/client';
import { describe, expect, it } from 'vitest';
import { clientAnswering } from '../testing/staff-fakes.js';
import { serverQuestion, serverSolution } from '../testing/write-fakes.js';
import { createWriteApi, said, StaleSave } from './write-api.js';
import { blankDraft, type WriteDraft } from './write-model.js';

const problem = (status: number, reason?: string, detail = 'user 7f3a broke rule R-114') =>
  new ApiProblemError({ type: 'x', title: 'x', status, code: 'Validation', retryable: false, correlationId: 'c', detail, ...(reason === undefined ? {} : { reason }) } as never);

const text = (value: string): string => value;
const whole = (patch: Partial<WriteDraft> = {}): WriteDraft => ({
  ...blankDraft('physics'),
  topicId: 'c-kin',
  taxonomyVersionId: 'tv-1',
  stem: text('Why?'),
  options: ['a', 'b', 'c', 'd'].map((optionId) => ({ optionId, body: text(`o${optionId}`), misconception: '' })),
  correctOptionId: 'b',
  steps: [{ stepId: 's1', body: text('Because.') }],
  source: 'own',
  ...patch,
});

describe('every refusal becomes a sentence that names no code, no rule and no person', () => {
  it.each([
    ['SOLUTION_REQUIRED', /needs its worked solution/u],
    ['OUT_OF_SUBJECT_SCOPE', /subjects an administrator has given you/u],
    ['REVIEW_ALREADY_BEGUN', /already started on it/u],
  ])('%s', (reason, words) => {
    const sentence = said(problem(412, reason)).message;
    expect(sentence).toMatch(words);
    expect(sentence).not.toMatch(/7f3a|R-114|[A-Z]{3,}_[A-Z]{3,}/u);
  });

  it.each([
    ['stem', 'the question'],
    ['options.2', 'option 3'],
    ['solution.steps.0', 'step 1 of the solution'],
  ])('says where an equation that cannot be drawn is, for %s, and nothing else', (location, where) => {
    const error = new ApiProblemError({ type: 'x', title: 'x', status: 400, code: 'Validation', retryable: false, correlationId: 'c', detail: 'rule R-9', reason: 'EQUATION_UNREADABLE', location } as never);
    expect(said(error).message).toContain(`An equation in ${where} cannot be drawn`);
    expect(said(error).message).not.toMatch(/R-9|EQUATION_UNREADABLE/u);
  });

  it('says in words that a solution gives another answer, where the server says so of one it was sent', () => {
    expect(said(problem(422, 'SOLUTION_DISAGREES_WITH_KEY')).message).toMatch(/different final answer/u);
  });

  it.each([
    [401, /signed out/u],
    [403, /not allowed/u],
    [404, /could not be found/u],
    [409, /changed while you were editing/u],
    [412, /changed while you were editing/u],
    [429, /Too many tries/u],
    [503, /busy/u],
    [400, /Check each part/u],
    [422, /Check each part/u],
    [500, /could not reach the service/u],
  ])('status %i, whatever the server said', (status, words) => {
    const sentence = said(problem(status)).message;
    expect(sentence).toMatch(words);
    expect(sentence).not.toMatch(/7f3a|R-114/u);
  });

  it('says the service could not be reached for anything that is not an answer from it', () => {
    expect(said(new TypeError('Failed to fetch')).message).toMatch(/could not reach the service/u);
  });
});

describe('a save says which state of the question it started from', () => {
  it('sends the revision it read, learns the new one from each save, and says nothing for a question it never read', async () => {
    const sent: unknown[] = [];
    let revision = 3;
    const { client } = clientAnswering((options) => {
      if (options.path.includes('solutions')) return { solutionId: 'sol-1' };
      if (options.method === 'PATCH') sent.push((options.body as { basedOnRevision?: number }).basedOnRevision);
      revision += options.method === 'PATCH' ? 1 : 0;
      return { ...serverQuestion('draft'), revision };
    });
    const api = createWriteApi(client);
    await api.keep(whole({ itemId: 'item-1', solutionId: 'sol-1' }));
    expect(sent).toEqual([undefined]);
    await api.open('item-1').catch(() => undefined);
    await api.keep(whole({ itemId: 'item-1', solutionId: 'sol-1' }));
    await api.keep(whole({ itemId: 'item-1', solutionId: 'sol-1' }));
    expect(sent.slice(1)).toEqual([4, 5]);
  });

  it('turns the server\'s refusal of an older state into the one thing the page answers with a choice', () => {
    expect(said(problem(409, 'STALE_REVISION'))).toBeInstanceOf(StaleSave);
  });
});

describe('what is asked of the server', () => {
  it('writes a new question and its solution once, then mends both in place with a key each time and never makes a second', async () => {
    let keys = 0;
    const { client, asked } = clientAnswering((options) => (options.path.includes('solutions') ? { solutionId: 'sol-1' } : serverQuestion('draft')));
    const api = createWriteApi(client, () => `k${(keys += 1)}`);
    const first = await api.keep(whole());
    expect(first).toMatchObject({ itemId: 'item-1', itemVersionId: 'ver-1', solutionId: 'sol-1', problem: null });
    expect(asked.map((one) => `${one.method} ${one.path}`)).toEqual(['POST /v1/authoring/items', 'POST /v1/authoring/solutions']);
    asked.length = 0;
    await api.keep(whole({ itemId: 'item-1', solutionId: 'sol-1' }));
    expect(asked.map((one) => `${one.method} ${one.path}`)).toEqual(['PATCH /v1/authoring/items/item-1', 'PATCH /v1/authoring/solutions/sol-1']);
    expect(asked.map((one) => (one.body as { idempotencyKey?: string }).idempotencyKey)).toEqual(['k1', 'k2']);
  });

  it('keeps the question and reports the solution\'s refusal as a sentence when only the solution is refused', async () => {
    const { client } = clientAnswering((options) => {
      if (options.path.includes('solutions')) throw problem(422, 'SOLUTION_DISAGREES_WITH_KEY');
      return serverQuestion('draft');
    });
    const kept = await createWriteApi(client).keep(whole());
    expect(kept.itemId).toBe('item-1');
    expect(kept.solutionId).toBeNull();
    expect(kept.problem).toMatch(/different final answer/u);
  });

  it('sends, and takes back, through the one route each', async () => {
    const { client, asked } = clientAnswering(() => ({}));
    const api = createWriteApi(client);
    await api.send('q1');
    await api.withdraw('q1');
    expect(asked.map((one) => `${one.method} ${one.path}`)).toEqual(['POST /v1/authoring/questions/q1/review-submission', 'DELETE /v1/authoring/items/q1/review-submission']);
  });

  it('lists a person\'s own questions by their id', async () => {
    const { client, asked } = clientAnswering(() => ({ questions: [{ question: serverQuestion('draft') }] }));
    expect(await createWriteApi(client).mine('u-1')).toHaveLength(1);
    expect(asked[0]?.query).toEqual({ authorId: 'u-1' });
  });

  it('opens a question with its solution, and with none when it was kept without one', async () => {
    const withSolution = clientAnswering((options) => (options.path.endsWith('/solution') ? serverSolution() : serverQuestion('draft')));
    expect((await createWriteApi(withSolution.client).open('item-1')).solution?.solutionId).toBe('sol-1');
    const without = clientAnswering((options) => {
      if (options.path.endsWith('/solution')) throw problem(404);
      return serverQuestion('draft');
    });
    expect((await createWriteApi(without.client).open('item-1')).solution).toBeNull();
    const broken = clientAnswering((options) => {
      if (options.path.endsWith('/solution')) throw problem(503);
      return serverQuestion('draft');
    });
    await expect(createWriteApi(broken.client).open('item-1')).rejects.toThrow(/busy/u);
  });

  it('builds the topics from the newest published syllabus of each exam\'s family, once each, with their paths and subjects, and skips the syllabus root', async () => {
    const { client } = clientAnswering((options) => {
      if (options.path === '/v1/exams') return [{ code: 'JEE_MAIN' }, { code: 'JEE_ADVANCED' }, { code: 'EMPTY' }];
      if (options.path === '/v1/taxonomy-versions') {
        return options.query?.['examFamily'] === 'JEE'
          ? [{ taxonomyVersionId: 'old', state: 'published', academicYear: '2025' }, { taxonomyVersionId: 'tv-1', state: 'published', academicYear: '2026' }, { taxonomyVersionId: 'draft', state: 'draft', academicYear: '2027' }]
          : [{ taxonomyVersionId: 'x', state: 'draft', academicYear: '2026' }];
      }
      return {
        taxonomyVersionId: 'tv-1',
        nodes: [
          { conceptNodeId: 'n1', conceptIdentityId: 'c-p', parentNodeId: null, displayName: 'Physics' },
          { conceptNodeId: 'n2', conceptIdentityId: 'c-m', parentNodeId: 'n1', displayName: 'Mechanics' },
          { conceptNodeId: 'n3', conceptIdentityId: 'c-o', parentNodeId: null, displayName: 'Other things' },
          { conceptNodeId: 'n4', conceptIdentityId: 'c-x', parentNodeId: 'n3', displayName: 'Odd' },
        ],
      };
    });
    expect(await createWriteApi(client).topics()).toEqual([
      { conceptIdentityId: 'c-m', taxonomyVersionId: 'tv-1', name: 'Mechanics', path: 'Physics › Mechanics', subject: 'physics', exam: 'JEE' },
      { conceptIdentityId: 'c-x', taxonomyVersionId: 'tv-1', name: 'Odd', path: 'Other things › Odd', subject: null, exam: 'JEE' },
    ]);
  });

  it('says which exam each topic is in, and lists a syllabus once when its exam and its family both answer with it', async () => {
    const { client } = clientAnswering((options) => {
      if (options.path === '/v1/exams') return [{ code: 'NEET_UG' }, { code: 'JEE_MAIN' }];
      if (options.path === '/v1/taxonomy-versions') {
        const family = options.query?.['examFamily'];
        return family === 'JEE' || family === 'JEE_MAIN' ? [{ taxonomyVersionId: 'tv-jee', state: 'published', academicYear: '2026' }] : family === 'NEET' ? [{ taxonomyVersionId: 'tv-neet', state: 'published', academicYear: '2026' }] : [];
      }
      const id = String(options.path).split('/').at(-1);
      return { taxonomyVersionId: id, nodes: [{ conceptNodeId: `${id}-1`, conceptIdentityId: `${id}-p`, parentNodeId: null, displayName: 'Physics' }, { conceptNodeId: `${id}-2`, conceptIdentityId: `${id}-k`, parentNodeId: `${id}-1`, displayName: 'Kinematics' }] };
    });
    const topics = await createWriteApi(client).topics();
    expect(topics.map((topic) => `${topic.exam}:${topic.name}:${topic.taxonomyVersionId}`).sort()).toEqual(['JEE:Kinematics:tv-jee', 'NEET:Kinematics:tv-neet']);
  });
});
