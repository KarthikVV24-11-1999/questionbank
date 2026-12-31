import type { PrincipalRef } from '@questionbank/domain-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alwaysFingerprinted, originalProvenance, singleCorrectSpec, textBody } from '../../../testing/content-fixtures.js';
import { connectTestDatabase, type TestDatabase } from '../../../testing/database.js';
import { expectError, expectValue } from '../../../testing/expect-result.js';
import { breaking } from '../../../testing/failing-repository.js';
import { err, ok, type Result } from '../domain/result.js';
import type { Item } from '../domain/item.js';
import type { ItemVersion } from '../domain/item-version.js';
import type { Solution } from '../domain/solution.js';
import type { RepositoryError } from '../domain/repository-ports.js';
import { PostgresItemRepository } from '../infrastructure/item.repository.js';
import { PostgresReviewDecisionRepository } from '../infrastructure/review-decision.repository.js';
import { PostgresFingerprintRepository } from '../infrastructure/review/fingerprint.repository.js';
import { PostgresReviewAssignmentRepository } from '../infrastructure/review/review-assignment.repository.js';
import { PostgresSolutionRepository } from '../infrastructure/solution.repository.js';
import { PostgresTransactionRunner } from '../infrastructure/transaction-runner.js';
import { PostgresMediaAssetRepository } from '../infrastructure/media-asset.repository.js';
import { PostgresStimulusRepository } from '../infrastructure/stimulus.repository.js';
import type { ApplicationError } from './authorization.js';
import type { AuthoredItemContent } from './commands/authoring-commands.js';
import { CreateItemDraftHandler } from './handlers/authoring-handlers.js';
import { CreateSolutionDraftHandler } from './handlers/solution-handlers.js';
import { RecordItemReviewDecisionHandler, SubmitItemForReviewHandler, type LifecycleDependencies } from './handlers/lifecycle-handlers.js';
import { DecideOnQuestionHandler, PublishQuestionHandler, SubmitQuestionForReviewHandler } from './handlers/question-handlers.js';
import { GetSolutionForQuestionHandler, ListApprovedForPublicationHandler, ListMyQuestionsHandler } from './queries/question-queries.js';
import { InMemoryAuditRecorder, InMemoryIdempotencyStore, InMemoryMediaStore, type ApplicationContext, type Clock, type IdentifierFactory, type RenderValidator } from './ports.js';

/**
 * A question and its worked solution are submitted, decided and published as one thing, against a real database. Each refusal is held beside the success it departs from, and the
 * repositories that can fail are made to, so that a half-written question is shown to be impossible rather than assumed to be.
 */

let database: TestDatabase;
let items: PostgresItemRepository;
let solutions: PostgresSolutionRepository;
let reviews: PostgresReviewDecisionRepository;
let fingerprints: PostgresFingerprintRepository;

beforeAll(async () => {
  database = await connectTestDatabase();
  await database.revertMigrations().catch(() => undefined);
  await database.applyMigrations();
  items = new PostgresItemRepository(database.pool);
  solutions = new PostgresSolutionRepository(database.pool);
  reviews = new PostgresReviewDecisionRepository(database.pool);
  fingerprints = new PostgresFingerprintRepository(database.pool);
});
afterAll(async () => {
  await database.revertMigrations();
  await database.close();
});

let seed = 0;
const freshUuid = (): string => `00000000-0000-4000-d000-${(seed += 1).toString(16).padStart(12, '0')}`;

const principal = (roles: readonly string[], id = freshUuid()): PrincipalRef => ({ kind: 'human', id, roleContext: roles });
const author = principal(['author', 'subject:physics']);
const physicsReviewer = principal(['reviewer', 'subject:physics']);
const chemistryReviewer = principal(['reviewer', 'subject:chemistry']);
const operator = principal(['content_ops']);
const learner = principal(['learner']);
const as = (who: PrincipalRef, stepUp = false): ApplicationContext => ({ principal: who, correlationId: 'corr-q', ...(stepUp ? { stepUpSatisfied: true } : {}) });

const CONCEPT = freshUuid();
const TAXONOMY = freshUuid();
const NOW = new Date('2026-12-01T09:00:00.000Z');
const clock: Clock = { now: () => NOW };
const identifiers: IdentifierFactory = { next: () => freshUuid() };
const passingRenderer: RenderValidator = { async validate(version: ItemVersion) { return { itemVersionId: version.versionId, surfacesChecked: ['web', 'mobile', 'offline', 'print'], failures: [] }; } };
const failingRenderer: RenderValidator = {
  async validate(version: ItemVersion) {
    return { itemVersionId: version.versionId, surfacesChecked: ['web'], failures: [{ surface: 'web', reason: 'overflows' }] } as never;
  },
};

