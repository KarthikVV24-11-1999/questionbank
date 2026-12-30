import { err, ok, type Result } from '../../domain/result.js';
import type { ContentError } from '../../domain/content-error.js';
import type {
  FingerprintRepository,
  ItemRepository,
  ReviewAssignmentRepository,
  ReviewDecisionRepository,
  SolutionRepository,
  StimulusRepository,
} from '../../domain/repository-ports.js';
import { publishVersion, transitionItem, type Item } from '../../domain/item.js';
import type { ItemVersion } from '../../domain/item-version.js';
import { checkPublishable, type PublicationFacts } from '../../domain/publication-preconditions.js';
import {
  createReviewDecision,
  isApproving,
  toReviewerSignature,
  type ReviewedOwnerType,
  type ReviewOutcome,
} from '../../domain/review-decision.js';
import { assertDecisionEvidenceComplete } from '../../domain/review/decision-evidence.js';
import {
  latestMediaVersionOf,
  transitionMediaAsset,
  type MediaAsset,
} from '../../domain/media-asset.js';
import type { MediaAssetRepository } from '../../domain/repository-ports.js';
import { checkStoredObjectUnchanged } from './media-handlers.js';
import { transitionSolution, type Solution } from '../../domain/solution.js';
import { transitionStimulus, type Stimulus } from '../../domain/stimulus.js';
import { primaryTagOf } from '../../domain/taxonomy-tag.js';
import type {
  ContentEvent,
  ItemPublished,
  ItemRetired,
  ItemSuspended,
  MediaAssetPublished,
  SolutionPublished,
  StimulusPublished,
} from '../../domain/events/content-events.js';
import type { LifecycleTransition } from '../../domain/item-lifecycle.js';
import { isKeyAcceptedByExecutor } from '../answer-key-projection.js';
import { solutionAgreesWithKey } from '../final-answer-agreement.js';
import { applicationError, authorize, authorizeDraftAccess, authorizeQuestionAccess, policy, type ApplicationError } from '../authorization.js';
import { accessFactsOf } from '../queries/authoring-queries.js';
import type { Handler } from '../handler-registry.js';
import type {
  ApplicationContext,
  AuditRecorder,
  Clock,
  IdentifierFactory,
  MediaStore,
  RenderValidator,
  TransactionRunner,
} from '../ports.js';
import type {
  PublishMediaAssetVersion,
  RecordMediaAssetReviewDecision,
  SubmitMediaAssetForReview,
  PublishItemVersion,
  PublishSolutionVersion,
  PublishStimulusVersion,
  RecordItemReviewDecision,
  RecordSolutionReviewDecision,
  RecordStimulusReviewDecision,
  RetireItem,
  RetireStimulus,
  SubmitItemForReview,
  SubmitSolutionForReview,
  SubmitStimulusForReview,
  ReinstateItem,
  SuspendItem,
  WithdrawItemFromReview,
} from '../commands/lifecycle-commands.js';
import { ROLES } from '../../../../platform/auth/roles.js';

/**
 * FR-QM-01 rule 2 and DEC-1. **These handlers drive a machine they do not
 * own.** Every legal transition, every refusal and every publication
 * precondition lives in the domain; this layer authorizes, resolves the facts
 * the domain cannot know, saves and audits.
 *
 * `PublishItemVersion` is the correctness-bearing one: it decides which
 * version students see. It resolves the reviewer signature, the published
 * solution and its agreement with the key, the render verdict and the licence's
 * instant, and hands them to `checkPublishable`. **It decides nothing itself** —
 * a bug here can only produce a refusal or a wrong *input*, never a bypassed
 * precondition, because the aggregate refuses to publish on anything but a
 * satisfied verdict.
 */

/**
 * `generation_pipeline` is admitted so the pipeline can put the draft it created
 * into review (M5-40, ADR-0029) — and only that one: `SubmitItemForReviewHandler`
 * checks the draft's owner, so the role is not a way to push anybody else's
 * unfinished draft into the queue.
 */
export const SUBMIT_ITEM_FOR_REVIEW_POLICY = policy('SubmitItemForReview', [ROLES.author, ROLES.contentOps, ROLES.generationPipeline]);
export const WITHDRAW_ITEM_FROM_REVIEW_POLICY = policy('WithdrawItemFromReview', [ROLES.author, ROLES.contentOps]);
export const RECORD_ITEM_REVIEW_DECISION_POLICY = policy('RecordItemReviewDecision', [ROLES.reviewer, ROLES.contentOps]);
/** SECURITY-ARCHITECTURE §4: only Content Ops publishes, and it is step-up. */
export const PUBLISH_ITEM_VERSION_POLICY = policy('PublishItemVersion', [ROLES.contentOps], true);
// stopping a question, and showing it again, change what every student is given: the password is typed for each
export const SUSPEND_ITEM_POLICY = policy('SuspendItem', [ROLES.contentOps], true);
export const REINSTATE_ITEM_POLICY = policy('ReinstateItem', [ROLES.contentOps], true);
export const RETIRE_ITEM_POLICY = policy('RetireItem', [ROLES.contentOps], true);

export const SUBMIT_STIMULUS_FOR_REVIEW_POLICY = policy('SubmitStimulusForReview', [ROLES.author, ROLES.contentOps]);
export const RECORD_STIMULUS_REVIEW_DECISION_POLICY = policy('RecordStimulusReviewDecision', [ROLES.reviewer, ROLES.contentOps]);
export const PUBLISH_STIMULUS_VERSION_POLICY = policy('PublishStimulusVersion', [ROLES.contentOps], true);
export const RETIRE_STIMULUS_POLICY = policy('RetireStimulus', [ROLES.contentOps], true);

