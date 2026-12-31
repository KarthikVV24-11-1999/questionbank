import type { Pool } from 'pg';
import type { UnfinishedQuestion, UnfinishedQuestions } from '../application/ports.js';

/** Every statement names the author, so that nobody reads, writes over or discards another person's half-written page. */
export class PostgresUnfinishedQuestions implements UnfinishedQuestions {
  constructor(private readonly pool: Pool) {}

  async save(question: UnfinishedQuestion): Promise<boolean> {
    const written = await this.pool.query(
      `INSERT INTO content.unfinished_question (unfinished_id, author_id, item_id, draft, updated_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (unfinished_id) DO UPDATE SET item_id = EXCLUDED.item_id, draft = EXCLUDED.draft, updated_at = EXCLUDED.updated_at
       WHERE content.unfinished_question.author_id = EXCLUDED.author_id`,
      [question.unfinishedId, question.authorId, question.itemId ?? null, JSON.stringify(question.draft), question.updatedAt],
    );
    return written.rowCount === 1;
  }

  async list(authorId: string): Promise<readonly UnfinishedQuestion[]> {
    const found = await this.pool.query<{ unfinished_id: string; author_id: string; item_id: string | null; draft: Record<string, unknown>; updated_at: Date }>(
      'SELECT unfinished_id, author_id, item_id, draft, updated_at FROM content.unfinished_question WHERE author_id = $1 ORDER BY updated_at DESC, unfinished_id LIMIT 200',
      [authorId],
    );
    return found.rows.map((row) => ({ unfinishedId: row.unfinished_id, authorId: row.author_id, ...(row.item_id === null ? {} : { itemId: row.item_id }), draft: row.draft, updatedAt: row.updated_at }));
  }

  async discard(unfinishedId: string, authorId: string): Promise<void> {
    await this.pool.query('DELETE FROM content.unfinished_question WHERE unfinished_id = $1 AND author_id = $2', [unfinishedId, authorId]);
  }
}
