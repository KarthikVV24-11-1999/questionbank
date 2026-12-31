import { CHEMISTRY_IN_USE, MATH_IN_USE } from '@questionbank/content-renderer/testing/equations-in-use';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DuplicateCandidatesResultSchema, ReviewAssignmentSchema, AuthoringItemSchema, AuthoringMyQuestionsPageSchema, AuthoringSolutionForQuestionSchema, AuthoringSolutionSchema } from '@questionbank/contracts/content-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run as bootstrapAdmin } from '../../bootstrap-admin.js';
import { MemoryMail } from '../../contexts/identity/infrastructure/mail-adapters.js';
import { TEST_SIGNING_SEED } from '../../testing/assessment-fakes.js';
import { COMPOSED_CONFIG } from '../../testing/composed-generation.js';
import { DATABASE_URL, connectTestDatabase, type TestDatabase } from '../../testing/database.js';
import { uuidFactory } from '../../testing/generation-context.js';
import { serveOnLoopback } from '../../testing/loopback.js';
import { seedPublishedProfile, type PublishedProfile } from '../../testing/published-profile.js';
import { seedPublishedSyllabus, type PublishedSyllabus } from '../../testing/published-syllabus.js';
import { unlimited } from '../../testing/rate-limits.js';
import { createRecordingTelemetry } from '../observability/recording-telemetry.js';
import { createApplication } from './app-factory.js';

/**
 * One question, from a teacher to a student, through the product's own front door and nothing else: people register and sign in, an administrator gives them roles and subjects through the
 * administrator's routes, an author writes a question and its solution and sends it, a reviewer opens and approves it, a person with Content Operations publishes it with the password typed
 * again, and a student is given it, checks their answer and reads the explanation.
 *
 * Nothing is built by hand: no principal, no helper that publishes, and no SQL once the first administrator exists. The syllabus the question is tagged to is seeded first, because a
 * syllabus is what a deployment starts with, not what a teacher writes.
 */
const PASSWORD = 'correct horse battery staple';
const CONFIG = { ...COMPOSED_CONFIG, formPackageSigningKey: TEST_SIGNING_SEED };

let database: TestDatabase;
let app: INestApplication;
let syllabus: PublishedSyllabus;
let profile: PublishedProfile;
const mail = new MemoryMail();

beforeAll(async () => {
  database = await connectTestDatabase();
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
  profile = await seedPublishedProfile(database);
  syllabus = await seedPublishedSyllabus(database, { examCode: `FIRST_${randomUUID().slice(0, 8).toUpperCase().replaceAll('-', '')}`, academicYear: '2026' });
  app = await createApplication(CONFIG, { pool: database.pool, telemetry: createRecordingTelemetry(), clock: { now: () => new Date() }, identifiers: uuidFactory, mail, limiter: unlimited });
  await serveOnLoopback(app);
});
afterAll(async () => {
  await app.close();
  await database.pool.query('TRUNCATE assessment.exposure_ledger_entry, assessment.slot_check, assessment.response_event, assessment.attempt_slot, assessment.attempt CASCADE');
  await database.revertMigrations();
  await database.close();
});

const http = () => request(app.getHttpServer());
const codeIn = (to: string): string => /code is (\S+)\./u.exec(mail.sent.filter((message) => message.purpose === 'email_verification' && message.to === to).at(-1)!.body)![1]!;

interface Person {
  readonly email: string;
  readonly userId: string;
  readonly auth: string;
}
const authOf = (who: Person) => ({ Authorization: who.auth });

/** Registers, verifies the address from the mail that was sent, and signs in: what any person does. */
async function signUp(name: string): Promise<Person> {
  const email = `${name}-${randomUUID().slice(0, 8)}@example.com`;
  expect((await http().post('/v1/identity/register').send({ email, password: PASSWORD })).status).toBe(202);
  expect((await http().post('/v1/identity/email/verify').send({ token: codeIn(email) })).status).toBe(200);
  const login = await http().post('/v1/identity/login').send({ email, password: PASSWORD });
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return { email, userId: login.body.userId as string, auth: `Bearer ${login.body.sessionToken as string}` };
}

const typeThePasswordAgain = async (who: Person) => expect((await http().post('/v1/identity/step-up').set(authOf(who)).send({ password: PASSWORD })).status).toBe(200);
const give = (admin: Person, to: Person, role: string) => http().post('/v1/identity/roles/assign').set(authOf(admin)).send({ email: to.email, role });
const giveSubject = (admin: Person, to: Person, subject: string) => http().post('/v1/identity/subjects/assign').set(authOf(admin)).send({ email: to.email, subject });

const paragraph = (value: string) => ({ schemaVersion: 1, blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value, marks: [] }] }] });
const QUESTION = {
  itemType: 'SINGLE_CORRECT_MCQ',
  content: {
    stem: paragraph('A block slides down a frictionless ramp. What is its acceleration?'),
    responseSpec: {
      itemType: 'SINGLE_CORRECT_MCQ',
      options: ['g', 'g sin θ', 'g cos θ', 'zero'].map((text, index) => ({ optionId: 'abcd'[index]!, ordinal: index + 1, body: paragraph(text) })),
      correctOptionId: 'b',
    },
    taxonomyTags: [{ conceptIdentityId: '', taxonomyVersionId: '', weight: 1, isPrimary: true }],
    difficultyEstimate: 'moderate',
    provenance: { sourceType: 'original' },
    licensing: { status: 'owned' },
  },
};
const SOLUTION_TEXT = 'Resolve the weight along the ramp: only the component g sin θ accelerates the block.';

interface Staff {
  readonly admin: Person;
  readonly author: Person;
  readonly reviewer: Person;
  readonly chemist: Person;
  readonly operator: Person;
  readonly student: Person;
}