export const SUBMIT_SOLUTION_FOR_REVIEW_POLICY = policy('SubmitSolutionForReview', [ROLES.author, ROLES.contentOps]);
export const RECORD_SOLUTION_REVIEW_DECISION_POLICY = policy('RecordSolutionReviewDecision', [ROLES.reviewer, ROLES.contentOps]);
export const PUBLISH_SOLUTION_VERSION_POLICY = policy('PublishSolutionVersion', [ROLES.contentOps], true);

export const SUBMIT_MEDIA_ASSET_FOR_REVIEW_POLICY = policy('SubmitMediaAssetForReview', [ROLES.author, ROLES.contentOps]);
export const RECORD_MEDIA_ASSET_REVIEW_DECISION_POLICY = policy('RecordMediaAssetReviewDecision', [ROLES.reviewer, ROLES.contentOps]);
export const PUBLISH_MEDIA_ASSET_VERSION_POLICY = policy('PublishMediaAssetVersion', [ROLES.contentOps], true);

export interface LifecycleDependencies {
  readonly items: ItemRepository;
  readonly assets: MediaAssetRepository;
  readonly store: MediaStore;
  readonly stimuli: StimulusRepository;
  readonly solutions: SolutionRepository;
  readonly reviews: ReviewDecisionRepository;
  /** Whether a version has been fingerprinted: a question that has not cannot be published, because the duplicate check cannot vouch for it. */
  readonly fingerprints: FingerprintRepository;
  readonly renderer: RenderValidator;
  /** M4-30: `WithdrawItemFromReviewHandler`'s `hasLiveClaim` read, inside its own transaction. */
  readonly assignments: ReviewAssignmentRepository;
  /** M4-28's one-transaction write — decision, candidates, assignment and lifecycle transition together. */
  readonly transactions: TransactionRunner;
  readonly clock: Clock;
  readonly identifiers: IdentifierFactory;
  readonly audit: AuditRecorder;
}

export function fromContent(error: ContentError): ApplicationError {
  return applicationError(error.kind, error.code, error.message, error.location);
}

/** The lifecycle transition an outcome drives. `approve_with_edits` approves. */
export function transitionFor(outcome: ReviewOutcome): LifecycleTransition {
  switch (outcome) {
    case 'approve':
    case 'approve_with_edits':
      return 'approve';
    case 'request_changes':
      return 'request_changes';
    case 'reject':
      return 'reject';
  }
}

export abstract class AuditedHandler {
  constructor(protected readonly deps: LifecycleDependencies) {}

  /**
   * The envelope every content event shares. The payload is built per event,
   * field by field, because a payload assembled by spreading an aggregate is
   * one stem away from putting content on the analytics bus (P4/D17).
   */
  protected envelope(context: ApplicationContext) {
    return {
      eventId: this.deps.identifiers.next(),
      schemaVersion: 1,
      occurredAt: this.deps.clock.now(),
      principal: context.principal,
      correlationId: context.correlationId,
    } as const;
  }

  protected async writeAudit(
    context: ApplicationContext,
    action: string,
    targetType: string,
    targetId: string,
    justification?: string,
  ): Promise<void> {
    await this.deps.audit.record({
      principal: context.principal,
      action,
      targetContext: 'content',
      targetType,
      targetId,
      correlationId: context.correlationId,
      occurredAt: this.deps.clock.now(),
      ...(justification === undefined ? {} : { justification }),
    });
  }

  /**
   * Records the decision, then drives the transition it implies. In that
   * order: a transition without its record is an approval nobody can trace to
   * a reviewer, which is what INV-07 exists to prevent.
   */
  protected async recordDecision(
    context: ApplicationContext,
    ownerType: ReviewedOwnerType,
    ownerVersionId: string,
    outcome: ReviewOutcome,
    justification: string | undefined,
  ): Promise<Result<true, ApplicationError>> {
    const decision = createReviewDecision({
      decisionId: this.deps.identifiers.next(),
      ownerType,
      ownerVersionId,
      reviewer: context.principal,
      outcome,
      ...(justification === undefined ? {} : { justification }),
      decidedAt: this.deps.clock.now().toISOString(),
    });
    if (!decision.ok) return err(fromContent(decision.error));

    const recorded = await this.deps.reviews.record(decision.value);
    if (!recorded.ok) return err(fromContent(recorded.error));
    return ok(true);
  }
}

// ── Item ────────────────────────────────────────────────────────────────────

export class SubmitItemForReviewHandler extends AuditedHandler implements Handler<SubmitItemForReview, Item> {
  readonly name = 'SubmitItemForReview';
  readonly policy = SUBMIT_ITEM_FOR_REVIEW_POLICY;

  async handle(command: SubmitItemForReview, context: ApplicationContext): Promise<Result<Item, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.items.findById(command.itemId);
    if (!found.ok) return err(fromContent(found.error));

    // FR-TCH-06 rule 1: the role says "may submit drafts", the owner check says
    // "this one". Update, derive and delete already carry it; submit did not, which
    // was harmless while only humans were admitted and is not once a machine is.
    const owns = authorizeDraftAccess(found.value.versions[found.value.versions.length - 1]!.authoredBy.id, context);
    if (!owns.ok) return err(owns.error);

