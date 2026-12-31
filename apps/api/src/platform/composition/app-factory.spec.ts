import { DEFAULT_ABUSE_LIMITS, DEFAULT_TIME_ON_ITEM_INTERVAL_CAP_MS } from '../config/config.js';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import type { Pool } from 'pg';
import { MissingAuthorizationPolicyError } from '../../contexts/content/application/handler-registry.js';
import { ContentModule } from '../../contexts/content/api/content.module.js';
import { policy } from '../../contexts/content/application/authorization.js';
import { GENERATION_REGISTRY } from '../../contexts/generation/api/generation.controller.js';
import { GenerationModule } from '../../contexts/generation/api/generation.module.js';
import { HandlerRegistry, MissingAuthorizationPolicyError as GenerationPolicyMissing } from '../../contexts/generation/application/handler-registry.js';
import { InvalidPrecheckConfigurationError } from '../../contexts/generation/application/prechecks/index.js';
import { policy as generationPolicy } from '../../contexts/generation/application/authorization.js';
import { GENERATION_POLICIES } from '../../contexts/generation/application/policies.js';
import { checkBoundaries } from '../../fitness/boundary-rules.js';
import { createApplication, type CreateApplicationOverrides } from './app-factory.js';
import type { AppConfig } from '../config/config.js';
import { anEnvelope } from '../../testing/analytics-fixtures.js';
import { serveOnLoopback } from '../../testing/loopback.js';

const API_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * Unit-speed: every assertion here runs against `createApplication` without
 * a listening socket, and without a real database connection — `pg.Pool`
 * never dials out at construction, only on the first query, and nothing here
 * issues one.
 */
const CONFIG: AppConfig = {
  databaseUrl: 'postgres://postgres@127.0.0.1:5433/questionbank_test',
  port: 3000,
  nodeEnv: 'test',
  authSigningKey: 'a'.repeat(32),
  auditAnchorKey: 'b'.repeat(32),
  auditAddressKey: 'address-key-'.repeat(4),
  reviewWarnAfterHours: 48,
  reviewEscalateAfterHours: 72,
  reviewLeaseHours: 4,
  reviewSampleRate: 0.05,
  timeOnItemIntervalCapMs: DEFAULT_TIME_ON_ITEM_INTERVAL_CAP_MS,
  maxSessionsPerUser: 5,
  ...DEFAULT_ABUSE_LIMITS,
  backgroundJobsEnabled: false,
  authIssuer: 'questionbank',
  authTokenTtlSeconds: 3600,
  mediaStorageRoot: './var/media-test',
  mediaFilesystemInProduction: false,
  mailToFiles: false,
  logLevel: 'info',
};

/** A `Pool` that is never queried in this file — only ever passed around and instrumented. */
function fakePool(): Pool {
  return { query: async () => ({ rows: [] }) } as unknown as Pool;
}

