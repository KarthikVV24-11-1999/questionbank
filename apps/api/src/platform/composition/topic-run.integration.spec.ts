import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProposalRequest, ProposalResponse } from '../../contexts/generation/application/ports.js';
import type { PrecheckConfig } from '../../contexts/generation/application/prechecks/judge.js';
import { applicationError } from '../../contexts/generation/application/authorization.js';
import { CATALOGUE, PROPOSAL_ENTRY } from '../../contexts/generation/infrastructure/provider/catalogue.js';
import { RecordedProvider } from '../../contexts/generation/infrastructure/provider/recorded-provider.js';
import { err, ok } from '../../contexts/generation/domain/result.js';
import { composeGeneration, COMPOSED_CONFIG, type ComposedGeneration } from '../../testing/composed-generation.js';
import { connectTestDatabase, type TestDatabase } from '../../testing/database.js';
import { ensureVersions, versionId } from '../../testing/generation-fixtures.js';
import { aTaxonomy } from '../../testing/published-taxonomy.js';
import { serveOnLoopback } from '../../testing/loopback.js';
import { ROLES } from '../auth/roles.js';
import { issue } from '../auth/token.js';
import { BACKGROUND, type Background } from './background.js';

/**
 * A Publisher asks for questions on a topic and they end up in a reviewer's queue: the routes, the background job, the real checks, content's and curriculum's own
 * handlers and a real database. The model is the recordings: proposals are handed out in order, and every judgement is the recorded one for what it was shown.
 */
const RECORDINGS = resolve(dirname(fileURLToPath(import.meta.url)), '../../contexts/generation/infrastructure/provider/recordings');
const proposalIn = (name: string) => (JSON.parse(readFileSync(join(RECORDINGS, name), 'utf8')) as { response: ProposalResponse }).response;
const RAMP = proposalIn('kinematics-ramp.json');
const LENS = proposalIn('optics-lens.json');
const TAG = (RAMP.body['taxonomyTags'] as { conceptIdentityId: string; taxonomyVersionId: string }[])[0]!;
const ASKED = { taxonomyVersionId: TAG.taxonomyVersionId, conceptIdentityId: TAG.conceptIdentityId, itemType: 'SINGLE_CORRECT_MCQ', difficulty: 'moderate' };

const CONFIG: PrecheckConfig = {
  answer_verification: { modelVersionId: versionId('model', 5), promptVersionId: versionId('prompt', 20) },
  item_solution_key_consistency: { modelVersionId: versionId('model', 5), promptVersionId: versionId('prompt', 21) },
  distractor_validity: { modelVersionId: versionId('model', 5), promptVersionId: versionId('prompt', 22) },
  ambiguity_clarity: { modelVersionId: versionId('model', 5), promptVersionId: versionId('prompt', 23) },
  safety_appropriateness: { modelVersionId: versionId('model', 5), promptVersionId: versionId('prompt', 24) },
  syllabus_scope: { modelVersionId: versionId('model', 5), promptVersionId: versionId('prompt', 25) },
};

const recordings = RecordedProvider.fromDirectory(RECORDINGS);
const asked: ProposalRequest[] = [];
const toPropose: ProposalResponse[] = [];
let busy = false;
const provider = {
  async propose(proposal: ProposalRequest) {
    asked.push(proposal);
    if (busy) return err(applicationError('Unavailable', 'PROVIDER_BUSY', 'the model is busy'));
    const next = toPropose.shift();
    return next === undefined ? err(applicationError('RuleViolation', 'PROVIDER_REFUSED', 'the model would not write this')) : ok(next);
  },
  judge: recordings.judge.bind(recordings),
};

let now = new Date('2026-10-16T09:30:00.000Z');
const clock = { now: () => now };
const later = (minutes: number) => (now = new Date(now.getTime() + minutes * 60_000));

let database: TestDatabase;
let composed: ComposedGeneration;

const person = (roles: string[]) => {
  const iat = Math.floor(Date.now() / 1000);
  const token = issue({ sub: randomUUID(), kind: 'human', roles, iat, exp: iat + 3600, iss: COMPOSED_CONFIG.authIssuer, jti: randomUUID() }, { signingKey: COMPOSED_CONFIG.authSigningKey, issuer: COMPOSED_CONFIG.authIssuer });
  return `Bearer ${token}`;
};
const publisher = person([ROLES.contentOps]);
const reviewer = person([ROLES.reviewer, 'subject:physics']);

const http = () => request(composed.app.getHttpServer());
const get = (path: string, as = publisher) => http().get(`/v1/authoring/${path}`).set('Authorization', as);
const post = (path: string, body: object, as = publisher) => http().post(`/v1/authoring/${path}`).set('Authorization', as).send(body);
const setLimit = (dollars: number) => http().put('/v1/authoring/generation/limit').set('Authorization', publisher).send({ dollars });

