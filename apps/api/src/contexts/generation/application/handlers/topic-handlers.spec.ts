import { describe, expect, it } from 'vitest';
import { expectError, expectValue } from '../../../../testing/expect-result.js';
import { contextFor, principalWith } from '../../../../testing/generation-context.js';
import { ok } from '../../domain/result.js';
import { CATALOGUE_TARIFF } from '../../infrastructure/provider/tariff.js';
import type { RequestTopicQuestions } from '../commands/generation-commands.js';
import { MAX_LIMIT_DOLLARS, RequestTopicQuestionsHandler, SetMonthlyLimitHandler, type TopicDependencies } from './topic-handlers.js';

const publisher = contextFor(principalWith(['content_ops']));
const asked: RequestTopicQuestions = { taxonomyVersionId: 't', conceptIdentityId: 'c', itemType: 'NUMERIC', difficulty: 'moderate', count: 3 };

function deps(overrides: Partial<TopicDependencies> = {}) {
  const started: unknown[] = [];
  const declared: unknown[] = [];
  const all: TopicDependencies = {
    switchedOn: true,
    topics: { find: async () => ok({ taxonomyVersionId: 't', conceptIdentityId: 'c', name: 'Kinematics', path: ['Physics', 'Kinematics'], subject: 'physics' }), material: async () => ok([]) },
    tariff: CATALOGUE_TARIFF,
    start: { handle: async (command: unknown) => (started.push(command), ok({ pin: { runId: 'run-1' } })) } as unknown as TopicDependencies['start'],
    declareBudget: { handle: async (command: { ceilingTokens: number }) => (declared.push(command), ok(command)) } as unknown as TopicDependencies['declareBudget'],
    clock: { now: () => new Date('2026-11-30T23:59:00.000Z') },
    ...overrides,
  };
  return { started, declared, ask: new RequestTopicQuestionsHandler(all), limit: new SetMonthlyLimitHandler(all) };
}

describe('asking for questions on a topic', () => {
  it('starts a run that holds what the questions are expected to cost, keeping what was asked and who asked', async () => {
    const { ask, started } = deps();
    expect(expectValue(await ask.handle(asked, publisher))).toEqual({ runId: 'run-1' });
    expect(started).toEqual([
      {
        ...CATALOGUE_TARIFF.proposal,
        budgetTokens: 3 * CATALOGUE_TARIFF.tokensPerQuestion + CATALOGUE_TARIFF.headroomTokens,
        request: { kind: 'topic_questions', requestedBy: publisher.principal.id, ...asked, topic: 'Kinematics', subject: 'physics' },
      },
    ]);
  });

  it('refuses on a site that is not switched on, and what is not a kind, a difficulty or a number from one to ten', async () => {
    const off = deps({ switchedOn: false });
    expect(expectError(await off.ask.handle(asked, publisher)).code).toBe('GENERATION_NOT_SWITCHED_ON');
    const { ask, started } = deps();
    for (const [change, code] of [
      [{ itemType: 'ESSAY' }, 'QUESTION_KIND_INVALID'],
      [{ difficulty: 'easy' }, 'DIFFICULTY_INVALID'],
      [{ count: 0 }, 'QUESTION_COUNT_INVALID'],
      [{ count: 11 }, 'QUESTION_COUNT_INVALID'],
      [{ count: 2.5 }, 'QUESTION_COUNT_INVALID'],
    ] as const) {
      expect(expectError(await ask.handle({ ...asked, ...change }, publisher)).code).toBe(code);
    }
    expect(started).toEqual([]);
  });

  it('is the Publisher’s alone', async () => {
    const { ask, limit, started, declared } = deps();
    const reviewer = contextFor(principalWith(['reviewer']));
    expect(expectError(await ask.handle(asked, reviewer)).kind).toBe('Authorization');
    expect(expectError(await limit.handle({ dollars: 10 }, reviewer)).kind).toBe('Authorization');
    expect([...started, ...declared]).toEqual([]);
  });
});

describe('setting the month’s limit', () => {
  it('is kept as tokens at the dearest price, for the month it is now', async () => {
    const { limit, declared } = deps();
    expect(expectValue(await limit.handle({ dollars: 10 }, publisher))).toEqual({ limitDollars: 10 });
    expect(declared).toEqual([{ feature: 'generation', period: '2026-11', ceilingTokens: CATALOGUE_TARIFF.tokensFor(10) }]);
  });

  it('refuses less than a dollar, more than the most, and what is not a number', async () => {
    const { limit, declared } = deps();
    for (const dollars of [0, 0.5, MAX_LIMIT_DOLLARS + 1, Number.NaN]) {
      expect(expectError(await limit.handle({ dollars }, publisher)).code, String(dollars)).toBe('LIMIT_INVALID');
    }
    expect(declared).toEqual([]);
  });
});