    // The lock of FR-TCH-08 rule 1 is the state itself: `in_review` is not an
    // editable state, so `replaceDraftVersion` refuses from here on.
    const submitted = transitionItem(found.value, { transition: 'submit_for_review' });
    if (!submitted.ok) return err(fromContent(submitted.error));

    const saved = await this.deps.items.save(submitted.value);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(context, this.name, 'Item', command.itemId);
    return ok(saved.value);
  }
}

export class WithdrawItemFromReviewHandler
  extends AuditedHandler
  implements Handler<WithdrawItemFromReview, Item>
{
  readonly name = 'WithdrawItemFromReview';
  readonly policy = WITHDRAW_ITEM_FROM_REVIEW_POLICY;

  async handle(
    command: WithdrawItemFromReview,
    context: ApplicationContext,
  ): Promise<Result<Item, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.items.findById(command.itemId);
    if (!found.ok) return err(fromContent(found.error));
    const item = found.value;
    const versionId = item.versions[item.versions.length - 1]!.versionId;

    // The domain decides the transition's validity here, in memory, before
    // any write or any transaction — an item in the wrong state is refused
    // without ever reaching the claim check below.
    const withdrawn = transitionItem(item, { transition: 'withdraw' });
    if (!withdrawn.ok) return err(fromContent(withdrawn.error));

    // A question sent with its solution is taken back with it: left in review, the solution could neither be edited nor sent again, and the question could never go back.
    const solution = await this.deps.solutions.findForItemVersion(versionId);
    if (!solution.ok && solution.error.kind !== 'NotFound') return err(fromContent(solution.error));
    let solutionWithdrawn: Solution | undefined;
    if (solution.ok) {
      // only a solution that is in review can be taken back; one that is not has nothing to withdraw
      const moved = transitionSolution(solution.value, { transition: 'withdraw' });
      if (moved.ok) solutionWithdrawn = moved.value;
    }

    // FR-TCH-08 rule 2 (M4-30). Withdrawing work a reviewer has already
    // started on spends their time twice; withdrawing before they pick it
    // up costs nobody anything. `hasLiveClaim` reads inside this same
    // transaction and locks the row `claimNext` locks, so a claim and a
    // withdrawal racing in overlapping transactions resolve to exactly one
    // winner rather than both succeeding.
    type WithdrawOutcome = { readonly refused: true } | { readonly refused: false; readonly item: Item };
    const written = await this.deps.transactions.run<WithdrawOutcome>(async (tx) => {
      const live = await this.deps.assignments.hasLiveClaim(versionId, this.deps.clock.now().toISOString(), tx);
      if (!live.ok) return live;
      if (live.value) return ok({ refused: true });

      if (solutionWithdrawn !== undefined) {
        const savedSolution = await this.deps.solutions.save(solutionWithdrawn, [], tx);
        if (!savedSolution.ok) return savedSolution;
      }
      const saved = await this.deps.items.save(withdrawn.value, [], tx);
      if (!saved.ok) return saved;
      return ok({ refused: false, item: saved.value });
    });
    if (!written.ok) return err(fromContent(written.error));

    if (written.value.refused) {
      return err(
        applicationError(
          'PreconditionFailed',
          'REVIEW_ALREADY_BEGUN',
          'review of this version has begun; respond to the reviewer rather than withdrawing (FR-TCH-08 rule 2)',
          'lifecycleState',
        ),
      );
    }

    await this.writeAudit(context, this.name, 'Item', command.itemId);
    return ok(written.value.item);
  }
}

/**
 * **QC sampling (M4-11, DEC-M4-14) is deliberately not wired in here.**
 * `isSampled(decisionId, policy)` stays pure and untouched by this handler —
 * nothing below reads it, so a decision's outcome and timing cannot depend
 * on whether it lands in the sampled 5%, which is the strongest form of
 * "never gates" available.
 *
 * **The second-review assignment `isSampled` would drive is `Fail — blocked`,**
 * not merely deferred. `ReviewAssignment` (M4-02) requires a named `reviewer`
 * and starts at `state: 'claimed'` on every insert; there is no row shape for
 * "unclaimed, awaiting a second look," and pushing to a *specific* reviewer
 * needs a roster to pick one from. DEC-M4-5 already documents that no
 * reviewer pool exists anywhere in M4 — the same missing resource the
 * 40-items/hour throughput gate is blocked on. This is that gate again, not
 * a second one; both share the M4-44 successor (build the pool, run three
 * reviewers).
 *
 * **The sampled set is never stored.** `isSampled` is pure and deterministic
 * on the decision id, so it is re-derivable exactly, at any time, by
 * scanning approving decisions and re-applying it — a stored flag would be a
 * cache nothing keeps correct, and an audit record is evidence an action was
 * taken, not an index of measurements. One caveat, named rather than fixed:
 * the derivation depends on `policy.sampleRate`, so changing the rate
 * retroactively redefines which past decisions count as sampled. If that
 * ever matters, the successor is pinning the rate actually in force onto the
 * decision row at write time.
 */
