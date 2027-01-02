import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { JudgementRequest } from './contexts/generation/application/ports.js';
import { ok } from './contexts/generation/domain/result.js';
import { CATALOGUE, CHECK_ENTRIES } from './contexts/generation/infrastructure/provider/catalogue.js';
import { STARTER_SET, type Fault, type StarterItem } from './contexts/generation/infrastructure/starter-set.js';
import { run } from './evaluate-generation.js';
import { connectTestDatabase, DATABASE_URL, type TestDatabase } from './testing/database.js';
import { ensureVersions } from './testing/generation-fixtures.js';

/** The command against a real database and the real checks, with a stand-in for the model that can be made better or worse. */
let database: TestDatabase;
const publisher = { id: randomUUID(), email: 'publisher@example.test' };

const said = (value: unknown): string => JSON.stringify(value);
const itemShown = (request: JudgementRequest): StarterItem[] => STARTER_SET.filter((item) => said(item.body['stem']) === said(request.input['stem']));

/** A model that knows which questions are broken, except for the kinds it is told to overlook, and may doubt some good ones. */
function model(options: { overlooks?: readonly Fault[]; doubts?: readonly string[] } = {}) {
  const seen = (fault: Fault) => !(options.overlooks ?? []).includes(fault);
  return {
    async judge(request: JudgementRequest) {
      const candidates = itemShown(request);
      const usage = { inputTokens: 100, outputTokens: 10 };
      const pass = (fine: boolean) => ok({ output: { outcome: fine ? 'pass' : 'fail', rationale: 'because' }, usage });
      if (request.promptVersionId === CHECK_ENTRIES.answer_verification.promptVersionId) {
        // the good question's key is what a solver finds, and an overlooked wrong key is agreed with
        const good = candidates.find((item) => item.fault === undefined) ?? candidates[0]!;
        const broken = candidates.find((item) => item.fault === 'wrong_key' && said(item.body['responseSpec']) !== said(good.body['responseSpec']));
        const shown = request.input['itemType'] === 'NUMERIC' || request.input['options'] !== undefined ? request.input : undefined;
        const matching = candidates.find((item) => item.fault === 'identical_options' && said((item.body['responseSpec'] as { options: { body: unknown }[] }).options.map((option) => option.body)) === said((shown?.['options'] as { body: unknown }[] | undefined)?.map((option) => option.body)));
        const source = !seen('wrong_key') && broken !== undefined ? broken : (matching ?? good);
        const spec = source.body['responseSpec'] as { correctOptionId?: string; spec?: { expectedValue: string } };
        const answer = spec.spec === undefined ? spec.correctOptionId : Number(spec.spec.expectedValue).toFixed(2);
        return ok({ output: { answer }, usage });
      }
      const faults = candidates.flatMap((item) => (item.fault === undefined ? [] : [item.fault]));
      const names = candidates.map((item) => item.name);
      if (request.promptVersionId === CHECK_ENTRIES.syllabus_scope.promptVersionId) return pass(!(faults.includes('outside_syllabus') && seen('outside_syllabus')));
      if (request.promptVersionId === CHECK_ENTRIES.item_solution_key_consistency.promptVersionId) {
        const unit = (spec: unknown) => (spec as { spec?: { unit?: { canonical?: string } } }).spec?.unit?.canonical;
        const right = candidates.find((item) => item.fault === undefined);
        const wrong = right !== undefined && unit(request.input['responseSpec']) !== unit(right.body['responseSpec']);
        return pass(!((wrong && seen('wrong_unit')) || names.some((name) => (options.doubts ?? []).includes(name))));
      }
      if (request.promptVersionId === CHECK_ENTRIES.distractor_validity.promptVersionId) {
        const bodies = (request.input['responseSpec'] as { options?: { body: unknown }[] }).options?.map((option) => said(option.body)) ?? [];
        return pass(!(new Set(bodies).size < bodies.length && seen('identical_options')));
      }
      return pass(true);
    },
  };
}

const lines: string[] = [];
const evaluate = (provider = model(), email = publisher.email) => {
  lines.length = 0;
  return run([email], () => ({ ok: true, value: { databaseUrl: DATABASE_URL } }), (line) => lines.push(line), provider);
};
const count = async (table: string, where = 'true') => (await database.pool.query(`SELECT count(*)::int AS n FROM ai.${table} WHERE ${where}`)).rows[0].n as number;
const limit = async (tokens: number) =>
  database.pool.query(
    `INSERT INTO ai.ai_budget (feature, period, ceiling_tokens, declared_by_kind, declared_by_id, declared_at) VALUES ('generation', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), $1, 'human', $2, clock_timestamp())`,
    [tokens, publisher.id],
  );