const down: RepositoryError = { kind: 'Conflict', code: 'PERSISTENCE_REJECTED', message: 'the store is down' } as RepositoryError;
const unavailable = <T>(): Promise<Result<T, RepositoryError>> => Promise.resolve(err(down));

function deps(over: Partial<LifecycleDependencies> = {}): LifecycleDependencies & { readonly audit: InMemoryAuditRecorder } {
  const audit = new InMemoryAuditRecorder();
  return {
    items,
    assets: new PostgresMediaAssetRepository(database.pool),
    store: new InMemoryMediaStore(),
    stimuli: new PostgresStimulusRepository(database.pool),
    solutions,
    reviews,
    fingerprints,
    renderer: passingRenderer,
    assignments: new PostgresReviewAssignmentRepository(database.pool),
    transactions: new PostgresTransactionRunner(database.pool),
    clock,
    identifiers,
    audit,
    ...over,
  } as LifecycleDependencies & { readonly audit: InMemoryAuditRecorder };
}
const authoringBench = () => ({ items, solutions, clock, identifiers, audit: new InMemoryAuditRecorder(), idempotency: new InMemoryIdempotencyStore() });

function content(over: Partial<AuthoredItemContent> = {}): AuthoredItemContent {
  return {
    stem: textBody('A block slides down a frictionless ramp. What is its acceleration?'),
    responseSpec: singleCorrectSpec(),
    taxonomyTags: [{ conceptIdentityId: CONCEPT, taxonomyVersionId: TAXONOMY, weight: 1, isPrimary: true }],
    difficultyEstimate: 'moderate',
    provenance: originalProvenance(),
    licensing: { status: 'owned' },
    ...over,
  };
}

async function written(options: { solution?: boolean; key?: string; asserts?: string; owner?: PrincipalRef } = {}): Promise<{ item: Item; solution?: Solution }> {
  const owner = options.owner ?? author;
  const item = expectValue(
    await new CreateItemDraftHandler(authoringBench()).handle(
      { itemType: 'SINGLE_CORRECT_MCQ', content: content(options.key === undefined ? {} : { responseSpec: singleCorrectSpec({ correctOptionId: options.key }) }) },
      as(owner),
    ),
  );
  if (options.solution === false) return { item };
  const solution = expectValue(
    await new CreateSolutionDraftHandler(authoringBench()).handle(
      {
        itemId: item.itemId,
        targetItemVersionId: item.versions[0]!.versionId,
        subject: 'physics',
        content: {
          finalAnswerAssertion: { kind: 'OPTION', optionId: options.asserts ?? options.key ?? 'b' },
          steps: [{ ordinal: 1, body: textBody('Resolve the weight along the incline.'), conceptRefs: [] }],
        },
      },
      as(owner),
    ),
  );
  return { item, solution };
}

const submit = (itemId: string, who = author, d = deps()) => new SubmitQuestionForReviewHandler(d).handle({ itemId }, as(who));
const decide = (item: Item, over: Record<string, unknown> = {}, who = physicsReviewer, d = deps()) =>
  new DecideOnQuestionHandler(d).handle({ itemId: item.itemId, itemVersionId: item.versions[0]!.versionId, outcome: 'approve', candidatesShownIds: [], ...over } as never, as(who));
const publish = (item: Item, who = operator, d = deps(), stepUp = true) =>
  new PublishQuestionHandler(d).handle({ itemId: item.itemId, itemVersionId: item.versions[0]!.versionId }, as(who, stepUp));

const reload = async (item: Item): Promise<Item> => expectValue(await items.findById(item.itemId));
const solutionOf = async (item: Item): Promise<Solution> => expectValue(await solutions.findForItemVersion(item.versions[0]!.versionId));
const codeOf = (result: Result<unknown, ApplicationError>): string => expectError(result).code;

async function inReview(): Promise<Item> {
  const { item } = await written();
  expectValue(await submit(item.itemId));
  return item;
}
async function approvedQuestion(): Promise<Item> {
  const item = await inReview();
  expectValue(await decide(item));
  return item;
}

