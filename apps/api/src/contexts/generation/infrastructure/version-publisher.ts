import type { Pool } from 'pg';
import { CATALOGUE } from './provider/catalogue.js';

/**
 * Publishes the model and prompt versions this release runs under, as the deploy step does (AI-ARCHITECTURE §15). A version is never rewritten, and
 * publishing one that is already there does nothing, so it is safe to run on every deploy.
 */
export async function publishProviderVersions(pool: Pool): Promise<void> {
  for (const entry of CATALOGUE) {
    await pool.query(
      `INSERT INTO ai.model_version (model_version_id, provider_model_id, automatic_upgrades_prohibited)
       VALUES ($1, $2, true) ON CONFLICT DO NOTHING`,
      [entry.modelVersionId, entry.providerModelId],
    );
    await pool.query(
      `INSERT INTO ai.prompt_version (prompt_version_id, source_file, content_sha256) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [entry.promptVersionId, entry.sourceFile, entry.contentSha256],
    );
  }
}
