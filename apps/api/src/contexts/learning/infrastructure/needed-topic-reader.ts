import type { Pool } from 'pg';
import { applicationError, type ApplicationError } from '../application/authorization.js';
import type { NeededTopic, NeededTopicReader } from '../application/ports.js';
import { err, ok, type Result } from '../domain/result.js';

/** The most topics one reading names: the ones the most students need. */
const MOST = 100;

/** How many students are weak or developing on each topic. No student is read out. */
export class PostgresNeededTopicReader implements NeededTopicReader {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async neededTopics(): Promise<Result<readonly NeededTopic[], ApplicationError>> {
    try {
      const { rows } = await this.#pool.query<{ taxonomy_version_id: string; concept_identity_id: string; students: number }>(
        `SELECT taxonomy_version_id, concept_identity_id, count(*)::int AS students
           FROM learning.concept_state
          WHERE state IN ('weak', 'developing')
          GROUP BY taxonomy_version_id, concept_identity_id
          ORDER BY students DESC, concept_identity_id
          LIMIT $1`,
        [MOST],
      );
      return ok(Object.freeze(rows.map((row) => Object.freeze({ taxonomyVersionId: row.taxonomy_version_id, conceptIdentityId: row.concept_identity_id, students: row.students }))));
    } catch {
      return err(applicationError('Unavailable', 'LEARNING_STORE_UNAVAILABLE', 'the topics students need could not be read'));
    }
  }
}