export class RecordItemReviewDecisionHandler
  extends AuditedHandler
  implements Handler<RecordItemReviewDecision, Item>
{
  readonly name = 'RecordItemReviewDecision';
  readonly policy = RECORD_ITEM_REVIEW_DECISION_POLICY;

  async handle(
    command: RecordItemReviewDecision,
    context: ApplicationContext,
  ): Promise<Result<Item, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.items.findById(command.itemId);
    if (!found.ok) return err(fromContent(found.error));
    const item = found.value;

    const version = item.versions.find((candidate) => candidate.versionId === command.itemVersionId);
    if (version === undefined) {
      return err(
        applicationError(
          'NotFound',
          'VERSION_NOT_FOUND',
          `item ${command.itemId} holds no version ${command.itemVersionId}`,
          'itemVersionId',
        ),
      );
    }

    // D137: whether this person may see the question at all comes before anything is said about it: a reviewer is held to their subject and to questions that are in review.
    const access = authorizeQuestionAccess(accessFactsOf(item), context);
    if (!access.ok) return err(access.error);

    // The cheap refusal first (M4-28): self-review (INV-12, via M4-04's one
    // shared function — the second of its three call sites), the reason code
    // a non-approving outcome requires (DEC-M4-11), DUPLICATE naming its
    // target, and the duplicate-check disclosure — all checked before the
    // transition, or any write, is attempted.
    const evidence = assertDecisionEvidenceComplete(
      {
        outcome: command.outcome,
        reviewer: context.principal,
        ...(command.reasonCode === undefined ? {} : { reasonCode: command.reasonCode }),
        ...(command.duplicateOfItemId === undefined ? {} : { duplicateOfItemId: command.duplicateOfItemId }),
        candidatesShownIds: command.candidatesShownIds,
      },
      {
        authoredBy: version.authoredBy,
        ...(version.editedBy === undefined ? {} : { editedBy: version.editedBy }),
      },
    );
    if (!evidence.ok) return err(fromContent(evidence.error));

    const decision = createReviewDecision({
      decisionId: this.deps.identifiers.next(),
      ownerType: 'item_version',
      ownerVersionId: command.itemVersionId,
      reviewer: context.principal,
      outcome: command.outcome,
      ...(command.justification === undefined ? {} : { justification: command.justification }),
      decidedAt: this.deps.clock.now().toISOString(),
      ...(command.reasonCode === undefined ? {} : { reasonCode: command.reasonCode }),
      ...(command.duplicateOfItemId === undefined ? {} : { duplicateOfItemId: command.duplicateOfItemId }),
      candidatesShownIds: command.candidatesShownIds,
    });
    if (!decision.ok) return err(fromContent(decision.error));

    // The domain decides the transition's validity here, in memory, before
    // any write — an item in the wrong state is refused without ever
    // opening the transaction below.
    const moved = transitionItem(item, { transition: transitionFor(command.outcome) });
    if (!moved.ok) return err(fromContent(moved.error));

    // One transaction (M4-28): the decision, its candidate rows and the
    // assignment's transition to `decided` (all three inside `reviews.record`,
    // M4-19) commit together with the item's lifecycle transition, or none of
    // it does. A publication-precondition-shaped refusal cannot occur here —
    // that check belongs to `PublishItemVersionHandler` — but any other
    // refusal from either write rolls back the whole transaction and reaches
    // the caller with its own code, message and location, never re-worded.
    const written = await this.deps.transactions.run(async (tx) => {
      const recorded = await this.deps.reviews.record(decision.value, command.assignmentId, tx);
      if (!recorded.ok) return recorded;
      return this.deps.items.save(moved.value, [], tx);
    });
    if (!written.ok) return err(fromContent(written.error));

    await this.writeAudit(context, this.name, 'ItemVersion', command.itemVersionId, command.justification);
    return ok(written.value);
  }
}

export class PublishItemVersionHandler extends AuditedHandler implements Handler<PublishItemVersion, Item> {
  readonly name = 'PublishItemVersion';
  readonly policy = PUBLISH_ITEM_VERSION_POLICY;

  async handle(command: PublishItemVersion, context: ApplicationContext): Promise<Result<Item, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.items.findById(command.itemId);
    if (!found.ok) return err(fromContent(found.error));
    const item = found.value;

    const version = item.versions.find((candidate) => candidate.versionId === command.itemVersionId);
    if (version === undefined) {
      return err(
        applicationError(
          'NotFound',
          'VERSION_NOT_FOUND',
          `item ${command.itemId} holds no version ${command.itemVersionId}`,
          'itemVersionId',
        ),
      );
    }

    // The duplicate check compares fingerprints, and a version with none is one it cannot speak for: assembly would leave it out of every form, and nobody would be told why. It is
    // written when a question is submitted; one that reaches here without it was never through that.
    const fingerprint = await this.deps.fingerprints.findByItemVersionId(command.itemVersionId);
    if (!fingerprint.ok) return err(fromContent(fingerprint.error));
    if (fingerprint.value === undefined) {
      return err(applicationError('PreconditionFailed', 'FINGERPRINT_MISSING', 'This question has not been checked for duplicates, so it cannot be published.', 'fingerprint'));
    }

    const facts = await this.resolveFacts(version);

    // The domain decides. Its refusal carries every unmet precondition at
    // once, and it is passed through whole so the validation panel can group
    // them without string-matching.
    const publishable = checkPublishable(item, version, facts);
    if (!publishable.ok) {
      return err(
        applicationError(
          publishable.error.kind,
          publishable.error.code,
          publishable.error.message,
          publishable.error.location,
          publishable.error.unmet,
        ),
      );
    }

    const published = publishVersion(item, {
      versionId: command.itemVersionId,
      preconditionsSatisfied: true,
    });
    if (!published.ok) return err(fromContent(published.error));