/** The first administrator is made by the command a deployer runs; everyone after that is given what they have through the administrator's routes. */
let everyone: Promise<Staff> | undefined;
const staffed = (): Promise<Staff> => (everyone ??= bringTogether());
async function bringTogether(): Promise<Staff> {
  const [admin, author, reviewer, chemist, operator, student] = await Promise.all(['admin', 'author', 'reviewer', 'chemist', 'operator', 'student'].map(signUp)) as [Person, Person, Person, Person, Person, Person];
  const lines: string[] = [];
  const code = await bootstrapAdmin([admin.email], () => ({ ok: true as const, value: { databaseUrl: DATABASE_URL } }), (line) => void lines.push(line));
  expect([code, lines.join('')]).toEqual([0, `${admin.email} is now an administrator`]);

  await typeThePasswordAgain(admin);
  for (const [who, role] of [[author, 'author'], [reviewer, 'reviewer'], [chemist, 'reviewer'], [operator, 'content_ops']] as const) {
    const given = await give(admin, who, role);
    expect(given.status, JSON.stringify(given.body)).toBe(200);
  }
  expect((await giveSubject(admin, author, 'physics')).status).toBe(200);
  expect((await giveSubject(admin, reviewer, 'physics')).status).toBe(200);
  expect((await giveSubject(admin, chemist, 'chemistry')).status).toBe(200);
  return { admin, author, reviewer, chemist, operator, student };
}

const sendIt = (staff: Staff, itemId: string, by: Person = staff.author) => http().post(`/v1/authoring/questions/${itemId}/review-submission`).set(authOf(by)).send();

