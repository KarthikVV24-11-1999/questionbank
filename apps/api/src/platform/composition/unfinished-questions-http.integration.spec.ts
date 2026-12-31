import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issue } from '../auth/token.js';
import { createRecordingTelemetry } from '../observability/recording-telemetry.js';
import { createApplication } from './app-factory.js';
import { COMPOSED_CONFIG } from '../../testing/composed-generation.js';
import { connectTestDatabase, type TestDatabase } from '../../testing/database.js';
import { uuidFactory } from '../../testing/generation-context.js';
import { serveOnLoopback } from '../../testing/loopback.js';
import { tokenPrincipals } from '../../testing/service-tokens.js';

/** A half-written question, kept and read back through the composed application: by its author, by nobody else, and gone when it is thrown away. */
let database: TestDatabase;
let app: INestApplication;

beforeAll(async () => {
  database = await connectTestDatabase();
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
  app = await createApplication(COMPOSED_CONFIG, { pool: database.pool, principals: tokenPrincipals(COMPOSED_CONFIG), telemetry: createRecordingTelemetry(), clock: { now: () => new Date('2026-11-04T09:00:00.000Z') }, identifiers: uuidFactory });
  await serveOnLoopback(app);
});
afterAll(async () => {
  await app.close();
  await database.revertMigrations();
  await database.close();
});

const bearer = (sub: string, role: string): string => {
  const now = Math.floor(Date.now() / 1000);
  return `Bearer ${issue({ sub, kind: 'human', roles: [role], iat: now, exp: now + 3600, iss: COMPOSED_CONFIG.authIssuer, jti: randomUUID() }, { signingKey: COMPOSED_CONFIG.authSigningKey, issuer: COMPOSED_CONFIG.authIssuer })}`;
};
const http = () => request(app.getHttpServer());
const PATH = '/v1/authoring/unfinished-questions';
const half = (stem: string) => ({ draft: { topicId: randomUUID(), taxonomyVersionId: randomUUID(), stem } });

describe('a half-written question', () => {
  it('is kept, mended in place and listed for its author, and thrown away when asked', async () => {
    const teacher = bearer(randomUUID(), 'author');
    const id = randomUUID();
    await http().put(`${PATH}/${id}`).set('Authorization', teacher).send(half('Half')).expect(204);
    await http().put(`${PATH}/${id}`).set('Authorization', teacher).send(half('Half, and more')).expect(204);
    const listed = await http().get(PATH).set('Authorization', teacher).expect(200);
    const questions = (listed.body.data ?? listed.body).questions;
    expect(questions.map((one: { unfinishedId: string; draft: { stem: string } }) => [one.unfinishedId, one.draft.stem])).toEqual([[id, 'Half, and more']]);
    await http().delete(`${PATH}/${id}`).set('Authorization', teacher).expect(204);
    const after = await http().get(PATH).set('Authorization', teacher).expect(200);
    expect((after.body.data ?? after.body).questions).toEqual([]);
  });

  it('is nobody else\'s: another teacher sees nothing, cannot write over it and cannot throw it away', async () => {
    const teacher = bearer(randomUUID(), 'author');
    const other = bearer(randomUUID(), 'author');
    const id = randomUUID();
    await http().put(`${PATH}/${id}`).set('Authorization', teacher).send(half('Mine')).expect(204);
    expect(((await http().get(PATH).set('Authorization', other).expect(200)).body.questions)).toEqual([]);
    await http().put(`${PATH}/${id}`).set('Authorization', other).send(half('Theirs')).expect(404);
    await http().delete(`${PATH}/${id}`).set('Authorization', other).expect(204);
    expect((await http().get(PATH).set('Authorization', teacher).expect(200)).body.questions[0].draft.stem).toBe('Mine');
  });

  it('that is a change to a question already kept says which question', async () => {
    const teacher = bearer(randomUUID(), 'author');
    const [id, itemId] = [randomUUID(), randomUUID()];
    await http().put(`${PATH}/${id}`).set('Authorization', teacher).send({ itemId, ...half('A change') }).expect(204);
    expect((await http().get(PATH).set('Authorization', teacher).expect(200)).body.questions[0]).toMatchObject({ unfinishedId: id, itemId });
  });

  it('needs a topic, and somebody who writes questions', async () => {
    const teacher = bearer(randomUUID(), 'author');
    await http().put(`${PATH}/${randomUUID()}`).set('Authorization', teacher).send({ draft: { topicId: '', taxonomyVersionId: '', stem: 'No topic' } }).expect(400);
    await http().put(`${PATH}/${randomUUID()}`).set('Authorization', bearer(randomUUID(), 'learner')).send(half('A student')).expect(403);
    const student = bearer(randomUUID(), 'learner');
    await http().get(PATH).set('Authorization', student).expect(403);
    await http().delete(`${PATH}/${randomUUID()}`).set('Authorization', student).expect(403);
  });
});