let app: INestApplication | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('createApplication — unit speed', () => {
  it('builds the application from real registers and fake platform adapters, no socket required', async () => {
    app = await createApplication(CONFIG, { pool: fakePool() });
    expect(app).toBeDefined();
    expect(typeof app.listen).toBe('function');
  });

  it('passes no overrides on the production path', async () => {
    // The production path is `main.ts` calling `createApplication(config)`
    // with no second argument. This proves that call succeeds on its own —
    // every default resolves without a caller supplying anything.
    app = await createApplication(CONFIG);
    expect(app).toBeDefined();
  });

  it('writes the analytics events it admits to a directory beside the media store when it is not under test, and to memory when it is', async () => {
    const root = mkdtempSync(join(tmpdir(), 'qb-analytics-'));
    try {
      const principals = { resolve: () => ({ kind: 'human', id: 'learner-1', roleContext: ['learner'] }) } as never;
      app = await createApplication({ ...CONFIG, nodeEnv: 'development', mediaStorageRoot: join(root, 'media') }, { pool: fakePool(), principals });
      await serveOnLoopback(app);
      const event = anEnvelope();
      const response = await request(app.getHttpServer()).post('/v1/analytics/events').send({ events: [event] });
      expect(response.status).toBe(202);
      const [day] = readdirSync(join(root, 'analytics'));
      expect(JSON.parse(readFileSync(join(root, 'analytics', day!, 'events.ndjson'), 'utf8').trim()).event_id).toBe(event.event_id);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('starts in production when the deployment says the filesystem may hold media, and refuses to when it does not (D124)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'qb-production-'));
    try {
      const principals = { resolve: () => ({ kind: 'human', id: 'learner-1', roleContext: ['learner'] }) } as never;
      await expect(createApplication({ ...CONFIG, nodeEnv: 'production', mediaStorageRoot: join(root, 'media') }, { pool: fakePool(), principals })).rejects.toThrow(/MEDIA_FILESYSTEM_IN_PRODUCTION/u);
      app = await createApplication({ ...CONFIG, nodeEnv: 'production', mediaFilesystemInProduction: true, mediaStorageRoot: join(root, 'media') }, { pool: fakePool(), principals });
      await serveOnLoopback(app);
      expect((await request(app.getHttpServer()).get('/healthz')).status).toBe(200);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('closes the pool it built itself when app.close() is called — the production path only', async () => {
    const built = await createApplication(CONFIG);
    await expect(built.close()).resolves.toBeUndefined();
    app = undefined;
  });

  it('rejects a planted policy-less handler across the composed set, naming the handler', async () => {
    const policyLessHandler = {
      name: 'PlantedPolicyLessHandler',
      policy: policy('PlantedPolicyLessHandler', []),
      async handle() {
        return { ok: true as const, value: undefined };
      },
    };

    const overrides: CreateApplicationOverrides = {
      pool: fakePool(),
      contentRegister: () =>
        ContentModule.register({
          handlers: [policyLessHandler] as never,
          principals: { resolve: () => null },
        }),
    };

    await expect(createApplication(CONFIG, overrides)).rejects.toThrow(MissingAuthorizationPolicyError);
    await expect(createApplication(CONFIG, overrides)).rejects.toThrow(/PlantedPolicyLessHandler/u);
  });

  it('composes generation: its registry resolves every handler the context declares, on the production path', async () => {
    app = await createApplication(CONFIG, { pool: fakePool() });
    const registry = app.get<HandlerRegistry>(GENERATION_REGISTRY, { strict: false });
    expect([...registry.names].sort()).toEqual(GENERATION_POLICIES.map((entry) => entry.name).sort());
    expect(registry.names).toHaveLength(11);
  });

  it('rejects a planted policy-less generation handler across the composed set, naming the handler', async () => {
    const policyLessHandler = {
      name: 'PlantedPolicyLessGenerationHandler',
      policy: generationPolicy('PlantedPolicyLessGenerationHandler', []),
      async handle() {
        return { ok: true as const, value: undefined };
      },
    };
    const overrides: CreateApplicationOverrides = {
      pool: fakePool(),
      generationRegister: () => GenerationModule.register({ registry: HandlerRegistry.of([policyLessHandler] as never), principals: { resolve: () => null } }),
    };

    await expect(createApplication(CONFIG, overrides)).rejects.toThrow(GenerationPolicyMissing);
    await expect(createApplication(CONFIG, overrides)).rejects.toThrow(/PlantedPolicyLessGenerationHandler/u);
  });

  it('refuses to boot on a pre-check configuration that cannot be right, rather than composing a battery that fails at its first check', async () => {
    const broken = { ambiguity_clarity: { modelVersionId: 'not-a-uuid', promptVersionId: 'nor-this' } };
    await expect(createApplication({ ...CONFIG, generationPrecheckConfig: broken }, { pool: fakePool() })).rejects.toThrow(InvalidPrecheckConfigurationError);
  });

  it('refuses to boot in production with the filesystem media store — closes the M0-10 integration criterion', async () => {
    await expect(
      createApplication({ ...CONFIG, nodeEnv: 'production' }, { pool: fakePool() }),
    ).rejects.toThrow(/production/iu);
  });
});

describe('F1 extended to platform/ (DEC-M0-5 condition 2, M0-12)', () => {
  it('finds no violation in the real platform/ tree', () => {
    const violations = checkBoundaries(API_ROOT, { include: ['src/platform'] }).filter(
      (violation) => violation.rule === 'F1_CONTEXT_BOUNDARY',
    );
    expect(violations).toEqual([]);
  });

  it('the scan is not vacuous — platform/ actually has files in it', () => {
    // Guards against the check above passing only because it scanned nothing
    // (DEC-M0-1's standing instruction against a vacuous green).
    expect(readdirSync(resolve(API_ROOT, 'src/platform')).length).toBeGreaterThan(0);
  });

  it('fires on a planted deep import of contexts/content/infrastructure/item.repository.js', () => {
    const violations = checkBoundaries(API_ROOT, {
      include: ['src/fitness-fixtures/as-platform-composition'],
      excludePatterns: [],
    }).filter((violation) => violation.rule === 'F1_CONTEXT_BOUNDARY');

    expect(violations).toHaveLength(1);
    expect(violations[0]?.file).toContain('planted-platform-boundary-violation.ts');
    expect(violations[0]?.message).toContain('public/ barrel');
  });
});