async function writeAndSend(staff: Staff, options: { key?: string; send?: boolean; by?: Person; subject?: string } = {}): Promise<{ itemId: string; itemVersionId: string; solutionId: string; sent: Awaited<ReturnType<typeof sendIt>> | undefined }> {
  const tags = [{ conceptIdentityId: syllabus.concepts.mechanics, taxonomyVersionId: syllabus.taxonomyVersionId, weight: 1, isPrimary: true }];
  const by = options.by ?? staff.author;
  const created = await http().post('/v1/authoring/items').set(authOf(by)).send({ ...QUESTION, content: { ...QUESTION.content, taxonomyTags: tags, responseSpec: { ...QUESTION.content.responseSpec, correctOptionId: options.key ?? 'b' } } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const itemId = created.body.itemId as string;
  const itemVersionId = created.body.versions[0].versionId as string;
  const solution = await http()
    .post('/v1/authoring/solutions')
    .set(authOf(by))
    .send({
      itemId,
      targetItemVersionId: itemVersionId,
      subject: options.subject ?? 'physics',
      content: { finalAnswerAssertion: { kind: 'OPTION', optionId: 'b' }, steps: [{ ordinal: 1, body: paragraph(SOLUTION_TEXT), conceptRefs: [] }] },
    });
  expect(solution.status, JSON.stringify(solution.body)).toBe(201);
  if (options.send === false) return { itemId, itemVersionId, solutionId: solution.body.solutionId as string, sent: undefined };
  const sent = await sendIt(staff, itemId, by);
  return { itemId, itemVersionId, solutionId: solution.body.solutionId as string, sent };
}

describe('one question, from a teacher to a student', () => {
  it('is written, reviewed, published and answered through the product\'s own routes, by people who were given only what an administrator gave them', async () => {
    const staff = await staffed();

    // each person is told what they are: roles by themselves, subjects by themselves
    const me = await http().get('/v1/identity/me').set(authOf(staff.author));
    expect(me.body).toMatchObject({ userId: staff.author.userId, roles: expect.arrayContaining(['author']), subjects: ['physics'] });

    // the author may read the taxonomy to tag the question with, in their own right
    expect((await http().get(`/v1/taxonomy-versions/${syllabus.taxonomyVersionId}`).set(authOf(staff.author))).status).toBe(200);

    const { itemId, itemVersionId } = await writeAndSend(staff);

    // the author finds it again in every state, with no comment yet
    const mine = await http().get(`/v1/authoring/questions?authorId=${staff.author.userId}`).set(authOf(staff.author));
    expect(mine.status).toBe(200);
    expect(mine.body.questions.map((entry: { question: { itemId: string; lifecycleState: string } }) => [entry.question.itemId, entry.question.lifecycleState])).toEqual([[itemId, 'in_review']]);

    // a reviewer in the subject opens the question, its findings and its solution
    expect((await http().get(`/v1/authoring/items/${itemId}/versions/${itemVersionId}`).set(authOf(staff.reviewer))).status).toBe(200);
    expect((await http().get(`/v1/authoring/items/${itemId}/validation-findings`).set(authOf(staff.reviewer))).status).toBe(200);
    const solution = await http().get(`/v1/authoring/items/${itemId}/versions/${itemVersionId}/solution`).set(authOf(staff.reviewer));
    expect(solution.status).toBe(200);
    expect(JSON.stringify(solution.body)).toContain(SOLUTION_TEXT);

    // a reviewer in another subject does not, and the author can approve nothing of their own by either route
    expect((await http().get(`/v1/authoring/items/${itemId}/versions/${itemVersionId}`).set(authOf(staff.chemist))).status).toBe(403);
    expect((await http().get(`/v1/authoring/items/${itemId}/versions/${itemVersionId}/solution`).set(authOf(staff.chemist))).status).toBe(403);

    const approved = await http().post(`/v1/authoring/questions/${itemId}/review-decisions`).set(authOf(staff.reviewer)).send({ itemVersionId, outcome: 'approve', candidatesShownIds: [] });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.lifecycleState).toBe('approved');

    // Content Operations sees it waiting, and publishes it only after typing the password again
    const waiting = await http().get('/v1/authoring/questions/approved').set(authOf(staff.operator));
    expect(waiting.body.questions.map((question: { itemId: string }) => question.itemId)).toContain(itemId);
    const publication = () => http().post(`/v1/authoring/questions/${itemId}/publication`).set(authOf(staff.operator)).send({ itemVersionId });
    const unconfirmed = await publication();
    expect(unconfirmed.status).toBe(403);
    expect(unconfirmed.body.detail).toContain('requires step-up authorization');
    await typeThePasswordAgain(staff.operator);
    const published = await publication();
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    expect(published.body.lifecycleState).toBe('published');

    // a student is given the question, checks their answer, and reads the explanation
    const exam = await http().patch('/v1/learning/profile').set(authOf(staff.student)).send({ examCode: syllabus.examCode, targetYear: syllabus.academicYear, currentClass: 'class_12' });
    expect(exam.status, JSON.stringify(exam.body)).toBe(200);
    const attempt = await http()
      .post('/v1/assessment/practice-attempts')
      .set(authOf(staff.student))
      .set('Idempotency-Key', randomUUID())
      .send({ examProfileVersionId: profile.profileVersionId, selectionStrategy: 'filtered', scopeFilter: {}, difficultyBand: 'moderate', count: 1 });
    expect(attempt.status, JSON.stringify(attempt.body)).toBe(201);
    const attemptId = attempt.body.attempt.attemptId as string;
    const served = await http().get(`/v1/assessment/practice-attempts/${attemptId}/package`).set(authOf(staff.student)).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });
    expect(served.status).toBe(200);
    const text = (served.body as Buffer).toString('utf8');
    const slots = (JSON.parse(text) as { slots: Array<{ slotId: string; itemVersionId: string }> }).slots;
    expect(slots).toHaveLength(1);
    expect(slots[0]!.itemVersionId).toBe(itemVersionId);
    expect(text).not.toContain(SOLUTION_TEXT);
    expect(text).not.toContain('correctOptionId');

    expect((await http().post(`/v1/assessment/attempts/${attemptId}/start`).set(authOf(staff.student))).status).toBe(200);
    const slotId = slots[0]!.slotId;
    const events = [['visit', undefined], ['select', 'b'], ['leave', undefined]].map(([kind, answer], index) => ({
      eventId: randomUUID(), attemptId, slot: slotId, sequence: index + 1, monotonicMs: (index + 1) * 3_000, kind, ...(answer === undefined ? {} : { answer }),
    }));
    expect((await http().post(`/v1/assessment/attempts/${attemptId}/events`).set(authOf(staff.student)).send({ deviceRef: 'phone', events })).status).toBe(200);
    const checked = await http().post(`/v1/assessment/attempts/${attemptId}/slots/${slotId}/check`).set(authOf(staff.student));
    expect([checked.status, checked.body.outcome]).toEqual([200, 'correct']);

    const explanation = await http().get(`/v1/solutions/${itemVersionId}?depth=full`).set(authOf(staff.student));
    expect(explanation.status, JSON.stringify(explanation.body)).toBe(200);
    expect(JSON.stringify(explanation.body)).toContain(SOLUTION_TEXT);
  });

  it('refuses the author every way of approving their own question, and shows the reviewer no question of another subject', async () => {
    const staff = await staffed();
    const { itemId, itemVersionId } = await writeAndSend(staff);
    await typeThePasswordAgain(staff.admin);
    // the author is also made a reviewer in their subject, so only the rule against self-review stands between them and the approval
    expect((await give(staff.admin, staff.author, 'reviewer')).status).toBe(200);
    const body = { itemVersionId, outcome: 'approve', candidatesShownIds: [] };
    const together = await http().post(`/v1/authoring/questions/${itemId}/review-decisions`).set(authOf(staff.author)).send(body);
    const separately = await http().post(`/v1/authoring/items/${itemId}/review-decisions`).set(authOf(staff.author)).send(body);
    expect(together.status).toBe(422);
    expect(together.body.detail).toMatch(/self-review/u);
    expect(separately.status).toBeGreaterThanOrEqual(400);
    expect(separately.status).toBeLessThan(500);

    const stillInReview = await http().get(`/v1/authoring/items/${itemId}`).set(authOf(staff.author));
    expect(stillInReview.body.lifecycleState).toBe('in_review');
    expect((await http().post(`/v1/authoring/questions/${itemId}/review-decisions`).set(authOf(staff.chemist)).send(body)).status).toBe(403);
    expect((await http().get('/v1/authoring/questions/approved').set(authOf(staff.operator))).body.questions.map((question: { itemId: string }) => question.itemId)).not.toContain(itemId);
  });

  it('lets a teacher who is not also a student list the exams and the syllabus versions, which writing and uploading both ask for', async () => {
    const { admin } = await staffed();
    await typeThePasswordAgain(admin);
    for (const role of ['author', 'reviewer']) {
      const teacher = await signUp(`only-${role}`);
      expect((await give(admin, teacher, role)).status).toBe(200);
      const taken = await http().post('/v1/identity/roles/remove').set(authOf(admin)).send({ email: teacher.email, role: 'learner' });
      expect(taken.status, JSON.stringify(taken.body)).toBe(200);
      expect((await http().get('/v1/identity/me').set(authOf(teacher))).body.roles).toEqual([role]);
      expect((await http().get('/v1/exams').set(authOf(teacher))).status).toBe(200);
      expect((await http().get('/v1/taxonomy-versions?examFamily=JEE').set(authOf(teacher))).status).toBe(200);
    }
  });

  it('refuses a student every route of authoring, and publication to anyone but a person who typed the password again', async () => {
    const staff = await staffed();
    const { itemId, itemVersionId } = await writeAndSend(staff);
    const routes: Array<[string, string, object?]> = [
      ['post', '/v1/authoring/items', QUESTION],
      ['get', `/v1/authoring/items/${itemId}`],
      ['get', `/v1/authoring/items/${itemId}/versions/${itemVersionId}`],
      ['get', `/v1/authoring/items/${itemId}/versions/${itemVersionId}/solution`],
      ['get', `/v1/authoring/items/${itemId}/validation-findings`],
      ['get', `/v1/authoring/drafts?authorId=${staff.student.userId}`],
      ['get', `/v1/authoring/questions?authorId=${staff.student.userId}`],
      ['get', '/v1/authoring/questions/approved'],
      ['post', '/v1/authoring/solutions', { itemId, targetItemVersionId: itemVersionId, subject: 'physics', content: { finalAnswerAssertion: { kind: 'OPTION', optionId: 'b' }, steps: [{ ordinal: 1, body: paragraph('x'), conceptRefs: [] }] } }],
      ['post', `/v1/authoring/questions/${itemId}/review-submission`],
      ['post', `/v1/authoring/questions/${itemId}/review-decisions`, { itemVersionId, outcome: 'approve', candidatesShownIds: [] }],
      ['post', `/v1/authoring/questions/${itemId}/publication`, { itemVersionId }],
      ['post', `/v1/authoring/items/${itemId}/publication`, { itemVersionId }],
    ];
    for (const [method, path, body] of routes) {
      const call = method === 'get' ? http().get(path) : http().post(path).send(body ?? {});
      const refused = await call.set(authOf(staff.student));
      expect(refused.status, `${method} ${path}`).toBe(403);
    }
    // an author, even with the password typed again, does not publish; and Content Operations in a session that has not typed it does not either
    await typeThePasswordAgain(staff.author);
    expect((await http().post(`/v1/authoring/questions/${itemId}/publication`).set(authOf(staff.author)).send({ itemVersionId })).status).toBe(403);
    const fresh = await http().post('/v1/identity/login').send({ email: staff.operator.email, password: PASSWORD });
    const unconfirmed = await http().post(`/v1/authoring/questions/${itemId}/publication`).set({ Authorization: `Bearer ${fresh.body.sessionToken as string}` }).send({ itemVersionId });
    expect(unconfirmed.status).toBe(403);
    expect(unconfirmed.body.detail).toContain('requires step-up authorization');
  });
});

