import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectTestDatabase, type TestDatabase } from '../../../testing/database.js';
import { expectValue } from '../../../testing/expect-result.js';
import { CATALOGUE, PROPOSAL_ENTRY } from './provider/catalogue.js';
import { publishProviderVersions } from './version-publisher.js';
import { PostgresVersionRegistry } from './version-registry.repository.js';

let database: TestDatabase;

beforeAll(async () => {
  database = await connectTestDatabase();
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
});

afterAll(async () => {
  await database.revertMigrations();
  await database.close();
});

describe('publishing the versions a release runs under', () => {
  it('writes a row for each, and nothing the second time', async () => {
    await publishProviderVersions(database.pool);
    await publishProviderVersions(database.pool);
    const { rows } = await database.pool.query<{ models: number; prompts: number }>(
      'SELECT (SELECT count(*) FROM ai.model_version)::int AS models, (SELECT count(*) FROM ai.prompt_version)::int AS prompts',
    );
    expect(rows[0]).toEqual({ models: 2, prompts: CATALOGUE.length });
    const registry = new PostgresVersionRegistry(database.pool);
    expect(expectValue(await registry.findModelVersion(PROPOSAL_ENTRY.modelVersionId)).providerModelId).toBe(PROPOSAL_ENTRY.providerModelId);
    expect(expectValue(await registry.findPromptVersion(PROPOSAL_ENTRY.promptVersionId)).contentSha256).toBe(PROPOSAL_ENTRY.contentSha256);
  });
});
