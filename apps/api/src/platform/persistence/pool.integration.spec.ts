import { describe, expect, it } from 'vitest';
import { DATABASE_URL } from '../../testing/database.js';
import { closePool, createPool } from './pool.js';

describe('createPool/closePool — against real Postgres', () => {
  it('executes a query against the real database', async () => {
    const pool = createPool({ databaseUrl: DATABASE_URL });
    try {
      const { rows } = await pool.query<{ ok: number }>('SELECT 1 AS ok');
      expect(rows[0]?.ok).toBe(1);
    } finally {
      await closePool(pool);
    }
  });

  it('survives Postgres closing an idle connection: the error is said, the process carries on, and the next query is answered', async () => {
    const said: string[] = [];
    const pool = createPool({ databaseUrl: DATABASE_URL, onError: (error) => said.push(error.message) });
    try {
      await pool.query('SELECT 1');
      // what the pool does when the server ends an idle client
      expect(() => pool.emit('error', new Error('terminating connection due to administrator command'))).not.toThrow();
      expect(said).toEqual(['terminating connection due to administrator command']);
      expect((await pool.query<{ ok: number }>('SELECT 1 AS ok')).rows[0]?.ok).toBe(1);
    } finally {
      await closePool(pool);
    }
  });

  it('really is told by the server: a backend terminated while idle does not end the process', async () => {
    const said: string[] = [];
    const pool = createPool({ databaseUrl: DATABASE_URL, onError: (error) => said.push(error.message) });
    const admin = createPool({ databaseUrl: DATABASE_URL });
    try {
      const idle = await pool.connect();
      const { rows } = await idle.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      idle.release();
      await admin.query('SELECT pg_terminate_backend($1)', [rows[0]!.pid]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(said.length).toBe(1);
      expect((await pool.query<{ ok: number }>('SELECT 1 AS ok')).rows[0]?.ok).toBe(1);
    } finally {
      await closePool(pool);
      await closePool(admin);
    }
  });

  it('closes cleanly, and a query after close fails predictably', async () => {
    const pool = createPool({ databaseUrl: DATABASE_URL });
    await pool.query('SELECT 1');
    await closePool(pool);

    await expect(pool.query('SELECT 1')).rejects.toThrow();
  });
});