describe('what a real review needs and the first walk found missing', () => {
  const solutionBody = (optionId: string) => ({ subject: 'physics', content: { finalAnswerAssertion: { kind: 'OPTION', optionId }, steps: [{ ordinal: 1, body: paragraph('Resolve the weight along the ramp.'), conceptRefs: [] }] }, idempotencyKey: randomUUID() });
  const stateOf = async (staff: Staff, itemId: string, itemVersionId: string) => ({
    question: (await http().get(`/v1/authoring/items/${itemId}`).set(authOf(staff.author))).body.lifecycleState as string,
    solution: (await http().get(`/v1/authoring/items/${itemId}/versions/${itemVersionId}/solution`).set(authOf(staff.author))).body.lifecycleState as string,
  });

  it('lets an author take a question back with its solution, mend both, and send it again', async () => {
    const staff = await staffed();
    const { itemId, itemVersionId, solutionId } = await writeAndSend(staff);
    expect(await stateOf(staff, itemId, itemVersionId)).toEqual({ question: 'in_review', solution: 'in_review' });

    const withdrawn = await http().delete(`/v1/authoring/items/${itemId}/review-submission`).set(authOf(staff.author)).send();
    expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(200);
    expect(await stateOf(staff, itemId, itemVersionId)).toEqual({ question: 'draft', solution: 'draft' });

    const mended = await http().patch(`/v1/authoring/solutions/${solutionId}`).set(authOf(staff.author)).send(solutionBody('b'));
    expect(mended.status, JSON.stringify(mended.body)).toBe(200);
    const again = await sendIt(staff, itemId);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await stateOf(staff, itemId, itemVersionId)).toEqual({ question: 'in_review', solution: 'in_review' });
  });

  it('gives a reviewer who asks again the question they already hold, and says nothing waits only when nothing does', async () => {
    const staff = await staffed();
    const lone = await signUp('lone-reviewer');
    await typeThePasswordAgain(staff.admin);
    expect((await give(staff.admin, lone, 'reviewer')).status).toBe(200);
    expect((await giveSubject(staff.admin, lone, 'mathematics')).status).toBe(200);
    const nothing = await http().post('/v1/authoring/review/assignments').set(authOf(lone)).send({ subject: 'mathematics' });
    expect(nothing.status).toBe(404);

    const { itemVersionId } = await writeAndSend(staff);
    const claim = () => http().post('/v1/authoring/review/assignments').set(authOf(staff.reviewer)).send({ subject: 'physics' });
    const first = await claim();
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const second = await claim();
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(second.body.assignmentId).toBe(first.body.assignmentId);
    expect(first.body.itemVersionId === itemVersionId || typeof first.body.itemVersionId === 'string').toBe(true);
  });

  it('refuses a question whose answer was changed away from its solution\'s, when it is sent, and says which', async () => {
    const staff = await staffed();
    const { itemId, itemVersionId, solutionId } = await writeAndSend(staff, { send: false });
    const tags = [{ conceptIdentityId: syllabus.concepts.mechanics, taxonomyVersionId: syllabus.taxonomyVersionId, weight: 1, isPrimary: true }];
    const changed = await http()
      .patch(`/v1/authoring/items/${itemId}`)
      .set(authOf(staff.author))
      .send({ content: { ...QUESTION.content, taxonomyTags: tags, responseSpec: { ...QUESTION.content.responseSpec, correctOptionId: 'c' } }, idempotencyKey: randomUUID() });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);

    const sent = await sendIt(staff, itemId);
    expect(sent.status).toBe(400);
    expect(sent.body.detail).toBe('The solution gives a different final answer from the one marked correct. Change one so that they agree.');
    expect(await stateOf(staff, itemId, itemVersionId)).toEqual({ question: 'draft', solution: 'draft' });

    const mended = await http().patch(`/v1/authoring/solutions/${solutionId}`).set(authOf(staff.author)).send(solutionBody('c'));
    expect(mended.status, JSON.stringify(mended.body)).toBe(200);
    expect((await sendIt(staff, itemId)).status).toBe(200);
  });

  it('refuses to send a question whose equation cannot be drawn, in the question, an option or the solution, and says which', async () => {
    const staff = await staffed();
    const { itemId } = await writeAndSend(staff, { send: false });
    const tags = [{ conceptIdentityId: syllabus.concepts.mechanics, taxonomyVersionId: syllabus.taxonomyVersionId, weight: 1, isPrimary: true }];
    const broken = { schemaVersion: 1, blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value: 'Find ', marks: [] }, { kind: 'MATH_INLINE', latex: '\\frac{1}{', textAlternative: 'one over' }] }] };
    const mend = (stem: unknown) => http().patch(`/v1/authoring/items/${itemId}`).set(authOf(staff.author)).send({ content: { ...QUESTION.content, stem, taxonomyTags: tags }, idempotencyKey: randomUUID() });
    expect((await mend(broken)).status).toBe(200);
    const refused = await sendIt(staff, itemId);
    expect([refused.status, refused.body.reason, refused.body.location]).toEqual([400, 'EQUATION_UNREADABLE', 'stem']);
    expect((await mend(paragraph('Fine now.'))).status).toBe(200);
    expect((await sendIt(staff, itemId)).status).toBe(200);
  });

  it('accepts every equation JEE and NEET papers use, and refuses one it does not know, by name', async () => {
    const staff = await staffed();
    const { itemId } = await writeAndSend(staff, { send: false });
    const tags = [{ conceptIdentityId: syllabus.concepts.mechanics, taxonomyVersionId: syllabus.taxonomyVersionId, weight: 1, isPrimary: true }];
    const mend = (stem: unknown) => http().patch(`/v1/authoring/items/${itemId}`).set(authOf(staff.author)).send({ content: { ...QUESTION.content, stem, taxonomyTags: tags }, idempotencyKey: randomUUID() });
    const inlines = [
      ...MATH_IN_USE.map((latex) => ({ kind: 'MATH_BLOCK', latex, textAlternative: 'an equation' })),
      ...CHEMISTRY_IN_USE.map((notation) => ({ kind: 'CHEM_BLOCK', notation, textAlternative: 'a formula' })),
    ];
    expect((await mend({ schemaVersion: 1, blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value: 'Read these.', marks: [] }] }, ...inlines] })).status).toBe(200);
    const sent = await sendIt(staff, itemId);
    expect([sent.status, sent.body.reason]).toEqual([200, undefined]);

    const other = await writeAndSend(staff, { send: false });
    const unknown = (stem: unknown) => http().patch(`/v1/authoring/items/${other.itemId}`).set(authOf(staff.author)).send({ content: { ...QUESTION.content, stem, taxonomyTags: tags }, idempotencyKey: randomUUID() });
    expect((await unknown({ schemaVersion: 1, blocks: [{ kind: 'MATH_BLOCK', latex: '\\foo + 1', textAlternative: 'foo' }] })).status).toBe(200);
    const refused = await sendIt(staff, other.itemId);
    expect([refused.status, refused.body.reason]).toEqual([400, 'EQUATION_UNREADABLE']);
  });

  it('holds the older decision route to a reviewer\'s subject too', async () => {
    const staff = await staffed();
    const { itemId, itemVersionId } = await writeAndSend(staff);
    const body = { itemVersionId, outcome: 'approve', candidatesShownIds: [] };
    const subjectless = await signUp('subjectless');
    await typeThePasswordAgain(staff.admin);
    expect((await give(staff.admin, subjectless, 'reviewer')).status).toBe(200);
    expect((await http().post(`/v1/authoring/items/${itemId}/review-decisions`).set(authOf(subjectless)).send(body)).status).toBe(403);
    expect((await http().post(`/v1/authoring/items/${itemId}/review-decisions`).set(authOf(staff.chemist)).send(body)).status).toBe(403);
    expect((await http().post(`/v1/authoring/items/${itemId}/review-decisions`).set(authOf(staff.reviewer)).send(body)).status).toBe(200);
  });
});