    const primaryTag = primaryTagOf(version.taxonomyTags);
    const event: ItemPublished = {
      ...this.envelope(context),
      eventType: 'ItemPublished',
      payload: {
        itemId: item.itemId,
        itemVersionId: version.versionId,
        itemType: version.itemType,
        versionNo: version.versionNo,
        sourceType: version.provenance.sourceType,
        // The precondition guarantees a primary tag, so reaching here without
        // one is impossible; the fallback would be a branch nothing can take.
        primaryConceptIdentityId: primaryTag!.conceptIdentityId,
        taxonomyVersionId: primaryTag!.taxonomyVersionId,
        // `supersedesItemVersionId` is deliberately never set. Publication is
        // legal only from `approved`, and an `Item` refuses a new version in
        // any state past draft — so nothing can be superseded today. Emitting
        // an optional field on a branch nothing reaches would be dead code
        // pretending to be a feature; the gap is recorded as debt D25.
      },
    };

    const saved = await this.deps.items.save(published.value, [event]);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(context, this.name, 'ItemVersion', command.itemVersionId);
    return ok(saved.value);
  }

  /** Every fact M3-11 requires, resolved here and decided nowhere. */
  async resolveFacts(version: ItemVersion): Promise<PublicationFacts> {
    const approval = await this.deps.reviews.findApprovalFor('item_version', version.versionId);
    const signature = approval.ok ? toReviewerSignature(approval.value) : undefined;

    const solutionVersion = await this.deps.solutions.findPublishedForItemVersion(version.versionId);
    const solution = solutionVersion.ok
      ? {
          solutionVersionId: solutionVersion.value.versionId,
          targetItemVersionId: version.versionId,
          agreesWithKey: solutionAgreesWithKey(solutionVersion.value, version.responseSpec),
        }
      : undefined;

    const renderVerdict = await this.deps.renderer.validate(version);

    return {
      ...(signature === undefined ? {} : { signature }),
      ...(solution === undefined ? {} : { solution }),
      renderVerdict,
      answerSpecificationAccepted: isKeyAcceptedByExecutor(version.responseSpec),
      asOf: this.deps.clock.now().toISOString(),
    };
  }
}

export class SuspendItemHandler extends AuditedHandler implements Handler<SuspendItem, Item> {
  readonly name = 'SuspendItem';
  readonly policy = SUSPEND_ITEM_POLICY;

  async handle(command: SuspendItem, context: ApplicationContext): Promise<Result<Item, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.items.findById(command.itemId);
    if (!found.ok) return err(fromContent(found.error));

    const suspended = transitionItem(found.value, { transition: 'suspend' });
    if (!suspended.ok) return err(fromContent(suspended.error));

    const event: ItemSuspended = {
      ...this.envelope(context),
      eventType: 'ItemSuspended',
      payload: {
        itemId: found.value.itemId,
        // A suspended item names the version it published; the CHECK that
        // requires it is why this cannot be absent.
        itemVersionId: found.value.currentPublishedVersionId!,
        reason: command.justification,
      },
    };

    const saved = await this.deps.items.save(suspended.value, [event]);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(context, this.name, 'Item', command.itemId, command.justification);
    return ok(saved.value);
  }
}

/** A stopped question is shown to students again: the report that stopped it turned out to be wrong, or the trouble was mended elsewhere (FR-QM-01 rule 4). */
export class ReinstateItemHandler extends AuditedHandler implements Handler<ReinstateItem, Item> {
  readonly name = 'ReinstateItem';
  readonly policy = REINSTATE_ITEM_POLICY;

  async handle(command: ReinstateItem, context: ApplicationContext): Promise<Result<Item, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.items.findById(command.itemId);
    if (!found.ok) return err(fromContent(found.error));

    const reinstated = transitionItem(found.value, { transition: 'reinstate' });
    if (!reinstated.ok) return err(fromContent(reinstated.error));

    const saved = await this.deps.items.save(reinstated.value, []);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(context, this.name, 'Item', command.itemId, command.justification);
    return ok(saved.value);
  }
}

export class RetireItemHandler extends AuditedHandler implements Handler<RetireItem, Item> {
  readonly name = 'RetireItem';
  readonly policy = RETIRE_ITEM_POLICY;

  async handle(command: RetireItem, context: ApplicationContext): Promise<Result<Item, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.items.findById(command.itemId);
    if (!found.ok) return err(fromContent(found.error));

    const retired = transitionItem(found.value, {
      transition: 'retire',
      retirementReason: command.retirementReason,
      ...(command.replacedByItemId === undefined ? {} : { replacedByItemId: command.replacedByItemId }),
    });
    if (!retired.ok) return err(fromContent(retired.error));

    const event: ItemRetired = {
      ...this.envelope(context),
      eventType: 'ItemRetired',
      payload: {
        itemId: found.value.itemId,
        itemVersionId: found.value.currentPublishedVersionId!,
        retirementReason: command.retirementReason,
        ...(command.replacedByItemId === undefined
          ? {}
          : { replacedByItemId: command.replacedByItemId }),
      },
    };

    const saved = await this.deps.items.save(retired.value, [event]);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(context, this.name, 'Item', command.itemId, command.retirementReason);
    return ok(saved.value);
  }
}

// ── Stimulus ────────────────────────────────────────────────────────────────

