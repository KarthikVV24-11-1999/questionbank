import type { Pool } from 'pg';
import { makeCheckedSlot, type CheckedSlot } from '../domain/checked-slot.js';
import { err, ok, type Result } from '../domain/result.js';
import type { RepositoryError, SlotChecks } from '../domain/repository-ports.js';
import { notFoundError } from '../domain/assessment-error.js';
import { fromDatabaseError } from './repository-errors.js';

/**
 * The checks of a practice run, in `assessment.slot_check` (migration `20261105100000`). **The only place a `CheckedSlot` is made.**
 *
 * `check` is a transaction of three statements: lock the attempt row FOR UPDATE, insert the row if it is not there, commit. The lock is the same row
 * `classify_response_event` reads FOR SHARE, so an answer being written waits for the commit and then finds the row, and a check waits for an answer being written
 * and then finds the answer in the log. The caller reads the log and judges only after this returns, which is after the commit.
 */
export class PostgresSlotChecks implements SlotChecks {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async check(attemptId: string, slotId: string): Promise<Result<CheckedSlot, RepositoryError>> {
    const client = await this.#pool.connect();
    try {
      await client.query('BEGIN');
      const slot = await client.query<{ item_version_id: string }>(
        `SELECT s.item_version_id
           FROM assessment.attempt a JOIN assessment.attempt_slot s ON s.attempt_id = a.attempt_id
          WHERE a.attempt_id = $1 AND s.slot_id = $2
          FOR UPDATE OF a`,
        [attemptId, slotId],
      );
      const row = slot.rows[0];
      if (row === undefined) {
        await client.query('ROLLBACK');
        return err(notFoundError('NOT_FOUND', `no slot ${slotId} in attempt ${attemptId}`, 'slotId'));
      }
      await client.query(
        `INSERT INTO assessment.slot_check (attempt_id, slot_id, item_version_id) VALUES ($1, $2, $3) ON CONFLICT (attempt_id, slot_id) DO NOTHING`,
        [attemptId, slotId, row.item_version_id],
      );
      await client.query('COMMIT');
      return ok(makeCheckedSlot(attemptId, slotId, row.item_version_id));
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      return err(fromDatabaseError(error));
    } finally {
      client.release();
    }
  }

  /** A slot of a submitted run, read back without writing anything: the answer it holds is already final, which is all a check row says. */
  async finished(attemptId: string, slotId: string): Promise<Result<CheckedSlot, RepositoryError>> {
    try {
      const { rows } = await this.#pool.query<{ item_version_id: string }>(
        `SELECT s.item_version_id
           FROM assessment.attempt a JOIN assessment.attempt_slot s ON s.attempt_id = a.attempt_id
          WHERE a.attempt_id = $1 AND s.slot_id = $2 AND a.state = 'submitted'`,
        [attemptId, slotId],
      );
      const row = rows[0];
      return row === undefined ? err(notFoundError('NOT_FOUND', `no slot ${slotId} in a submitted attempt ${attemptId}`, 'slotId')) : ok(makeCheckedSlot(attemptId, slotId, row.item_version_id));
    } catch (error) {
      return err(fromDatabaseError(error));
    }
  }

  async checkedSlotIds(attemptId: string): Promise<Result<readonly string[], RepositoryError>> {
    try {
      const { rows } = await this.#pool.query<{ slot_id: string }>(`SELECT slot_id FROM assessment.slot_check WHERE attempt_id = $1 ORDER BY checked_at, slot_id`, [attemptId]);
      return ok(rows.map((row) => row.slot_id));
    } catch (error) {
      return err(fromDatabaseError(error));
    }
  }
}