describe('an approved question that cannot be published has a way back', () => {
  it('can be sent back to its author by Content Operations, and not by a reviewer or the author, and then comes back to the author with the comment', async () => {
    const staff = await staffed();
    const written = await writeAndSend(staff);
    expect((await http().post(`/v1/authoring/questions/${written.itemId}/review-decisions`).set(authOf(staff.reviewer)).send({ itemVersionId: written.itemVersionId, outcome: 'approve', candidatesShownIds: [] })).status).toBe(200);
    const listed = await http().get('/v1/authoring/questions/approved').set(authOf(staff.operator));
    expect(listed.body.questions.map((one: { itemId: string }) => one.itemId)).toContain(written.itemId);

    const body = { itemVersionId: written.itemVersionId, outcome: 'request_changes', reasonCode: 'KEY_WRONG', justification: 'Look at the key again.', candidatesShownIds: [] };
    const seen: unknown[] = [];
    for (const who of [staff.reviewer, staff.author]) { const r = await http().post(`/v1/authoring/questions/${written.itemId}/review-decisions`).set(authOf(who)).send(body); seen.push([r.status]); }
    // refused to both: the author by role or, when an earlier test has made them a reviewer too, by the rule against reviewing one's own question
    expect(seen.map((one) => (one as number[])[0]! >= 400)).toEqual([true, true]);
    // a reviewer of the subject may read an approved question (it can be offered to them as a likely copy of another), and still may not decide on it
    expect((await http().get(`/v1/authoring/items/${written.itemId}/versions/${written.itemVersionId}`).set(authOf(staff.reviewer))).status).toBe(200);
    expect((await http().post(`/v1/authoring/questions/${written.itemId}/review-decisions`).set(authOf(staff.operator)).send(body)).status).toBe(200);

    const mine = await http().get(`/v1/authoring/questions?authorId=${staff.author.userId}`).set(authOf(staff.author));
    const entry = mine.body.questions.find((one: { question: { itemId: string } }) => one.question.itemId === written.itemId);
    expect([entry.question.lifecycleState, entry.latestComment.justification]).toEqual(['changes_requested', 'Look at the key again.']);
    const after = await http().get('/v1/authoring/questions/approved').set(authOf(staff.operator));
    expect(after.body.questions.map((one: { itemId: string }) => one.itemId)).not.toContain(written.itemId);
  });
});