/** One turn of the background jobs, a little after the last. */
const work = async () => {
  later(1);
  const report = await composed.app.get<Background>(BACKGROUND).scheduler.tick(now);
  expect(report.jobs.filter((job) => job.outcome === 'failed')).toEqual([]);
};

async function ask(count: number): Promise<string> {
  const response = await post('generation-requests', { ...ASKED, count });
  expect(response.status, JSON.stringify(response.body)).toBe(202);
  return response.body.runId as string;
}
const runOf = async (runId: string) => (await get(`generation-runs/${runId}`)).body as { status: string; reason?: string; waiting: number; topic: string; questions: { candidateId: string; standing: string; checks: { check: string; outcome: string; blocking: boolean }[]; rejectionReason?: string; contentItemId?: string }[] };

beforeAll(async () => {
  database = await connectTestDatabase();
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
  for (const entry of CATALOGUE) await ensureVersions(database.pool, entry);
  await aTaxonomy(database, { versionId: TAG.taxonomyVersionId, conceptIdentityId: TAG.conceptIdentityId, displayName: 'Kinematics', under: 'Physics', publish: true });
  composed = await composeGeneration(database, { provider, precheckConfig: CONFIG, clock, identifiers: { next: () => randomUUID() }, budgetCeilingTokens: null });
  await serveOnLoopback(composed.app);
});

afterAll(async () => {
  await composed.close();
  await database.revertMigrations();
  await database.close();
});

describe('a month with no limit, and one too small for what is asked', () => {
  it('opens switched on, with nothing spent and no limit', async () => {
    const response = await get('generation');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ switchedOn: true, evaluated: true, month: '2026-10', usedDollars: 0, heldDollars: 0 });
    expect(response.body).not.toHaveProperty('limitDollars');
  });

  it('refuses a run while there is no limit, and one that would pass it, writing no run', async () => {
    expect((await post('generation-requests', { ...ASKED, count: 2 })).status).toBe(412);
    expect((await setLimit(1)).body).toEqual({ limitDollars: 1 });
    const refused = await post('generation-requests', { ...ASKED, count: 2 });
    expect(refused.status).toBe(412);
    expect(refused.body.reason).toBe('RUN_EXCEEDS_BUDGET');
    expect((await database.pool.query('SELECT 1 FROM ai.generation_run')).rowCount).toBe(0);
  });
});

