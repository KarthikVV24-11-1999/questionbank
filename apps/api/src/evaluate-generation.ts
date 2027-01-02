import { randomUUID } from 'node:crypto';
import type { PrincipalRef } from '@questionbank/domain-types';
import { validateProposedContent } from './contexts/content/public/index.js';
import { evaluateStarterSet, liveGeneration } from './contexts/generation/public/composition.js';
import { personByEmail } from './contexts/identity/public/composition.js';
import { ROLES } from './platform/auth/roles.js';
import { loadConfigFromProcessEnv, type AppConfig, type ConfigResult } from './platform/config/config.js';
import { PostgresAuditRecorder } from './platform/persistence/audit-recorder.js';
import { SystemClock } from './platform/persistence/clock.js';
import { createPool } from './platform/persistence/pool.js';

/**
 * `pnpm --filter @questionbank/api evaluate-generation <publisher email>`, run by the owner with the application's environment: the checks are run over the
 * starter set with the live model, and if they do well enough a passing evaluation is recorded as that Publisher. It spends money, against the month's limit.
 *
 * Exit status: 0 when recorded, 1 when the checks were not good enough or it refused (the reason is printed), 2 when it could not run.
 */
export async function run(
  argv: readonly string[],
  load: () => ConfigResult<Pick<AppConfig, 'databaseUrl' | 'anthropicApiKey'>>,
  write: (line: string) => void,
  provider?: Parameters<typeof evaluateStarterSet>[0]['provider'],
): Promise<number> {
  const email = argv[0];
  if (email === undefined || argv.length !== 1) {
    write('usage: evaluate-generation <publisher email>');
    return 2;
  }
  const config = load();
  if (!config.ok) {
    write(config.error.message);
    return 2;
  }
  const asked = provider ?? liveGeneration(config.value.anthropicApiKey).provider;
  if (asked === undefined) {
    write('The provider key is not set in this environment, so there is nothing to evaluate.');
    return 2;
  }
  const pool = createPool({ databaseUrl: config.value.databaseUrl });
  try {
    const person = await personByEmail(pool, email);
    if (person === undefined || person.disabled || !person.roles.includes(ROLES.contentOps)) {
      write('No Publisher has that address. Give the account the Publisher role on People, then run this again.');
      return 1;
    }
    const publisher = { kind: 'human', id: person.userId, roleContext: [ROLES.contentOps] } as unknown as PrincipalRef;
    const report = await evaluateStarterSet({
      pool,
      clock: new SystemClock(),
      identifiers: { next: () => randomUUID() },
      audit: new PostgresAuditRecorder(pool),
      provider: asked,
      validate: validateProposedContent,
      publisher,
      write,
    });
    return report.outcome === 'recorded' ? 0 : 1;
  } catch (error) {
    write(`could not run: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  } finally {
    await pool.end();
  }
}

if (process.env['VITEST'] === undefined) {
  void run(process.argv.slice(2), loadConfigFromProcessEnv, (line) => process.stdout.write(`${line}\n`)).then((code) => process.exit(code));
}