beforeAll(async () => {
  database = await connectTestDatabase();
});
beforeEach(async () => {
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
  for (const entry of CATALOGUE) await ensureVersions(database.pool, entry, { evaluated: false });
  await database.pool.query(`INSERT INTO identity.app_user (user_id, email, email_normalized, roles, created_at) VALUES ($1, $2, $2, '{content_ops}', now())`, [publisher.id, publisher.email]);
});
afterAll(async () => {
  await database.revertMigrations();
  await database.close();
});

describe('the starter set', () => {
  it('holds sixteen good questions and twenty broken in the five ways', () => {
    expect(STARTER_SET.filter((item) => item.fault === undefined)).toHaveLength(16);
    expect(new Set(STARTER_SET.flatMap((item) => (item.fault === undefined ? [] : [item.fault])))).toEqual(new Set(['wrong_key', 'wrong_unit', 'missing_tolerance', 'identical_options', 'outside_syllabus']));
    expect(STARTER_SET.filter((item) => item.fault !== undefined)).toHaveLength(20);
    expect(new Set(STARTER_SET.map((item) => item.name)).size).toBe(STARTER_SET.length);
  });
});

describe('evaluate-generation', () => {
  it('records every version as passing, as the Publisher, when the checks do well enough, and counts what it spent', async () => {
    await limit(100_000_000);
    expect(await evaluate(), lines.join('\n')).toBe(0);
    expect(lines.join('\n')).toContain('Bad questions caught: 20 of 20. Good questions passed: 16 of 16.');
    const versions = new Set(CATALOGUE.map((entry) => entry.modelVersionId)).size + CATALOGUE.length;
    expect(await count('evaluation_run', `outcome = 'pass' AND evaluated_by_id = '${publisher.id}' AND corpus = 'starter-v1'`)).toBe(versions);
    expect(await count('ai_spend_ledger', `feature = 'generation_evaluation' AND run_id IS NULL`)).toBeGreaterThan(36);
  });

  it('records nothing when too many bad ones get through', async () => {
    await limit(100_000_000);
    expect(await evaluate(model({ overlooks: ['outside_syllabus'] }))).toBe(1);
    expect(lines.join('\n')).toContain('Bad questions caught: 17 of 20');
    expect(await count('evaluation_run')).toBe(0);
  });

  it('records nothing when too few good ones pass', async () => {
    await limit(100_000_000);
    expect(await evaluate(model({ doubts: ['second-law', 'shell-capacity', 'dice-sum', 'krebs-cycle'] }))).toBe(1);
    expect(lines.join('\n')).toContain('Good questions passed: 12 of 16');
    expect(await count('evaluation_run')).toBe(0);
  });

  it('stops before spending when the month has no limit, or too little left', async () => {
    expect(await evaluate()).toBe(1);
    expect(lines.join('\n')).toContain('no limit yet');
    await limit(1000);
    expect(await evaluate()).toBe(1);
    expect(lines.join('\n')).toContain('too little left');
    expect(await count('ai_spend_ledger')).toBe(0);
  });

  it('stops, recording nothing, when a check cannot run', async () => {
    await limit(100_000_000);
    const silent = { judge: async () => ok({ output: {}, usage: { inputTokens: 1, outputTokens: 1 } }) };
    expect(await evaluate(silent as never)).toBe(1);
    expect(lines.join('\n')).toContain('could not run');
    expect(await count('evaluation_run')).toBe(0);
  });

  it('refuses an address that is not a Publisher’s, and says how it is used', async () => {
    expect(await evaluate(model(), 'nobody@example.test')).toBe(1);
    expect(lines.join('\n')).toContain('No Publisher has that address');
    expect(await run([], () => ({ ok: true, value: { databaseUrl: DATABASE_URL } }), (line) => lines.push(line))).toBe(2);
    expect(await run([publisher.email], () => ({ ok: true, value: { databaseUrl: DATABASE_URL } }), (line) => lines.push(line))).toBe(2);
  });
});