describe('from a topic to the review queue', () => {
  let runId: string;
  let waiting: string;
  let itemId: string;

  it('admits the run, holding what it is expected to cost, and shows it as being worked on', async () => {
    expect((await setLimit(100)).status).toBe(200);
    toPropose.push(RAMP, LENS);
    runId = await ask(2);
    expect(asked).toEqual([]);
    expect((await get('generation-runs')).body.runs).toMatchObject([{ runId, topic: 'Kinematics', count: 2, status: 'working', waiting: 0 }]);
    const month = (await get('generation')).body as { limitDollars: number; heldDollars: number };
    expect(month.limitDollars).toBe(100);
    expect(month.heldDollars).toBeGreaterThan(0);
  });

  it('proposes each question from the same material, with the thinking varied and what is already written set aside', async () => {
    await work();
    expect(asked).toHaveLength(2);
    expect(asked[0]!.pin.modelVersionId).toBe(PROPOSAL_ENTRY.modelVersionId);
    expect(asked[0]!.grounding).toEqual(asked[1]!.grounding);
    expect(asked[0]!.grounding[0]!.text).toContain('Physics > Kinematics');
    expect(asked[0]!.task).toMatchObject({ subject: 'physics', thinking: 'recall' });
    expect(asked[0]!.task).not.toHaveProperty('alreadyWritten');
    expect(asked[1]!.task).toMatchObject({ thinking: 'application', alreadyWritten: [RAMP.body['stem']] });
  });

  it('leaves the one that passed waiting and the one that failed a check stopped, and gives back what it held', async () => {
    const run = await runOf(runId);
    expect(run).toMatchObject({ status: 'ready', waiting: 1, topic: 'Kinematics' });
    expect(run.questions.map((question) => question.standing).sort()).toEqual(['stopped', 'waiting']);
    const stopped = run.questions.find((question) => question.standing === 'stopped')!;
    expect(stopped.checks.some((check) => check.blocking && check.outcome === 'fail')).toBe(true);
    waiting = run.questions.find((question) => question.standing === 'waiting')!.candidateId;
    const month = (await get('generation')).body as { usedDollars: number; heldDollars: number };
    expect(month.usedDollars).toBeGreaterThan(0);
    expect(month.heldDollars).toBe(0);
  });

  it('does not work a finished run again', async () => {
    await work();
    expect(asked).toHaveLength(2);
  });

  it('sends an accepted question to review, where a reviewer claims it and sees that a model wrote it', async () => {
    const accepted = await post(`generation-candidates/${waiting}/acceptance`, {});
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    itemId = accepted.body.contentItemId as string;
    expect((await runOf(runId)).questions.find((question) => question.candidateId === waiting)).toMatchObject({ standing: 'accepted', contentItemId: itemId });

    const claimed = await post('review/assignments', { subject: 'physics' }, reviewer);
    expect(claimed.status, JSON.stringify(claimed.body)).toBe(201);
    const version = await database.pool.query('SELECT item_id FROM content.item_version WHERE item_version_id = $1', [claimed.body.itemVersionId]);
    expect(version.rows).toEqual([{ item_id: itemId }]);
    const provenance = await database.pool.query('SELECT model_version_id, prompt_version_id, generation_run_id FROM content.item_provenance WHERE item_version_id = $1', [claimed.body.itemVersionId]);
    expect(provenance.rows).toEqual([{ model_version_id: PROPOSAL_ENTRY.modelVersionId, prompt_version_id: PROPOSAL_ENTRY.promptVersionId, generation_run_id: runId }]);

    const origin = await get(`generated-questions/${itemId}`, reviewer);
    expect(origin.status).toBe(200);
    expect(origin.body.writtenBy).toMatchObject({ modelVersionId: PROPOSAL_ENTRY.modelVersionId, promptVersionId: PROPOSAL_ENTRY.promptVersionId, runId });
    expect(origin.body.writtenBy.checks).toHaveLength(11);
    expect((await get(`generated-questions/${randomUUID()}`, reviewer)).body).toEqual({});
  });

  it('shows a run to the Publisher alone, and answers one that does not exist as not found', async () => {
    expect((await get(`generation-runs/${runId}`, reviewer)).status).toBe(403);
    expect((await get('generation', reviewer)).status).toBe(403);
    expect((await get(`generation-runs/${randomUUID()}`)).status).toBe(404);
  });

  it('tells the next run on the topic why a question was turned down', async () => {
    toPropose.push(RAMP);
    const second = await ask(1);
    await work();
    const candidate = (await runOf(second)).questions[0]!;
    expect((await post(`generation-candidates/${candidate.candidateId}/rejection`, { reason: 'Too close to one we already ask.' })).status).toBe(200);
    expect((await runOf(second)).questions[0]).toMatchObject({ standing: 'rejected', rejectionReason: 'Too close to one we already ask.' });

    toPropose.push(RAMP);
    asked.length = 0;
    await ask(1);
    await work();
    expect(asked[0]!.grounding.at(-1)!.text).toContain('- Too close to one we already ask.');
    expect(asked[0]!.grounding.at(-1)!.text).toContain('Do not produce these');
  });
});

describe('when the model cannot be reached or will not write', () => {
  it('keeps the run working while the model is busy, and fails it in words after three tries', async () => {
    busy = true;
    asked.length = 0;
    const runId = await ask(2);
    await work();
    expect((await runOf(runId)).status).toBe('working');
    // not before it is due again
    await work();
    expect(asked).toHaveLength(1);
    later(5);
    await work();
    later(5);
    await work();
    expect(asked).toHaveLength(3);
    expect(await runOf(runId)).toMatchObject({ status: 'failed', reason: 'the model is busy' });
    busy = false;
  });

  it('fails a run no question came of, with the reason, without trying again', async () => {
    asked.length = 0;
    const runId = await ask(2);
    await work();
    expect(await runOf(runId)).toMatchObject({ status: 'failed', reason: 'the model would not write this', questions: [] });
    expect(asked).toHaveLength(2);
  });

  it('finishes with what it has when only some questions could be written, saying why', async () => {
    toPropose.push(RAMP);
    const runId = await ask(2);
    await work();
    expect(await runOf(runId)).toMatchObject({ status: 'ready', reason: 'the model would not write this' });
  });

  it('is worked by one instance at a time, and taken over once it has gone quiet', async () => {
    const { PostgresRunBoard } = await import('../../contexts/generation/infrastructure/run-board.repository.js');
    const board = new PostgresRunBoard(database.pool, []);
    toPropose.push(RAMP);
    const runId = await ask(1);
    const lease = 30 * 60_000;
    expect(await board.claim(now, lease)).toEqual({ runId, attempt: 1 });
    expect(await board.claim(now, lease)).toBeUndefined();
    later(31);
    expect(await board.claim(now, lease)).toEqual({ runId, attempt: 2 });
    later(31);
    await work();
    expect((await runOf(runId)).status).toBe('ready');
  });
});