describe('a decision ends the claim on the question it decides', () => {
  /** Its own subject, so nothing another test left waiting can be what the reviewer is handed. */
  async function aSubjectOfItsOwn(staff: Staff): Promise<{ author: Person; reviewer: Person }> {
    const [author, reviewer] = await Promise.all([signUp('maths-author'), signUp('maths-reviewer')]);
    await typeThePasswordAgain(staff.admin);
    for (const [who, role] of [[author, 'author'], [reviewer, 'reviewer']] as const) expect((await give(staff.admin, who, role)).status).toBe(200);
    for (const who of [author, reviewer]) expect((await giveSubject(staff.admin, who, 'mathematics')).status).toBe(200);
    return { author, reviewer };
  }
  const claim = (who: Person) => http().post('/v1/authoring/review/assignments').set(authOf(who)).send({ subject: 'mathematics' });
  const approve = (who: Person, itemId: string, itemVersionId: string) => http().post(`/v1/authoring/questions/${itemId}/review-decisions`).set(authOf(who)).send({ itemVersionId, outcome: 'approve', candidatesShownIds: [] });

  it('does not give a reviewer back a question they approved without naming their claim, while another waits', async () => {
    const staff = await staffed();
    const { author, reviewer } = await aSubjectOfItsOwn(staff);
    const first = await writeAndSend(staff, { by: author, subject: 'mathematics' });
    expect(first.sent?.status, JSON.stringify(first.sent?.body)).toBe(200);
    const held = await claim(reviewer);
    expect([held.status, held.body.itemVersionId]).toEqual([201, first.itemVersionId]);

    expect((await approve(reviewer, first.itemId, first.itemVersionId)).status).toBe(200);
    const second = await writeAndSend(staff, { by: author, subject: 'mathematics' });
    expect(second.sent?.status).toBe(200);

    const next = await claim(reviewer);
    expect([next.status, next.body.itemVersionId]).toEqual([201, second.itemVersionId]);
  });

  it('does the same when Content Operations decides a question that a reviewer holds', async () => {
    const staff = await staffed();
    const { author, reviewer } = await aSubjectOfItsOwn(staff);
    const first = await writeAndSend(staff, { by: author, subject: 'mathematics' });
    expect((await claim(reviewer)).body.itemVersionId).toBe(first.itemVersionId);

    await typeThePasswordAgain(staff.admin);
    expect((await give(staff.admin, staff.operator, 'content_ops')).status).toBe(200);
    const decided = await approve(staff.operator, first.itemId, first.itemVersionId);
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);

    const nothing = await claim(reviewer);
    expect(nothing.status).toBe(404);
    const second = await writeAndSend(staff, { by: author, subject: 'mathematics' });
    expect((await claim(reviewer)).body.itemVersionId).toBe(second.itemVersionId);
  });
});

