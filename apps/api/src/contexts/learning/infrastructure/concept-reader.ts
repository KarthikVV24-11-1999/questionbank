import type { Pool } from 'pg';
import { applicationError, type ApplicationError } from '../application/authorization.js';
import type { ConceptReader } from '../application/ports.js';
import { orderForPractice } from '../domain/practice-order.js';
import { err, ok, type Result } from '../domain/result.js';

/**
 * The learner's concept states, read for the one question remediation asks (M7-28). The stored state is read as it is: decay is computed at read
 * (DEC-M7-8) and this read does not apply it (D76).
 *
 * **Scope narrows it** (M8-21): given the concepts the learner declared they have studied, only those are candidates, and the limit is applied to them, so the answer is the weakest
 * concepts *in scope* and not the weakest overall with the out-of-scope ones removed afterwards.
 *
 * **A concept escalated by the review schedule comes first, whatever its state** (M7-48, DEC-M7-25): the schedule said repetition was not working, and a targeted
 * run is what it escalated to. Without this the escalation would be a finding no run was ever built from.
 */
export class PostgresConceptReader implements ConceptReader {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async weakest(learnerRef: string, taxonomyVersionId: string, limit: number, within?: ReadonlySet<string>): Promise<Result<readonly string[], ApplicationError>> {
    try {
      const { rows } = await this.#pool.query<{ concept_identity_id: string; escalated: boolean; confidence: number; answered: string; wrong: string; last_wrong_at: Date | null }>(
        `SELECT s.concept_identity_id, s.confidence,
                EXISTS (SELECT 1 FROM learning.open_review_escalation e WHERE e.learner_ref = s.learner_ref AND e.taxonomy_version_id = s.taxonomy_version_id AND e.concept_identity_id = s.concept_identity_id) AS escalated,
                count(m.evidence_id) FILTER (WHERE COALESCE(c.outcome, m.outcome) <> 'withdrawn') AS answered,
                count(m.evidence_id) FILTER (WHERE COALESCE(c.outcome, m.outcome) = 'incorrect') AS wrong,
                max(m.occurred_at) FILTER (WHERE COALESCE(c.outcome, m.outcome) = 'incorrect') AS last_wrong_at
           FROM learning.concept_state s
           LEFT JOIN learning.mastery_evidence m ON m.learner_ref = s.learner_ref AND m.taxonomy_version_id = s.taxonomy_version_id AND m.concept_identity_id = s.concept_identity_id
           LEFT JOIN LATERAL (SELECT outcome FROM learning.evidence_correction WHERE evidence_id = m.evidence_id ORDER BY correction_seq DESC LIMIT 1) c ON true
          WHERE s.learner_ref = $1 AND s.taxonomy_version_id = $2
            AND ($3::uuid[] IS NULL OR s.concept_identity_id = ANY($3::uuid[]))
            AND (s.state IN ('weak', 'developing') OR EXISTS (SELECT 1 FROM learning.open_review_escalation e WHERE e.learner_ref = s.learner_ref AND e.taxonomy_version_id = s.taxonomy_version_id AND e.concept_identity_id = s.concept_identity_id))
          GROUP BY s.learner_ref, s.taxonomy_version_id, s.concept_identity_id, s.confidence`,
        [learnerRef, taxonomyVersionId, within === undefined ? null : [...within]],
      );
      const ordered = orderForPractice(
        rows.map((row) => ({ conceptIdentityId: row.concept_identity_id, escalated: row.escalated, answered: Number(row.answered), wrong: Number(row.wrong), lastWrongAt: row.last_wrong_at === null ? null : row.last_wrong_at.toISOString(), confidence: row.confidence })),
      );
      return ok(Object.freeze(ordered.slice(0, limit)));
    } catch {
      return err(applicationError('Unavailable', 'LEARNING_STORE_UNAVAILABLE', 'the learner\'s concept states could not be read'));
    }
  }
}
