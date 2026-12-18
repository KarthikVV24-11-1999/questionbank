import { Pool } from 'pg';

/**
 * One `pg.Pool` for the composed application (M0-12), built from the typed
 * config module rather than a bare connection string scattered across call
 * sites. `close` is what `main.ts`'s graceful shutdown (M0-13) calls before
 * exiting, so an in-flight query gets to finish rather than being cut off.
 */
export interface PoolConfig {
  readonly databaseUrl: string;
  /** Where an error on an idle connection is said. Defaults to one JSON line on stderr. */
  readonly onError?: (error: Error) => void;
}

const sayOnStderr = (error: Error): void => {
  process.stderr.write(`${JSON.stringify({ type: 'log', level: 'error', event: 'pool.idle_client_error', message: error.message })}\n`);
};

export function createPool(config: PoolConfig): Pool {
  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  // Postgres closes an idle connection now and then (a restart, a failover, a proxy's timeout). The pool re-emits that as `error`, and an `error` nobody listens for ends the process, so
  // one closed connection would have taken the whole API down with it. It is said, and the pool makes a new connection for the next query; `/readyz` goes on saying whether the database
  // answers, which is what is true.
  pool.on('error', config.onError ?? sayOnStderr);
  return pool;
}

export async function closePool(pool: Pool): Promise<void> {
  await pool.end();
}