describe('submitting a question puts it and its solution into review together, and fingerprints it', () => {
  it('moves both to in review and writes the fingerprint in the same transaction', async () => {
    const { item } = await written();
    const d = deps();
    expect(expectValue(await submit(item.itemId, author, d)).lifecycleState).toBe('in_review');
    expect((await solutionOf(item)).lifecycleState).toBe('in_review');
    expect(expectValue(await fingerprints.findByItemVersionId(item.versions[0]!.versionId))).toMatchObject({ itemId: item.itemId, subject: 'physics' });
    expect(d.audit.entries.map((entry) => entry.action)).toEqual(['SubmitQuestionForReview']);
  });

  it('leaves the question a draft, with no fingerprint, when the fingerprint cannot be written: nothing is half done', async () => {
    const { item } = await written();
    const refused = await submit(item.itemId, author, deps({ fingerprints: breaking(fingerprints, 'save', unavailable) }));
    expect(codeOf(refused)).toBe('PERSISTENCE_REJECTED');
    expect((await reload(item)).lifecycleState).toBe('draft');
    expect((await solutionOf(item)).lifecycleState).toBe('draft');
    expect(expectValue(await fingerprints.findByItemVersionId(item.versions[0]!.versionId))).toBeUndefined();
  });

  it('files a question whose item has no recorded subject under unclassified rather than refusing to fingerprint it', async () => {
    const { item } = await written();
    const { authoringSubject: _subject, ...withoutSubject } = item;
    const d = deps({ items: breaking(items, 'findById', async () => ok(withoutSubject as Item)) });
    expectValue(await submit(item.itemId, author, d));
    expect(expectValue(await fingerprints.findByItemVersionId(item.versions[0]!.versionId))).toMatchObject({ subject: 'unclassified' });
  });

  it('refuses a question without a solution, with the reason in words, and changes nothing', async () => {
    const { item } = await written({ solution: false });
    const refused = expectError(await submit(item.itemId));
    expect([refused.kind, refused.code]).toEqual(['Validation', 'SOLUTION_REQUIRED']);
    expect(refused.message).toBe('A question needs its worked solution before it goes for review.');
    expect((await reload(item)).lifecycleState).toBe('draft');
  });

  it('refuses a learner, another author, a question that does not exist, and a solution that cannot be read', async () => {
    const { item } = await written();
    expect(codeOf(await submit(item.itemId, learner))).toBe('NOT_PERMITTED');
    expect(codeOf(await submit(item.itemId, principal(['author', 'subject:physics'])))).toBe('NOT_THE_DRAFT_OWNER');
    expect(expectError(await submit(freshUuid())).kind).toBe('NotFound');
    expect(codeOf(await submit(item.itemId, author, deps({ solutions: breaking(solutions, 'findForItemVersion', unavailable) })))).toBe('PERSISTENCE_REJECTED');
    expect((await reload(item)).lifecycleState).toBe('draft');
  });

  it('refuses a question already in review, and a question whose solution has already gone', async () => {
    const { item } = await written();
    expectValue(await submit(item.itemId));
    expect(expectError(await submit(item.itemId)).kind).toBe('RuleViolation');

    const other = (await written()).item;
    const stale = await solutionOf(other);
    // the solution was already sent in by another route; the question was not
    const inReviewSolution: Solution = { ...stale, lifecycleState: 'in_review' };
    const refused = await submit(other.itemId, author, deps({ solutions: breaking(solutions, 'findForItemVersion', async () => ok(inReviewSolution)) }));
    expect(expectError(refused).kind).toBe('RuleViolation');
    expect((await reload(other)).lifecycleState).toBe('draft');
  });

  it('writes neither the question nor the fingerprint when the solution cannot be saved, and nothing when the question cannot', async () => {
    const first = (await written()).item;
    expect(codeOf(await submit(first.itemId, author, deps({ solutions: breaking(solutions, 'save', unavailable) })))).toBe('PERSISTENCE_REJECTED');
    expect((await reload(first)).lifecycleState).toBe('draft');
    expect(expectValue(await fingerprints.findByItemVersionId(first.versions[0]!.versionId))).toBeUndefined();

    const second = (await written()).item;
    expect(codeOf(await submit(second.itemId, author, deps({ items: breaking(items, 'save', unavailable) })))).toBe('PERSISTENCE_REJECTED');
    expect((await solutionOf(second)).lifecycleState).toBe('draft');
  });
});