export class SubmitStimulusForReviewHandler
  extends AuditedHandler
  implements Handler<SubmitStimulusForReview, Stimulus>
{
  readonly name = 'SubmitStimulusForReview';
  readonly policy = SUBMIT_STIMULUS_FOR_REVIEW_POLICY;

  async handle(
    command: SubmitStimulusForReview,
    context: ApplicationContext,
  ): Promise<Result<Stimulus, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.stimuli.findById(command.stimulusId);
    if (!found.ok) return err(fromContent(found.error));

    const submitted = transitionStimulus(found.value, { transition: 'submit_for_review' });
    if (!submitted.ok) return err(fromContent(submitted.error));

    const saved = await this.deps.stimuli.save(submitted.value);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(context, this.name, 'Stimulus', command.stimulusId);
    return ok(saved.value);
  }
}

export class RecordStimulusReviewDecisionHandler
  extends AuditedHandler
  implements Handler<RecordStimulusReviewDecision, Stimulus>
{
  readonly name = 'RecordStimulusReviewDecision';
  readonly policy = RECORD_STIMULUS_REVIEW_DECISION_POLICY;

  async handle(
    command: RecordStimulusReviewDecision,
    context: ApplicationContext,
  ): Promise<Result<Stimulus, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.stimuli.findById(command.stimulusId);
    if (!found.ok) return err(fromContent(found.error));
    const stimulus = found.value;

    const version = stimulus.versions.find((candidate) => candidate.versionId === command.stimulusVersionId);
    if (version === undefined) {
      return err(
        applicationError(
          'NotFound',
          'VERSION_NOT_FOUND',
          `stimulus ${command.stimulusId} holds no version ${command.stimulusVersionId}`,
          'stimulusVersionId',
        ),
      );
    }
    if (version.authoredBy.id === context.principal.id) {
      return err(
        applicationError(
          'RuleViolation',
          'REVIEWER_IS_AUTHOR',
          'the reviewer is the author of this version; self-review is prohibited (INV-12)',
          'reviewer',
        ),
      );
    }

    const recorded = await this.recordDecision(
      context,
      'stimulus_version',
      command.stimulusVersionId,
      command.outcome,
      command.justification,
    );
    if (!recorded.ok) return err(recorded.error);

    const moved = transitionStimulus(stimulus, { transition: transitionFor(command.outcome) });
    if (!moved.ok) return err(fromContent(moved.error));

    const saved = await this.deps.stimuli.save(moved.value);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(
      context,
      this.name,
      'StimulusVersion',
      command.stimulusVersionId,
      command.justification,
    );
    return ok(saved.value);
  }
}

export class PublishStimulusVersionHandler
  extends AuditedHandler
  implements Handler<PublishStimulusVersion, Stimulus>
{
  readonly name = 'PublishStimulusVersion';
  readonly policy = PUBLISH_STIMULUS_VERSION_POLICY;

  async handle(
    command: PublishStimulusVersion,
    context: ApplicationContext,
  ): Promise<Result<Stimulus, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.stimuli.findById(command.stimulusId);
    if (!found.ok) return err(fromContent(found.error));

    // A stimulus carries no key and no solution, so its preconditions are the
    // signature and the transition itself. The signature is still required:
    // shared context reaches as many students as the items that pin it.
    const approval = await this.deps.reviews.findApprovalFor('stimulus_version', command.stimulusVersionId);
    if (!approval.ok) {
      return err(
        applicationError(
          'PreconditionFailed',
          'REVIEWER_SIGNATURE_MISSING',
          `stimulus version ${command.stimulusVersionId} carries no approving review decision (INV-07)`,
          'reviewDecision',
        ),
      );
    }

    const published = transitionStimulus(found.value, {
      transition: 'publish',
      versionId: command.stimulusVersionId,
    });
    if (!published.ok) return err(fromContent(published.error));

    // `transitionStimulus` already refused a version this stimulus does not
    // hold, so the lookup cannot miss; a fallback here would be a branch
    // nothing can reach.
    const version = found.value.versions.find(
      (candidate) => candidate.versionId === command.stimulusVersionId,
    )!;
    const event: StimulusPublished = {
      ...this.envelope(context),
      eventType: 'StimulusPublished',
      payload: {
        stimulusId: found.value.stimulusId,
        stimulusVersionId: version.versionId,
        stimulusType: found.value.stimulusType,
        versionNo: version.versionNo,
      },
    };

    const saved = await this.deps.stimuli.save(published.value, [event]);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(context, this.name, 'StimulusVersion', command.stimulusVersionId);
    return ok(saved.value);
  }
}

export class RetireStimulusHandler extends AuditedHandler implements Handler<RetireStimulus, Stimulus> {
  readonly name = 'RetireStimulus';
  readonly policy = RETIRE_STIMULUS_POLICY;

  async handle(command: RetireStimulus, context: ApplicationContext): Promise<Result<Stimulus, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.stimuli.findById(command.stimulusId);
    if (!found.ok) return err(fromContent(found.error));
    const stimulus = found.value;

    // FR-TCH-03 rule 3. Resolved, never defaulted — the domain refuses when
    // the count is simply unknown, and so does this.
    const referenced = stimulus.currentPublishedVersionId;
    const count =
      referenced === undefined
        ? ok(0)
        : await this.deps.items.countPublishedItemsUsingStimulusVersion(referenced);
    if (!count.ok) return err(fromContent(count.error));

    const retired = transitionStimulus(stimulus, {
      transition: 'retire',
      retirementReason: command.retirementReason,
      referencingPublishedItemCount: count.value,
    });
    if (!retired.ok) return err(fromContent(retired.error));

