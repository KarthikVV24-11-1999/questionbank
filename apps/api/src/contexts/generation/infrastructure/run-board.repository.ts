import type { Pool } from 'pg';
import type { MonthFigures, RunBoard, TopicRequest, TopicRun, RunStatus } from '../application/topic-ports.js';
import { COMMITTED_IN_PERIOD } from './generation-run.repository.js';
import { inPeriod } from './period-sql.js';

interface RunRow {
  readonly run_id: string;
  readonly request: TopicRequest;
  readonly requested_at: Date;
  readonly state: RunStatus | null;
  readonly reason: string | null;
  readonly waiting: string;
}

/** A run asked for on a topic: runs started any other way are not shown here and not worked. */
const TOPIC_RUNS = `r.request->>'kind' = 'topic_questions'`;

/** `waiting`: every blocking check has passed and nobody has decided. Twelve checks, of which the advisory three do not count. */
const RUN_ROWS = `
  SELECT r.run_id, r.request, r.requested_at, j.state, j.reason,
         (SELECT count(*) FROM ai.generation_candidate c
           WHERE c.run_id = r.run_id
             AND NOT EXISTS (SELECT 1 FROM ai.candidate_decision d WHERE d.candidate_id = c.candidate_id)
             AND (SELECT count(*) FROM ai.candidate_verdict v WHERE v.candidate_id = c.candidate_id AND v.outcome = 'pass' AND v.check_id = ANY($1::text[])) = cardinality($1::text[])
         )::text AS waiting
    FROM ai.generation_run r
    LEFT JOIN ai.generation_job j USING (run_id)
   WHERE ${TOPIC_RUNS}`;

/**
 * What the Publisher's screens and the background job read and keep about runs. The run itself never changes; only the job's row does.
 */
export class PostgresRunBoard implements RunBoard {
  constructor(
    private readonly pool: Pool,
    private readonly blockingChecks: readonly string[],
  ) {}

  async month(feature: string, period: string): Promise<MonthFigures> {
    const budget = await this.pool.query<{ ceiling_tokens: string }>(
      'SELECT ceiling_tokens FROM ai.ai_budget WHERE feature = $1 AND period = $2 ORDER BY declared_at DESC, budget_id DESC LIMIT 1',
      [feature, period],
    );
    const spent = await this.pool.query<{ spent: string }>(`SELECT COALESCE(SUM(total_tokens), 0)::text AS spent FROM ai.ai_spend_ledger WHERE ${inPeriod('occurred_at', 1)}`, [period]);
    const committed = await this.pool.query<{ committed: string }>(COMMITTED_IN_PERIOD, [period]);
    const limit = budget.rows[0]?.ceiling_tokens;
    return {
      ...(limit === undefined ? {} : { limitTokens: Number(limit) }),
      spentTokens: Number(spent.rows[0]!.spent),
      committedTokens: Number(committed.rows[0]!.committed),
    };
  }

  async runs(limit: number): Promise<readonly TopicRun[]> {
    const { rows } = await this.pool.query<RunRow>(`${RUN_ROWS} ORDER BY r.requested_at DESC, r.run_id DESC LIMIT $2`, [this.blockingChecks, limit]);
    return rows.map(toRun);
  }

  async run(runId: string): Promise<TopicRun | undefined> {
    const { rows } = await this.pool.query<RunRow>(`${RUN_ROWS} AND r.run_id = $2`, [this.blockingChecks, runId]);
    return rows[0] === undefined ? undefined : toRun(rows[0]);
  }

  async candidateOfQuestion(contentItemId: string): Promise<string | undefined> {
    const { rows } = await this.pool.query<{ candidate_id: string }>('SELECT candidate_id FROM ai.candidate_decision WHERE content_item_id = $1 LIMIT 1', [contentItemId]);
    return rows[0]?.candidate_id;
  }

  async modelNameOf(modelVersionId: string): Promise<string | undefined> {
    const { rows } = await this.pool.query<{ model: string }>('SELECT provider_model_id AS model FROM ai.model_version WHERE model_version_id::text = $1', [modelVersionId]);
    return rows[0]?.model;
  }

  /** Why people have lately turned down questions on a topic, newest first. */
  async rejectionReasons(conceptIdentityId: string, limit: number): Promise<readonly string[]> {
    const { rows } = await this.pool.query<{ reason: string }>(
      `SELECT d.reason
         FROM ai.candidate_decision d
         JOIN ai.generation_candidate c USING (candidate_id)
         JOIN ai.generation_run r USING (run_id)
        WHERE d.reason IS NOT NULL AND r.request->>'conceptIdentityId' = $1
        ORDER BY d.decided_at DESC
        LIMIT $2`,
      [conceptIdentityId, limit],
    );
    return rows.map((row) => row.reason);
  }

  async claim(now: Date, leaseMs: number): Promise<{ readonly runId: string; readonly attempt: number } | undefined> {
    const stale = new Date(now.getTime() - leaseMs);
    // The upsert takes the row only if it is still free, so two instances choosing the same run claim it once between them.
    const { rows } = await this.pool.query<{ run_id: string; attempts: number }>(
      `INSERT INTO ai.generation_job AS job (run_id, state, claimed_at)
       SELECT r.run_id, 'working', $1
         FROM ai.generation_run r
         LEFT JOIN ai.generation_job j USING (run_id)
        WHERE ${TOPIC_RUNS} AND (j.run_id IS NULL OR (j.state = 'working' AND j.claimed_at <= $2))
        ORDER BY r.requested_at, r.run_id
        LIMIT 1
       ON CONFLICT (run_id) DO UPDATE SET claimed_at = $1, attempts = job.attempts + 1
        WHERE job.state = 'working' AND job.claimed_at <= $2
       RETURNING run_id, attempts`,
      [now, stale],
    );
    return rows[0] === undefined ? undefined : { runId: rows[0].run_id, attempt: rows[0].attempts };
  }

  async stillWorking(runId: string, now: Date): Promise<void> {
    await this.pool.query(`UPDATE ai.generation_job SET claimed_at = $2 WHERE run_id = $1 AND state = 'working'`, [runId, now]);
  }

  async giveBack(runId: string, retryAt: Date, leaseMs: number): Promise<void> {
    await this.pool.query(`UPDATE ai.generation_job SET claimed_at = $2 WHERE run_id = $1 AND state = 'working'`, [runId, new Date(retryAt.getTime() - leaseMs)]);
  }

  async finish(runId: string, status: 'ready' | 'failed', reason: string | undefined, now: Date): Promise<void> {
    await this.pool.query(`UPDATE ai.generation_job SET state = $2, reason = $3, finished_at = $4 WHERE run_id = $1 AND state = 'working'`, [runId, status, reason ?? null, now]);
  }
}

function toRun(row: RunRow): TopicRun {
  return {
    runId: row.run_id,
    request: row.request,
    requestedAt: row.requested_at.toISOString(),
    // a run nobody has picked up yet is being worked on as far as the person who asked is concerned
    status: row.state ?? 'working',
    ...(row.reason === null ? {} : { reason: row.reason }),
    waiting: Number(row.waiting),
  };
}