describe('deciding on a question is one decision on the question and its solution', () => {
  it('approves both, records a decision against each version, and audits it once', async () => {
    const item = await inReview();
    const d = deps();
    expect(expectValue(await decide(item, {}, physicsReviewer, d)).lifecycleState).toBe('approved');
    expect((await solutionOf(item)).lifecycleState).toBe('approved');
    expect(expectValue(await reviews.findApprovalFor('item_version', item.versions[0]!.versionId)).reviewer.id).toBe(physicsReviewer.id);
    expect(expectValue(await reviews.findApprovalFor('solution_version', (await solutionOf(item)).versions[0]!.versionId)).reviewer.id).toBe(physicsReviewer.id);
    expect(d.audit.entries.map((entry) => entry.action)).toEqual(['DecideOnQuestion']);
  });

  it('can send both back with a reason the author reads, and the question is then the author\'s to change', async () => {
    const item = await inReview();
    expectValue(await decide(item, { outcome: 'request_changes', justification: 'The ramp has no angle.', reasonCode: 'FACTUALLY_INCORRECT' }));
    expect((await reload(item)).lifecycleState).toBe('changes_requested');
    expect((await solutionOf(item)).lifecycleState).toBe('changes_requested');
  });

  it('is open to a reviewer in the subject and to nobody else: a chemistry reviewer, the author, a learner and an unseen question are refused, and nothing moves', async () => {
    const item = await inReview();
    expect(codeOf(await decide(item, {}, chemistryReviewer))).toBe('NOT_THE_DRAFT_OWNER');
    expect(codeOf(await decide(item, {}, principal(['reviewer', 'subject:physics'], author.id)))).toBe('SELF_REVIEW_PROHIBITED');
    expect(codeOf(await decide(item, {}, learner))).toBe('NOT_PERMITTED');
    expect(expectError(await decide({ ...item, itemId: freshUuid() } as Item)).kind).toBe('NotFound');
    expect(expectError(await decide({ ...item, versions: [{ ...item.versions[0]!, versionId: freshUuid() }] } as Item)).code).toBe('VERSION_NOT_FOUND');
    expect((await reload(item)).lifecycleState).toBe('in_review');
    expect((await solutionOf(item)).lifecycleState).toBe('in_review');
  });

  it('refuses a reviewer who wrote the solution, though not the question, by this route as by any other', async () => {
    const item = await inReview();
    const solution = await solutionOf(item);
    const theirs = { ...solution, versions: [{ ...solution.versions[0]!, authoredBy: physicsReviewer }] } as Solution;
    const refused = await decide(item, {}, physicsReviewer, deps({ solutions: breaking(solutions, 'findForItemVersion', async () => ok(theirs)) }));
    expect(codeOf(refused)).toBe('REVIEWER_IS_AUTHOR');
    expect((await reload(item)).lifecycleState).toBe('in_review');
  });

  it('asks for what a decision needs: a reason when it is not an approval, and the candidates it was shown', async () => {
    const item = await inReview();
    expect(codeOf(await decide(item, { outcome: 'reject', justification: 'No.' }))).toBe('REASON_CODE_REQUIRED');
    expect(codeOf(await decide(item, { candidatesShownIds: undefined }))).toBe('CANDIDATES_SHOWN_REQUIRED');
    expect(codeOf(await decide(item, { outcome: 'request_changes', reasonCode: 'FACTUALLY_INCORRECT' }))).toBe('JUSTIFICATION_REQUIRED');
    expect((await reload(item)).lifecycleState).toBe('in_review');
  });

  it('will not approve a question whose solution gives another answer than the one marked correct, but may still ask for changes to it', async () => {
    const item = await inReview();
    const stored = await solutionOf(item);
    const other = { ...stored, versions: [{ ...stored.versions[0]!, finalAnswerAssertion: { kind: 'OPTION', optionId: 'c' } }] } as Solution;
    const d = deps({ solutions: breaking(solutions, 'findForItemVersion', async () => ok(other)) });
    const refused = expectError(await decide(item, {}, physicsReviewer, d));
    expect([refused.kind, refused.code]).toEqual(['Validation', 'SOLUTION_DISAGREES_WITH_KEY']);
    expect((await reload(item)).lifecycleState).toBe('in_review');
    expectValue(await decide(item, { outcome: 'request_changes', justification: 'The answer and the solution differ.', reasonCode: 'FACTUALLY_INCORRECT' }, physicsReviewer, d));
  });

  it('records which question a duplicate duplicates, and who edited the version when a reviewer had already', async () => {
    const original = await approvedQuestion();
    const item = await inReview();
    const stored = await reload(item);
    const edited = { ...stored, versions: [{ ...stored.versions[0]!, editedBy: operator }] } as Item;
    const d = deps({ items: breaking(items, 'findById', async () => ok(edited)) });
    expectValue(await decide(item, { outcome: 'reject', justification: 'Already in the bank.', reasonCode: 'DUPLICATE', duplicateOfItemId: original.itemId }, physicsReviewer, d));
    const recorded = expectValue(await reviews.findAllFor('item_version', item.versions[0]!.versionId));
    expect(recorded[0]).toMatchObject({ outcome: 'reject', reasonCode: 'DUPLICATE', duplicateOfItemId: original.itemId });
  });

  it('refuses to decide on a question that is not in review, though Content Operations may open it', async () => {
    const { item } = await written();
    expect(expectError(await decide(item, {}, operator)).kind).toBe('RuleViolation');
    expect((await solutionOf(item)).lifecycleState).toBe('draft');
  });

  it('refuses a decision whose second record cannot be made, because the decision on the solution is its own', async () => {
    const item = await inReview();
    let issued = 0;
    const ids: IdentifierFactory = { next: () => (++issued === 2 ? '' : freshUuid()) };
    expect(codeOf(await decide(item, {}, physicsReviewer, deps({ identifiers: ids })))).toBe('DECISION_ID_REQUIRED');
    expect((await reload(item)).lifecycleState).toBe('in_review');
  });

  it('refuses a question with no solution to decide on, and a solution that cannot be read', async () => {
    const { item } = await written({ solution: false });
    expectValue(await new SubmitItemForReviewHandler(deps()).handle({ itemId: item.itemId }, as(author)));
    const refused = expectError(await decide(item));
    expect([refused.kind, refused.code]).toEqual(['Validation', 'SOLUTION_REQUIRED']);

    const other = await inReview();
    expect(codeOf(await decide(other, {}, physicsReviewer, deps({ solutions: breaking(solutions, 'findForItemVersion', unavailable) })))).toBe('PERSISTENCE_REJECTED');
  });

  it('refuses to move a pair that cannot both move, before anything is written', async () => {
    const item = await inReview();
    const solution = await solutionOf(item);
    const draftSolution = { ...solution, lifecycleState: 'draft' } as Solution;
    const refused = await decide(item, {}, physicsReviewer, deps({ solutions: breaking(solutions, 'findForItemVersion', async () => ok(draftSolution)) }));
    expect(expectError(refused).kind).toBe('RuleViolation');
    expect(expectValue(await reviews.findAllFor('item_version', item.versions[0]!.versionId))).toEqual([]);
  });

  it('writes nothing when any of the four writes fails: not the decision, not the second decision, not the solution, not the question', async () => {
    const attempts: Array<[string, () => LifecycleDependencies]> = [
      ['first decision', () => deps({ reviews: breaking(reviews, 'record', unavailable, 1) })],
      ['second decision', () => deps({ reviews: breaking(reviews, 'record', unavailable, 2) })],
      ['solution', () => deps({ solutions: breaking(solutions, 'save', unavailable) })],
      ['question', () => deps({ items: breaking(items, 'save', unavailable) })],
    ];
    for (const [, build] of attempts) {
      const item = await inReview();
      expect(codeOf(await decide(item, {}, physicsReviewer, build() as never))).toBe('PERSISTENCE_REJECTED');
      expect((await reload(item)).lifecycleState).toBe('in_review');
      expect((await solutionOf(item)).lifecycleState).toBe('in_review');
      expect(expectValue(await reviews.findAllFor('item_version', item.versions[0]!.versionId))).toEqual([]);
    }
  });
});