describe('what the server sends of a question is what the contract says it sends', () => {
  it('reads a real question, as it is made, mended, sent and listed, and its solution, through the contract', async () => {
    const staff = await staffed();
    const { itemId, itemVersionId } = await writeAndSend(staff, { send: false });
    const read = (path: string) => http().get(path).set(authOf(staff.author));
    const item = (body: unknown) => AuthoringItemSchema.parse(body);

    const created = await http().post('/v1/authoring/items').set(authOf(staff.author)).send({ ...QUESTION, content: { ...QUESTION.content, taxonomyTags: [{ conceptIdentityId: syllabus.concepts.mechanics, taxonomyVersionId: syllabus.taxonomyVersionId, weight: 1, isPrimary: true }] } });
    expect(created.status).toBe(201);
    item(created.body);
    expect(JSON.stringify(created.body)).not.toContain('roleContext');

    const mended = await http().patch(`/v1/authoring/items/${itemId}`).set(authOf(staff.author)).send({ content: { ...QUESTION.content, taxonomyTags: [{ conceptIdentityId: syllabus.concepts.mechanics, taxonomyVersionId: syllabus.taxonomyVersionId, weight: 1, isPrimary: true }] }, idempotencyKey: randomUUID() });
    expect(mended.status, JSON.stringify(mended.body)).toBe(200);
    item(mended.body);

    item((await read(`/v1/authoring/items/${itemId}`)).body);
    AuthoringSolutionForQuestionSchema.parse((await read(`/v1/authoring/items/${itemId}/versions/${itemVersionId}/solution`)).body);
    const sent = await sendIt(staff, itemId);
    item(sent.body);
    AuthoringMyQuestionsPageSchema.parse((await read(`/v1/authoring/questions?authorId=${staff.author.userId}`)).body);
    const solved = await http().post('/v1/authoring/solutions').set(authOf(staff.author)).send({ itemId: created.body.itemId, targetItemVersionId: created.body.versions[0].versionId, subject: 'physics', content: { finalAnswerAssertion: { kind: 'OPTION', optionId: 'b' }, steps: [{ ordinal: 1, body: paragraph(SOLUTION_TEXT), conceptRefs: [] }] } });
    expect(solved.status).toBe(201);
    AuthoringSolutionSchema.parse(solved.body);
  });

  it('sends a reviewer a claim, its duplicate check and its release the way the contract names them, with no role set', async () => {
    const staff = await staffed();
    await writeAndSend(staff, { subject: 'physics' });
    const claim = await http().post('/v1/authoring/review/assignments').set(authOf(staff.reviewer)).send({ subject: 'physics' });
    expect(claim.status, JSON.stringify(claim.body)).toBe(201);
    const held = ReviewAssignmentSchema.parse(claim.body);
    expect(held.reviewerId).toBe(staff.reviewer.userId);
    expect(JSON.stringify(claim.body)).not.toContain('roleContext');
    const again = await http().post('/v1/authoring/review/assignments').set(authOf(staff.reviewer)).send({ subject: 'physics' });
    expect(ReviewAssignmentSchema.parse(again.body).assignmentId).toBe(held.assignmentId);
    const duplicates = await http().get(`/v1/authoring/review/item-versions/${held.itemVersionId}/duplicate-candidates`).set(authOf(staff.reviewer));
    expect(duplicates.status).toBe(200);
    DuplicateCandidatesResultSchema.parse(duplicates.body);
    const released = await http().post(`/v1/authoring/review/assignments/${held.assignmentId}/release`).set(authOf(staff.reviewer)).send({});
    expect(released.status, JSON.stringify(released.body)).toBe(200);
  });
});

describe('getting rid of a question', () => {
  const comment = (itemVersionId: string, outcome: 'request_changes' | 'reject') => ({ itemVersionId, outcome, reasonCode: outcome === 'reject' ? 'OUT_OF_SYLLABUS' : 'AMBIGUOUS_STEM', justification: 'Not as it is.', candidatesShownIds: [] });
  const listed = async (staff: Staff) => ((await http().get(`/v1/authoring/questions?authorId=${staff.author.userId}`).set(authOf(staff.author))).body.questions as Array<{ question: { itemId: string } }>).map((entry) => entry.question.itemId);

  it('deletes a draft, and one in review only once it has been taken back', async () => {
    const staff = await staffed();
    const { itemId } = await writeAndSend(staff);
    const remove = () => http().delete(`/v1/authoring/items/${itemId}`).set(authOf(staff.author)).send({ justification: 'The author deleted it.' });
    expect((await remove()).status).toBe(422);
    expect((await http().delete(`/v1/authoring/items/${itemId}/review-submission`).set(authOf(staff.author)).send()).status).toBe(200);
    expect((await remove()).status).toBe(204);
    expect(await listed(staff)).not.toContain(itemId);
    expect((await http().get(`/v1/authoring/items/${itemId}`).set(authOf(staff.author))).status).toBe(404);
  });

  it('takes a question that was not accepted off its author’s list without erasing it, and only for its author', async () => {
    const staff = await staffed();
    const { itemId, itemVersionId } = await writeAndSend(staff);
    const removal = (who: Person) => http().post(`/v1/authoring/questions/${itemId}/removal`).set(authOf(who)).send();
    expect((await removal(staff.author)).status).toBe(412);
    expect((await http().post(`/v1/authoring/questions/${itemId}/review-decisions`).set(authOf(staff.reviewer)).send(comment(itemVersionId, 'reject'))).status).toBe(200);
    expect(await listed(staff)).toContain(itemId);
    expect((await removal(staff.student)).status).toBe(403);
    expect((await removal(staff.author)).status).toBe(204);
    expect(await listed(staff)).not.toContain(itemId);
    // hidden, not erased
    expect((await http().get(`/v1/authoring/items/${itemId}`).set(authOf(staff.author))).body.lifecycleState).toBe('rejected');
    const kept = await database.pool.query('SELECT deleted_at, author_removed_at IS NOT NULL AS removed FROM content.item WHERE item_id = $1', [itemId]);
    expect(kept.rows[0]).toEqual({ deleted_at: null, removed: true });
  });

  it('lets a publisher find a live question, stop it, show it again and retire it, typing the password each time it is asked', async () => {
    const staff = await staffed();
    const { itemId, itemVersionId } = await writeAndSend(staff);
    expect((await http().post(`/v1/authoring/questions/${itemId}/review-decisions`).set(authOf(staff.reviewer)).send({ itemVersionId, outcome: 'approve', candidatesShownIds: [] })).status).toBe(200);
    await typeThePasswordAgain(staff.operator);
    expect((await http().post(`/v1/authoring/questions/${itemId}/publication`).set(authOf(staff.operator)).send({ itemVersionId })).status).toBe(200);

    const live = (query: string, who: Person = staff.operator) => http().get(`/v1/authoring/questions/live${query}`).set(authOf(who));
    const found = await live('?q=frictionless%20ramp');
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body.questions.map((question: { itemId: string }) => question.itemId)).toContain(itemId);
    expect(found.body.total).toBeGreaterThan(0);
    // what is typed is looked for as it stands: a percent sign is not "anything"
    expect((await live('?q=%25')).body).toMatchObject({ questions: [], total: 0 });
    expect((await live(`?offset=${found.body.total}`)).body.questions).toEqual([]);
    // narrowed by subject and by the topics of a chapter
    const tagged = (found.body.questions.find((question: { itemId: string }) => question.itemId === itemId) as { authoringSubject: string; versions: { taxonomyTags: { conceptIdentityId: string }[] }[] });
    const topic = tagged.versions.at(-1)!.taxonomyTags[0]!.conceptIdentityId;
    const ids = async (query: string) => ((await live(query)).body.questions as { itemId: string }[]).map((question) => question.itemId);
    expect(await ids(`?subject=${tagged.authoringSubject}&topics=${topic},00000000-0000-4000-8000-000000000001`)).toContain(itemId);
    expect(await ids('?topics=00000000-0000-4000-8000-000000000001')).toEqual([]);
    expect(await ids(`?subject=${tagged.authoringSubject === 'biology' ? 'physics' : 'biology'}`)).not.toContain(itemId);
    expect((await live('?topics=not-a-topic')).status).toBe(400);
    expect((await live('', staff.author)).status).toBe(403);

    const fresh = await http().post('/v1/identity/login').send({ email: staff.operator.email, password: PASSWORD });
    const stop = (auth: string) => http().post(`/v1/authoring/items/${itemId}/suspension`).set({ Authorization: auth }).send({ justification: 'The key is wrong.' });
    const unconfirmed = await stop(`Bearer ${fresh.body.sessionToken as string}`);
    expect([unconfirmed.status, unconfirmed.body.detail]).toEqual([403, expect.stringContaining('requires step-up authorization')]);
    expect((await stop(staff.author.auth)).status).toBe(403);
    expect((await stop(staff.operator.auth)).body.lifecycleState).toBe('suspended');
    const stopped = (await live('?q=frictionless')).body.questions.find((question: { itemId: string }) => question.itemId === itemId);
    expect(stopped.lifecycleState).toBe('suspended');

    const again = await http().post(`/v1/authoring/items/${itemId}/reinstatement`).set(authOf(staff.operator)).send({ justification: 'The report was mistaken.' });
    expect([again.status, again.body.lifecycleState]).toEqual([200, 'published']);
    const retired = await http().post(`/v1/authoring/items/${itemId}/retirement`).set(authOf(staff.operator)).send({ retirementReason: 'Replaced.' });
    expect([retired.status, retired.body.lifecycleState]).toEqual([200, 'retired']);
    expect((await live('?q=frictionless')).body.questions.map((question: { itemId: string }) => question.itemId)).not.toContain(itemId);
  });
});

