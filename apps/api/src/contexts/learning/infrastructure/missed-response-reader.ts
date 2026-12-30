import type { Pool } from 'pg';
import { applicationError, type ApplicationError } from '../application/authorization.js';
import type { MissedResponseReader } from '../application/ports.js';
import { err, ok, type Result } from '../domain/result.js';

/** The questions whose latest response was wrong. A correction beside a response is what that response now says, and a withdrawn one says nothing. */
export class PostgresMissedResponseReader implements MissedResponseReader {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async lastAnsweredWrongly(learnerRef: string): Promise<Result<readonly string[], ApplicationError>> {
    try {
      const { rows } = await this.#pool.query<{ item_version_ref: string }>(
        `SELECT item_version_ref
           FROM (SELECT DISTINCT ON (e.item_version_ref) e.item_version_ref, COALESCE(c.outcome, e.outcome) AS outcome
                   FROM learning.mastery_evidence e
                   LEFT JOIN LATERAL (SELECT outcome FROM learning.evidence_correction WHERE evidence_id = e.evidence_id ORDER BY correction_seq DESC LIMIT 1) c ON true
                  WHERE e.learner_ref = $1 AND COALESCE(c.outcome, e.outcome) <> 'withdrawn'
                  ORDER BY e.item_version_ref, e.occurred_at DESC, e.evidence_id) latest
          WHERE outcome = 'incorrect'
          ORDER BY item_version_ref`,
        [learnerRef],
      );
      return ok(Object.freeze(rows.map((row) => row.item_version_ref)));
    } catch {
      return err(applicationError('Unavailable', 'LEARNING_STORE_UNAVAILABLE', 'the learner\'s responses could not be read'));
    }
  }
}