describe('publishing a question publishes its solution with it, and only when the password was typed again', () => {
  it('makes both live in one step, with both events, and audits it', async () => {
    const item = await approvedQuestion();
    const d = deps();
    expect(expectValue(await publish(item, operator, d)).lifecycleState).toBe('published');
    expect((await solutionOf(item)).lifecycleState).toBe('published');
    expect(d.audit.entries.map((entry) => entry.action)).toEqual(['PublishQuestion']);
    const events = await database.pool.query(`SELECT event_type FROM platform.outbox_message WHERE aggregate_id = $1 OR aggregate_id = $2 ORDER BY event_type`, [item.itemId, (await solutionOf(item)).solutionId]);
    expect(events.rows.map((row: { event_type: string }) => row.event_type)).toEqual(expect.arrayContaining(['ItemPublished', 'SolutionPublished']));
  });

  it('is refused without the password step, to everyone but Content Operations, and for what does not exist', async () => {
    const item = await approvedQuestion();
    expect(codeOf(await publish(item, operator, deps(), false))).toBe('STEP_UP_REQUIRED');
    expect(codeOf(await publish(item, physicsReviewer))).toBe('NOT_PERMITTED');
    expect(codeOf(await publish(item, author))).toBe('NOT_PERMITTED');
    expect(expectError(await publish({ ...item, itemId: freshUuid() } as Item)).kind).toBe('NotFound');
    expect(expectError(await publish({ ...item, versions: [{ ...item.versions[0]!, versionId: freshUuid() }] } as Item)).code).toBe('VERSION_NOT_FOUND');
    expect((await reload(item)).lifecycleState).toBe('approved');
    expect((await solutionOf(item)).lifecycleState).toBe('approved');
  });

  it('is refused for a question that was never fingerprinted, and says so', async () => {
    const { item } = await written();
    expectValue(await new SubmitItemForReviewHandler(deps()).handle({ itemId: item.itemId }, as(author)));
    expectValue(await new RecordItemReviewDecisionHandler(deps()).handle({ itemId: item.itemId, itemVersionId: item.versions[0]!.versionId, outcome: 'approve', candidatesShownIds: [] }, as(physicsReviewer)));
    const refused = expectError(await publish(item));
    expect([refused.kind, refused.code]).toEqual(['PreconditionFailed', 'FINGERPRINT_MISSING']);
    expect(refused.message).toBe('This question has not been checked for duplicates, so it cannot be published.');
    expect(codeOf(await publish(item, operator, deps({ fingerprints: breaking(fingerprints, 'findByItemVersionId', unavailable) })))).toBe('PERSISTENCE_REJECTED');
  });

  it('is refused when the solution is missing, unreadable, unapproved or contradicts the key', async () => {
    const noSolution = await written({ solution: false });
    expectValue(await new SubmitItemForReviewHandler(deps()).handle({ itemId: noSolution.item.itemId }, as(author)));
    const missing = expectError(await publish(noSolution.item, operator, deps({ fingerprints: alwaysFingerprinted })));
    expect([missing.kind, missing.code]).toEqual(['PreconditionFailed', 'SOLUTION_REQUIRED']);

    const item = await approvedQuestion();
    expect(codeOf(await publish(item, operator, deps({ solutions: breaking(solutions, 'findForItemVersion', unavailable) })))).toBe('PERSISTENCE_REJECTED');

    const unapproved = await inReview();
    expectValue(await new RecordItemReviewDecisionHandler(deps()).handle({ itemId: unapproved.itemId, itemVersionId: unapproved.versions[0]!.versionId, outcome: 'approve', candidatesShownIds: [] }, as(physicsReviewer)));
    expect(codeOf(await publish(unapproved))).toBe('REVIEWER_SIGNATURE_MISSING');

    const contradicting = await approvedQuestion();
    const stored = await solutionOf(contradicting);
    const wrongKey = { ...stored, versions: [{ ...stored.versions[0]!, finalAnswerAssertion: { kind: 'OPTION', optionId: 'c' } }] } as Solution;
    expect(codeOf(await publish(contradicting, operator, deps({ solutions: breaking(solutions, 'findForItemVersion', async () => ok(wrongKey)) })))).toBe('SOLUTION_DISAGREES_WITH_KEY');
  });

  it('is refused when the solution is not in a state that can go live, when the question has no approving signature, and when it does not render', async () => {
    const item = await approvedQuestion();
    const stored = await solutionOf(item);
    const notReady = { ...stored, lifecycleState: 'in_review' } as Solution;
    expect(expectError(await publish(item, operator, deps({ solutions: breaking(solutions, 'findForItemVersion', async () => ok(notReady)) }))).kind).toBe('RuleViolation');

    const unsigned = await approvedQuestion();
    const realFind = reviews.findApprovalFor.bind(reviews);
    const withoutItemApproval = breaking(reviews, 'findApprovalFor', ((type: string, id: string) => (type === 'item_version' ? Promise.resolve(err({ kind: 'NotFound', code: 'NOT_FOUND', message: 'none' })) : realFind(type as 'item_version', id))) as never);
    const refused = expectError(await publish(unsigned, operator, deps({ reviews: withoutItemApproval })));
    expect(refused.kind).toBe('PreconditionFailed');

    const unrenderable = await approvedQuestion();
    const unmet = expectError(await publish(unrenderable, operator, deps({ renderer: failingRenderer })));
    expect(unmet.kind).toBe('PreconditionFailed');
    expect((await reload(unrenderable)).lifecycleState).toBe('approved');
  });

  it('is refused for a question that is not approved even when everything around it is', async () => {
    const item = await approvedQuestion();
    const stored = await reload(item);
    const inReviewAgain = { ...stored, lifecycleState: 'in_review' } as Item;
    expect(expectError(await publish(item, operator, deps({ items: breaking(items, 'findById', async () => ok(inReviewAgain)) }))).kind).toBe('RuleViolation');
  });

  it('writes neither half when either save fails', async () => {
    for (const broken of [{ solutions: breaking(solutions, 'save', unavailable) }, { items: breaking(items, 'save', unavailable) }]) {
      const item = await approvedQuestion();
      expect(codeOf(await publish(item, operator, deps(broken)))).toBe('PERSISTENCE_REJECTED');
      expect((await reload(item)).lifecycleState).toBe('approved');
      expect((await solutionOf(item)).lifecycleState).toBe('approved');
    }
  });
});