    const saved = await this.deps.stimuli.save(retired.value);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(context, this.name, 'Stimulus', command.stimulusId, command.retirementReason);
    return ok(saved.value);
  }
}

// ── Solution ────────────────────────────────────────────────────────────────

export class SubmitSolutionForReviewHandler
  extends AuditedHandler
  implements Handler<SubmitSolutionForReview, Solution>
{
  readonly name = 'SubmitSolutionForReview';
  readonly policy = SUBMIT_SOLUTION_FOR_REVIEW_POLICY;

  async handle(
    command: SubmitSolutionForReview,
    context: ApplicationContext,
  ): Promise<Result<Solution, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.solutions.findById(command.solutionId);
    if (!found.ok) return err(fromContent(found.error));

    const submitted = transitionSolution(found.value, { transition: 'submit_for_review' });
    if (!submitted.ok) return err(fromContent(submitted.error));

    const saved = await this.deps.solutions.save(submitted.value);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(context, this.name, 'Solution', command.solutionId);
    return ok(saved.value);
  }
}

export class RecordSolutionReviewDecisionHandler
  extends AuditedHandler
  implements Handler<RecordSolutionReviewDecision, Solution>
{
  readonly name = 'RecordSolutionReviewDecision';
  readonly policy = RECORD_SOLUTION_REVIEW_DECISION_POLICY;

  async handle(
    command: RecordSolutionReviewDecision,
    context: ApplicationContext,
  ): Promise<Result<Solution, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.solutions.findById(command.solutionId);
    if (!found.ok) return err(fromContent(found.error));
    const solution = found.value;

    const version = solution.versions.find((candidate) => candidate.versionId === command.solutionVersionId);
    if (version === undefined) {
      return err(
        applicationError(
          'NotFound',
          'VERSION_NOT_FOUND',
          `solution ${command.solutionId} holds no version ${command.solutionVersionId}`,
          'solutionVersionId',
        ),
      );
    }
    if (version.authoredBy.id === context.principal.id) {
      return err(
        applicationError(
          'RuleViolation',
          'REVIEWER_IS_AUTHOR',
          'the reviewer is the author of this version; self-review is prohibited (INV-12)',
          'reviewer',
        ),
      );
    }

    const recorded = await this.recordDecision(
      context,
      'solution_version',
      command.solutionVersionId,
      command.outcome,
      command.justification,
    );
    if (!recorded.ok) return err(recorded.error);

    const moved = transitionSolution(solution, { transition: transitionFor(command.outcome) });
    if (!moved.ok) return err(fromContent(moved.error));

    const saved = await this.deps.solutions.save(moved.value);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(
      context,
      this.name,
      'SolutionVersion',
      command.solutionVersionId,
      command.justification,
    );
    return ok(saved.value);
  }
}

export class PublishSolutionVersionHandler
  extends AuditedHandler
  implements Handler<PublishSolutionVersion, Solution>
{
  readonly name = 'PublishSolutionVersion';
  readonly policy = PUBLISH_SOLUTION_VERSION_POLICY;

  async handle(
    command: PublishSolutionVersion,
    context: ApplicationContext,
  ): Promise<Result<Solution, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.solutions.findById(command.solutionId);
    if (!found.ok) return err(fromContent(found.error));
    const solution = found.value;

    const version = solution.versions.find((candidate) => candidate.versionId === command.solutionVersionId);
    if (version === undefined) {
      return err(
        applicationError(
          'NotFound',
          'VERSION_NOT_FOUND',
          `solution ${command.solutionId} holds no version ${command.solutionVersionId}`,
          'solutionVersionId',
        ),
      );
    }

    const approval = await this.deps.reviews.findApprovalFor('solution_version', command.solutionVersionId);
    if (!approval.ok) {
      return err(
        applicationError(
          'PreconditionFailed',
          'REVIEWER_SIGNATURE_MISSING',
          `solution version ${command.solutionVersionId} carries no approving review decision (INV-07)`,
          'reviewDecision',
        ),
      );
    }

    // D5, re-checked at publication rather than trusted from authoring time:
    // the item's key can change after the solution was written, and a solution
    // contradicting the key is the defect that generates answer-key challenges.
    const item = await this.deps.items.findById(solution.itemId);
    if (!item.ok) return err(fromContent(item.error));
    const target = item.value.versions.find(
      (candidate) => candidate.versionId === solution.targetItemVersionId,
    );
    if (target === undefined) {
      return err(
        applicationError(
          'NotFound',
          'VERSION_NOT_FOUND',
          `item ${solution.itemId} holds no version ${solution.targetItemVersionId}`,
          'targetItemVersionId',
        ),
      );
    }
    if (!solutionAgreesWithKey(version, target.responseSpec)) {
      return err(
        applicationError(
          'PreconditionFailed',
          'SOLUTION_DISAGREES_WITH_KEY',
          'the solution’s stated final answer no longer matches the item’s key',
          'solution.finalAnswerAssertion',
        ),
      );
    }

    const published = transitionSolution(solution, {
      transition: 'publish',
      versionId: command.solutionVersionId,
    });
    if (!published.ok) return err(fromContent(published.error));

    // No explanation text: a solution is the product's value and is
    // entitlement-gated above basic correctness (INV-08), and the outbox
    // drains to analytics.
    const event: SolutionPublished = {
      ...this.envelope(context),
      eventType: 'SolutionPublished',
      payload: {
        solutionId: solution.solutionId,
        solutionVersionId: version.versionId,
        itemId: solution.itemId,
        targetItemVersionId: solution.targetItemVersionId,
      },
    };

    const saved = await this.deps.solutions.save(published.value, [event]);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(context, this.name, 'SolutionVersion', command.solutionVersionId);
    return ok(saved.value);
  }
}