describe('what waits for a reviewer', () => {
  it('is counted by subject before anything is pressed, leaves out their own questions, and a passed-over one is not handed back', async () => {
    const staff = await staffed();
    const reviewer = await signUp('counting-reviewer');
    await typeThePasswordAgain(staff.admin);
    for (const role of ['reviewer', 'author']) expect((await give(staff.admin, reviewer, role)).status).toBe(200);
    expect((await giveSubject(staff.admin, reviewer, 'physics')).status).toBe(200);
    // written while physics is their one subject, so it needs no naming; chemistry is given after
    const own = async () => {
      await writeAndSend(staff, { by: reviewer });
      expect((await giveSubject(staff.admin, reviewer, 'chemistry')).status).toBe(200);
    };
    const waiting = async () => {
      const answer = await http().get('/v1/authoring/review/waiting').set(authOf(reviewer));
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return answer.body as { total: number; subjects: Array<{ subject: string; waiting: number; held: boolean; oldestSince?: string }> };
    };
    // other tests leave questions in review: the count is read before and after
    await own();
    const before = await waiting();
    expect(before.subjects.map((one) => one.subject)).toEqual(['chemistry', 'physics']);
    const theirs = await writeAndSend(staff);
    const after = await waiting();
    expect(after.total).toBe(before.total + 1);
    expect(after.total).toBe(after.subjects.reduce((sum, one) => sum + one.waiting, 0));
    expect(after.subjects[1]).toMatchObject({ subject: 'physics', held: false, oldestSince: expect.any(String) });
    expect((await http().get('/v1/authoring/review/waiting').set(authOf(staff.student))).status).toBe(403);

    // the held one still counts as waiting for them, and is said to be held
    const claim = (skip?: string[]) => http().post('/v1/authoring/review/assignments').set(authOf(reviewer)).send({ subject: 'physics', ...(skip === undefined ? {} : { skip }) });
    const release = async (assignmentId: string) => expect((await http().post(`/v1/authoring/review/assignments/${assignmentId}/release`).set(authOf(reviewer)).send({})).status).toBe(200);
    const first = await claim();
    expect(first.status).toBe(201);
    const held = await waiting();
    expect([held.total, held.subjects[1]!.held]).toEqual([after.total, true]);

    // passed over: released, and the next claim is a different one, until there is none
    await release(first.body.assignmentId as string);
    const passed = [first.body.itemVersionId as string];
    for (let turn = 0; turn < after.total; turn += 1) {
      const next = await claim(passed);
      if (next.status === 404) break;
      expect(passed).not.toContain(next.body.itemVersionId);
      passed.push(next.body.itemVersionId as string);
      await release(next.body.assignmentId as string);
    }
    expect((await claim(passed)).status).toBe(404);
    expect(passed).toContain(theirs.itemVersionId);
  });
});