describe('the reads a teacher\'s screens stand on', () => {
  const queries = () => ({ items, solutions, reviews });

  it('reads a solution by the question version it belongs to for its author, a reviewer in the subject, and Content Operations, and for nobody else', async () => {
    const item = await inReview();
    const read = (who: PrincipalRef, versionId = item.versions[0]!.versionId, itemId = item.itemId, q = queries()) =>
      new GetSolutionForQuestionHandler(q).handle({ itemId, itemVersionId: versionId }, as(who));
    for (const who of [author, physicsReviewer, operator]) {
      const view = expectValue(await read(who));
      expect(view).toMatchObject({ itemVersionId: item.versions[0]!.versionId, lifecycleState: 'in_review', content: { finalAnswerAssertion: { kind: 'OPTION', optionId: 'b' } } });
      expect(view.content.steps).toHaveLength(1);
    }
    expect(codeOf(await read(chemistryReviewer))).toBe('NOT_THE_DRAFT_OWNER');
    expect(codeOf(await read(learner))).toBe('NOT_PERMITTED');
    expect(expectError(await read(author, item.versions[0]!.versionId, freshUuid())).kind).toBe('NotFound');
    expect(codeOf(await read(author, freshUuid()))).toBe('VERSION_NOT_FOUND');
    expect(codeOf(await read(author, undefined, undefined, { ...queries(), solutions: breaking(solutions, 'findForItemVersion', unavailable) }))).toBe('PERSISTENCE_REJECTED');
  });

  it('does not open a question that records no subject to a reviewer: no subject is in nobody\'s scope', async () => {
    const item = await inReview();
    const { authoringSubject: _subject, ...bare } = await reload(item);
    const refused = await new GetSolutionForQuestionHandler({ ...queries(), items: breaking(items, 'findById', async () => ok(bare as Item)) }).handle({ itemId: item.itemId, itemVersionId: item.versions[0]!.versionId }, as(physicsReviewer));
    expect(codeOf(refused)).toBe('NOT_THE_DRAFT_OWNER');
  });

  it('does not open a question to a reviewer who edited it: what they changed is not theirs to judge as well', async () => {
    const item = await inReview();
    const stored = await reload(item);
    const edited = { ...stored, versions: [{ ...stored.versions[0]!, editedBy: physicsReviewer }] } as Item;
    const refused = await new GetSolutionForQuestionHandler({ ...queries(), items: breaking(items, 'findById', async () => ok(edited)) }).handle({ itemId: item.itemId, itemVersionId: item.versions[0]!.versionId }, as(physicsReviewer));
    expect(codeOf(refused)).toBe('NOT_THE_DRAFT_OWNER');
  });

  it('never opens a draft to a reviewer, to anyone', async () => {
    const { item } = await written();
    const refused = await new GetSolutionForQuestionHandler(queries()).handle({ itemId: item.itemId, itemVersionId: item.versions[0]!.versionId }, as(physicsReviewer));
    expect(codeOf(refused)).toBe('NOT_THE_DRAFT_OWNER');
  });

  it('lists everything a person wrote in every state, each with the reviewer\'s latest word, and refuses to list another person\'s', async () => {
    const me = principal(['author', 'subject:physics']);
    const draft = (await written({ owner: me })).item;
    const sent = (await written({ owner: me })).item;
    expectValue(await submit(sent.itemId, me));
    const returned = (await written({ owner: me })).item;
    expectValue(await submit(returned.itemId, me));
    expectValue(await decide(returned, { outcome: 'request_changes', justification: 'The ramp has no angle.', reasonCode: 'FACTUALLY_INCORRECT' }));

    const page = expectValue(await new ListMyQuestionsHandler(queries()).handle({ authorId: me.id }, as(me)));
    const byId = new Map(page.questions.map((entry) => [entry.question.itemId, entry]));
    expect(byId.size).toBe(3);
    expect(byId.get(draft.itemId)).toMatchObject({ question: { lifecycleState: 'draft' } });
    expect(byId.get(draft.itemId)!.latestComment).toBeUndefined();
    expect(byId.get(sent.itemId)).toMatchObject({ question: { lifecycleState: 'in_review' } });
    expect(byId.get(returned.itemId)).toMatchObject({ question: { lifecycleState: 'changes_requested' }, latestComment: { outcome: 'request_changes', justification: 'The ramp has no angle.', reasonCode: 'FACTUALLY_INCORRECT' } });

    const approvedOne = (await written({ owner: me })).item;
    expectValue(await submit(approvedOne.itemId, me));
    expectValue(await decide(approvedOne));
    const withApproval = expectValue(await new ListMyQuestionsHandler(queries()).handle({ authorId: me.id }, as(me))).questions.find((entry) => entry.question.itemId === approvedOne.itemId);
    expect(withApproval!.latestComment).toEqual({ outcome: 'approve', decidedAt: expect.any(String) });

    expect(codeOf(await new ListMyQuestionsHandler(queries()).handle({ authorId: me.id }, as(author)))).toBe('NOT_THE_DRAFT_OWNER');
    expect(codeOf(await new ListMyQuestionsHandler(queries()).handle({ authorId: me.id }, as(learner)))).toBe('NOT_PERMITTED');
    expect(codeOf(await new ListMyQuestionsHandler({ ...queries(), items: breaking(items, 'findByAuthor', unavailable) }).handle({ authorId: me.id }, as(me)))).toBe('PERSISTENCE_REJECTED');
    expect(codeOf(await new ListMyQuestionsHandler({ ...queries(), reviews: breaking(reviews, 'findAllFor', unavailable) }).handle({ authorId: me.id }, as(me)))).toBe('PERSISTENCE_REJECTED');
  });

  it('lists what is approved and waiting to be published for Content Operations alone, and drops it once it is published', async () => {
    const item = await approvedQuestion();
    const list = (who: PrincipalRef, q = queries()) => new ListApprovedForPublicationHandler(q).handle({}, as(who));
    const waiting = expectValue(await list(operator)).questions.map((question) => question.itemId);
    expect(waiting).toContain(item.itemId);
    expect(codeOf(await list(physicsReviewer))).toBe('NOT_PERMITTED');
    expect(codeOf(await list(author))).toBe('NOT_PERMITTED');
    expect(codeOf(await list(operator, { ...queries(), items: breaking(items, 'findByState', unavailable) }))).toBe('PERSISTENCE_REJECTED');

    expectValue(await publish(item));
    expect(expectValue(await list(operator)).questions.map((question) => question.itemId)).not.toContain(item.itemId);
  });

  it('names who wrote and who approved, and calls someone who has no account any longer a former staff member', async () => {
    const item = await approvedQuestion();
    const named = async (names: ReadonlyMap<string, string>) => {
      const page = expectValue(await new ListApprovedForPublicationHandler({ ...queries(), staffNames: async () => names }).handle({}, as(operator)));
      return { author: page.authors.find((one) => one.itemId === item.itemId)!.by, approver: page.approvals.find((one) => one.itemId === item.itemId)!.by };
    };
    expect(await named(new Map([[author.id, 'author@example.org'], [physicsReviewer.id, 'checker@example.org']]))).toEqual({ author: 'author@example.org', approver: 'checker@example.org' });
    expect(await named(new Map())).toEqual({ author: 'a former staff member', approver: 'a former staff member' });
  });
});