// ── Media asset ─────────────────────────────────────────────────────────────

export class SubmitMediaAssetForReviewHandler
  extends AuditedHandler
  implements Handler<SubmitMediaAssetForReview, MediaAsset>
{
  readonly name = 'SubmitMediaAssetForReview';
  readonly policy = SUBMIT_MEDIA_ASSET_FOR_REVIEW_POLICY;

  async handle(
    command: SubmitMediaAssetForReview,
    context: ApplicationContext,
  ): Promise<Result<MediaAsset, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.assets.findById(command.assetId);
    if (!found.ok) return err(fromContent(found.error));

    const submitted = transitionMediaAsset(found.value, { transition: 'submit_for_review' });
    if (!submitted.ok) return err(fromContent(submitted.error));

    const saved = await this.deps.assets.save(submitted.value);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(context, this.name, 'MediaAsset', command.assetId);
    return ok(saved.value);
  }
}

export class RecordMediaAssetReviewDecisionHandler
  extends AuditedHandler
  implements Handler<RecordMediaAssetReviewDecision, MediaAsset>
{
  readonly name = 'RecordMediaAssetReviewDecision';
  readonly policy = RECORD_MEDIA_ASSET_REVIEW_DECISION_POLICY;

  async handle(
    command: RecordMediaAssetReviewDecision,
    context: ApplicationContext,
  ): Promise<Result<MediaAsset, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.assets.findById(command.assetId);
    if (!found.ok) return err(fromContent(found.error));
    const asset = found.value;

    const version = asset.versions.find((candidate) => candidate.versionId === command.assetVersionId);
    if (version === undefined) {
      return err(
        applicationError(
          'NotFound',
          'VERSION_NOT_FOUND',
          `asset ${command.assetId} holds no version ${command.assetVersionId}`,
          'assetVersionId',
        ),
      );
    }
    if (version.authoredBy.id === context.principal.id) {
      return err(
        applicationError(
          'RuleViolation',
          'REVIEWER_IS_AUTHOR',
          'the reviewer is the author of this version; self-review is prohibited (INV-12)',
          'reviewer',
        ),
      );
    }

    // A media asset carries alt text and a long description, which are the
    // accessibility contract ACC-03 makes — so it is reviewed like anything
    // else that reaches a student.
    const recorded = await this.recordDecision(
      context,
      'media_asset_version',
      command.assetVersionId,
      command.outcome,
      command.justification,
    );
    if (!recorded.ok) return err(recorded.error);

    const moved = transitionMediaAsset(asset, { transition: transitionFor(command.outcome) });
    if (!moved.ok) return err(fromContent(moved.error));

    const saved = await this.deps.assets.save(moved.value);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(
      context,
      this.name,
      'MediaAssetVersion',
      command.assetVersionId,
      command.justification,
    );
    return ok(saved.value);
  }
}

export class PublishMediaAssetVersionHandler
  extends AuditedHandler
  implements Handler<PublishMediaAssetVersion, MediaAsset>
{
  readonly name = 'PublishMediaAssetVersion';
  readonly policy = PUBLISH_MEDIA_ASSET_VERSION_POLICY;

  async handle(
    command: PublishMediaAssetVersion,
    context: ApplicationContext,
  ): Promise<Result<MediaAsset, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.assets.findById(command.assetId);
    if (!found.ok) return err(fromContent(found.error));
    const asset = found.value;

    const version = asset.versions.find((candidate) => candidate.versionId === command.assetVersionId);
    if (version === undefined) {
      return err(
        applicationError(
          'NotFound',
          'VERSION_NOT_FOUND',
          `asset ${command.assetId} holds no version ${command.assetVersionId}`,
          'assetVersionId',
        ),
      );
    }

    const approval = await this.deps.reviews.findApprovalFor('media_asset_version', command.assetVersionId);
    if (!approval.ok) {
      return err(
        applicationError(
          'PreconditionFailed',
          'REVIEWER_SIGNATURE_MISSING',
          `asset version ${command.assetVersionId} carries no approving review decision (INV-07)`,
          'reviewDecision',
        ),
      );
    }

    // M3-27's checksum, re-read here. The failure it catches is an object
    // swapped behind its key after review — a figure that passed inspection
    // and is not the figure a student sees.
    const unchanged = await checkStoredObjectUnchanged(this.deps.store, version);
    if (!unchanged.ok) return err(unchanged.error);

    const published = transitionMediaAsset(asset, {
      transition: 'publish',
      versionId: command.assetVersionId,
    });
    if (!published.ok) return err(fromContent(published.error));

    const event: MediaAssetPublished = {
      ...this.envelope(context),
      eventType: 'MediaAssetPublished',
      payload: {
        assetId: asset.assetId,
        assetVersionId: version.versionId,
        assetType: asset.assetType,
        mimeType: version.mimeType,
      },
    };

    const saved = await this.deps.assets.save(published.value, [event]);
    if (!saved.ok) return err(fromContent(saved.error));

    await this.writeAudit(context, this.name, 'MediaAssetVersion', command.assetVersionId);
    return ok(saved.value);
  }
}

/** Exported so `latestMediaVersionOf` has a caller in the surface that lists them. */
export { latestMediaVersionOf };
