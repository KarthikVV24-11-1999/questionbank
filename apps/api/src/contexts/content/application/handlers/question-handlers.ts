import { err, ok, type Result } from '../../domain/result.js';
import { latestVersionOf, publishVersion, transitionItem, type Item } from '../../domain/item.js';
import { checkPublishable } from '../../domain/publication-preconditions.js';
import { createReviewDecision, toReviewerSignature, type ReviewOutcome } from '../../domain/review-decision.js';
import { assertDecisionEvidenceComplete } from '../../domain/review/decision-evidence.js';
import { exactHash, fingerprintFactsOf, normalizedText, skeletonHash } from '../../domain/review/fingerprint.js';
import { transitionSolution, type SolutionVersion } from '../../domain/solution.js';
import type { ItemVersion } from '../../domain/item-version.js';
import { primaryTagOf } from '../../domain/taxonomy-tag.js';
import type { ItemPublished, SolutionPublished } from '../../domain/events/content-events.js';
import { isKeyAcceptedByExecutor } from '../answer-key-projection.js';
import { solutionAgreesWithKey } from '../final-answer-agreement.js';
import { applicationError, authorize, authorizeDraftAccess, authorizeQuestionAccess, policy, type ApplicationError } from '../authorization.js';
import type { Handler } from '../handler-registry.js';
import type { ApplicationContext } from '../ports.js';
import { ROLES } from '../../../../platform/auth/roles.js';
import { accessFactsOf } from '../queries/authoring-queries.js';
import { AuditedHandler, fromContent, transitionFor } from './lifecycle-handlers.js';

/**
 * A question and its worked solution move together (DEC-M8-44).
 *
 * They are two aggregates with a lifecycle each, and the routes that already exist act on one at a time, so a question could be in review while its solution was a draft, and
 * publication needed the solution published first by a second call. A teacher thinks of one thing. These three commands act on both in one request and one transaction: either
 * the question and its solution both move, or neither does. The separate routes stay, for what already uses them.
 *
 * Every rule is the one the single routes enforce; what is new is only that they are asked together, and the three refusals below that the single routes could not make because
 * they could not see the other half.
 */

export const SUBMIT_QUESTION_FOR_REVIEW_POLICY = policy('SubmitQuestionForReview', [ROLES.author, ROLES.contentOps]);
export const DECIDE_ON_QUESTION_POLICY = policy('DecideOnQuestion', [ROLES.reviewer, ROLES.contentOps]);
/** Publication changes what students see, so it asks for the password typed again (ADR-0067). */
export const PUBLISH_QUESTION_POLICY = policy('PublishQuestion', [ROLES.contentOps], true);

/** The solution's last word must be the answer the question marks correct: a reviewer should not be the first to find they differ, and nor should publication. */
function disagreement(solutionVersion: SolutionVersion, version: ItemVersion): ApplicationError | undefined {
  return solutionAgreesWithKey(solutionVersion, version.responseSpec)
    ? undefined
    : applicationError('Validation', 'SOLUTION_DISAGREES_WITH_KEY', 'The solution gives a different final answer from the one marked correct. Change one so that they agree.', 'solution.finalAnswerAssertion');
}

export interface SubmitQuestionForReview {
  readonly itemId: string;
}

export interface DecideOnQuestion {
  readonly itemId: string;
  readonly itemVersionId: string;
  readonly outcome: ReviewOutcome;
  readonly justification?: string;
  readonly candidatesShownIds: readonly string[];
  readonly reasonCode?: string;
  readonly duplicateOfItemId?: string;
  readonly assignmentId?: string;
}

export interface PublishQuestion {
  readonly itemId: string;
  readonly itemVersionId: string;
}

/**
 * Submitting: the question and its solution go into review together, and the question is fingerprinted in the same transaction. A question with no solution is refused with a reason,
 * because a reviewer cannot judge an answer key without the working behind it, and a student is owed an explanation.
 *
 * The fingerprint is written here and not by a sweep that nothing ran: the duplicate check compares fingerprints, and form assembly leaves out any published version without one.
 */
export class SubmitQuestionForReviewHandler extends AuditedHandler implements Handler<SubmitQuestionForReview, Item> {
  readonly name = 'SubmitQuestionForReview';
  readonly policy = SUBMIT_QUESTION_FOR_REVIEW_POLICY;

  /**
   * A question with an equation that cannot be drawn is sent back to its author, not on to a reviewer who would approve it and meet the refusal only at publication. Every body a student
   * reads is drawn here, on every surface publication draws it on: the question, each option and each step of the solution.
   */
  private async unreadableEquation(version: ItemVersion, solution: SolutionVersion): Promise<ApplicationError | undefined> {
    const options = (version.responseSpec as { options?: ReadonlyArray<{ body: ItemVersion['stem'] }> }).options ?? [];
    const bodies: ReadonlyArray<readonly [string, ItemVersion['stem']]> = [
      ['stem', version.stem],
      ...options.map((option, index) => [`options.${index}`, option.body] as const),
      ...solution.steps.map((step, index) => [`solution.steps.${index}`, step.body as ItemVersion['stem']] as const),
    ];
    for (const [location, body] of bodies) {
      const verdict = await this.deps.renderer.validate({ ...version, stem: body });
      if (verdict.failures.length > 0) return applicationError('Validation', 'EQUATION_UNREADABLE', 'An equation could not be drawn.', location);
    }
    return undefined;
  }

  async handle(command: SubmitQuestionForReview, context: ApplicationContext): Promise<Result<Item, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.items.findById(command.itemId);
    if (!found.ok) return err(fromContent(found.error));
    const item = found.value;
    const version = latestVersionOf(item);

    const owns = authorizeDraftAccess(version.authoredBy.id, context);
    if (!owns.ok) return err(owns.error);

    const solution = await this.deps.solutions.findForItemVersion(version.versionId);
    if (!solution.ok) {
      if (solution.error.kind !== 'NotFound') return err(fromContent(solution.error));
      return err(applicationError('Validation', 'SOLUTION_REQUIRED', 'A question needs its worked solution before it goes for review.', 'solution'));
    }

    const disagrees = disagreement(solution.value.versions[solution.value.versions.length - 1]!, version);
    if (disagrees !== undefined) return err(disagrees);

    const unreadable = await this.unreadableEquation(version, solution.value.versions[solution.value.versions.length - 1]!);
    if (unreadable !== undefined) return err(unreadable);

    const submittedItem = transitionItem(item, { transition: 'submit_for_review' });
    if (!submittedItem.ok) return err(fromContent(submittedItem.error));
    const submittedSolution = transitionSolution(solution.value, { transition: 'submit_for_review' });
    if (!submittedSolution.ok) return err(fromContent(submittedSolution.error));

    const facts = fingerprintFactsOf(version.stem, version.responseSpec);
    const fingerprint = {
      itemId: item.itemId,
      itemVersionId: version.versionId,
      // set when the draft was made, from the author's own subject; a question with none is refused rather than filed under a word nobody chose
      subject: item.authoringSubject ?? 'unclassified',
      exactHash: exactHash(facts),
      skeletonHash: skeletonHash(facts),
      normalizedText: normalizedText(facts),
      computedAt: this.deps.clock.now().toISOString(),
    };

    const written = await this.deps.transactions.run(async (tx) => {
      const savedItem = await this.deps.items.save(submittedItem.value, [], tx);
      if (!savedItem.ok) return savedItem;
      const savedSolution = await this.deps.solutions.save(submittedSolution.value, [], tx);
      if (!savedSolution.ok) return savedSolution;
      const savedFingerprint = await this.deps.fingerprints.save(fingerprint, tx);
      if (!savedFingerprint.ok) return savedFingerprint;
      return savedItem;
    });
    if (!written.ok) return err(fromContent(written.error));

    await this.writeAudit(context, this.name, 'Item', command.itemId);
    return ok(written.value);
  }
}

/**
 * Deciding: one outcome for the question and its solution, recorded against each version and driving both lifecycles, in one transaction. The reviewer must be able to open the
 * question (in review, in their subject, not theirs), and may be neither the author of the question nor of its solution: nobody approves their own work by this route or any other (INV-12).
 */
export class DecideOnQuestionHandler extends AuditedHandler implements Handler<DecideOnQuestion, Item> {
  readonly name = 'DecideOnQuestion';
  readonly policy = DECIDE_ON_QUESTION_POLICY;

  async handle(command: DecideOnQuestion, context: ApplicationContext): Promise<Result<Item, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.items.findById(command.itemId);
    if (!found.ok) return err(fromContent(found.error));
    const item = found.value;
    const version = item.versions.find((candidate) => candidate.versionId === command.itemVersionId);
    if (version === undefined) {
      return err(applicationError('NotFound', 'VERSION_NOT_FOUND', `item ${command.itemId} holds no version ${command.itemVersionId}`, 'itemVersionId'));
    }

    // Before anything is said about the content of the question, whether this person may see it at all.
    const access = authorizeQuestionAccess(accessFactsOf(item), context);
    if (!access.ok) return err(access.error);

    const evidence = assertDecisionEvidenceComplete(
      {
        outcome: command.outcome,
        reviewer: context.principal,
        ...(command.reasonCode === undefined ? {} : { reasonCode: command.reasonCode }),
        ...(command.duplicateOfItemId === undefined ? {} : { duplicateOfItemId: command.duplicateOfItemId }),
        candidatesShownIds: command.candidatesShownIds,
      },
      { authoredBy: version.authoredBy, ...(version.editedBy === undefined ? {} : { editedBy: version.editedBy }) },
    );
    if (!evidence.ok) return err(fromContent(evidence.error));

    const solution = await this.deps.solutions.findForItemVersion(command.itemVersionId);
    if (!solution.ok) {
      if (solution.error.kind !== 'NotFound') return err(fromContent(solution.error));
      return err(applicationError('Validation', 'SOLUTION_REQUIRED', 'A question needs its worked solution before it can be decided on.', 'solution'));
    }
    const solutionVersion = solution.value.versions[solution.value.versions.length - 1]!;
    if (solutionVersion.authoredBy.id === context.principal.id) {
      return err(applicationError('RuleViolation', 'REVIEWER_IS_AUTHOR', 'the reviewer is the author of this solution; self-review is prohibited (INV-12)', 'reviewer'));
    }

    if (command.outcome === 'approve') {
      const disagrees = disagreement(solutionVersion, version);
      if (disagrees !== undefined) return err(disagrees);
    }

    const decidedAt = this.deps.clock.now().toISOString();
    const itemDecision = createReviewDecision({
      decisionId: this.deps.identifiers.next(),
      ownerType: 'item_version',
      ownerVersionId: command.itemVersionId,
      reviewer: context.principal,
      outcome: command.outcome,
      ...(command.justification === undefined ? {} : { justification: command.justification }),
      decidedAt,
      ...(command.reasonCode === undefined ? {} : { reasonCode: command.reasonCode }),
      ...(command.duplicateOfItemId === undefined ? {} : { duplicateOfItemId: command.duplicateOfItemId }),
      candidatesShownIds: command.candidatesShownIds,
    });
    if (!itemDecision.ok) return err(fromContent(itemDecision.error));
    const solutionDecision = createReviewDecision({
      decisionId: this.deps.identifiers.next(),
      ownerType: 'solution_version',
      ownerVersionId: solutionVersion.versionId,
      reviewer: context.principal,
      outcome: command.outcome,
      ...(command.justification === undefined ? {} : { justification: command.justification }),
      decidedAt,
    });
    if (!solutionDecision.ok) return err(fromContent(solutionDecision.error));

    // Both lifecycles are asked in memory before anything is written: a pair that cannot both move is refused without a transaction.
    const movedItem = transitionItem(item, { transition: transitionFor(command.outcome) });
    if (!movedItem.ok) return err(fromContent(movedItem.error));
    const movedSolution = transitionSolution(solution.value, { transition: transitionFor(command.outcome) });
    if (!movedSolution.ok) return err(fromContent(movedSolution.error));

    const written = await this.deps.transactions.run(async (tx) => {
      const recordedItem = await this.deps.reviews.record(itemDecision.value, command.assignmentId, tx);
      if (!recordedItem.ok) return recordedItem;
      const recordedSolution = await this.deps.reviews.record(solutionDecision.value, undefined, tx);
      if (!recordedSolution.ok) return recordedSolution;
      const savedSolution = await this.deps.solutions.save(movedSolution.value, [], tx);
      if (!savedSolution.ok) return savedSolution;
      return this.deps.items.save(movedItem.value, [], tx);
    });
    if (!written.ok) return err(fromContent(written.error));

    await this.writeAudit(context, this.name, 'ItemVersion', command.itemVersionId, command.justification);
    return ok(written.value);
  }
}

/**
 * Publishing: the solution and the question go live together, so a student is never given a question whose explanation is not there, and an explanation never goes live for a
 * question that was refused. Every precondition the single routes hold is held here, and one more: the question has been fingerprinted, which submitting does.
 */
export class PublishQuestionHandler extends AuditedHandler implements Handler<PublishQuestion, Item> {
  readonly name = 'PublishQuestion';
  readonly policy = PUBLISH_QUESTION_POLICY;

  async handle(command: PublishQuestion, context: ApplicationContext): Promise<Result<Item, ApplicationError>> {
    const permitted = authorize(this.policy, context);
    if (!permitted.ok) return err(permitted.error);

    const found = await this.deps.items.findById(command.itemId);
    if (!found.ok) return err(fromContent(found.error));
    const item = found.value;
    const version = item.versions.find((candidate) => candidate.versionId === command.itemVersionId);
    if (version === undefined) {
      return err(applicationError('NotFound', 'VERSION_NOT_FOUND', `item ${command.itemId} holds no version ${command.itemVersionId}`, 'itemVersionId'));
    }

    const fingerprint = await this.deps.fingerprints.findByItemVersionId(command.itemVersionId);
    if (!fingerprint.ok) return err(fromContent(fingerprint.error));
    if (fingerprint.value === undefined) {
      return err(applicationError('PreconditionFailed', 'FINGERPRINT_MISSING', 'This question has not been checked for duplicates, so it cannot be published.', 'fingerprint'));
    }

    // D136: a version a reviewer edited has no solution aimed at it yet, and is told so here.
    const solution = await this.deps.solutions.findForItemVersion(command.itemVersionId);
    if (!solution.ok) {
      if (solution.error.kind !== 'NotFound') return err(fromContent(solution.error));
      return err(applicationError('PreconditionFailed', 'SOLUTION_REQUIRED', 'A question needs its worked solution before it can be published.', 'solution'));
    }
    const solutionVersion = solution.value.versions[solution.value.versions.length - 1]!;

    const solutionApproval = await this.deps.reviews.findApprovalFor('solution_version', solutionVersion.versionId);
    if (!solutionApproval.ok) {
      return err(applicationError('PreconditionFailed', 'REVIEWER_SIGNATURE_MISSING', `solution version ${solutionVersion.versionId} carries no approving review decision (INV-07)`, 'reviewDecision'));
    }
    if (!solutionAgreesWithKey(solutionVersion, version.responseSpec)) {
      return err(applicationError('PreconditionFailed', 'SOLUTION_DISAGREES_WITH_KEY', 'the solution’s stated final answer no longer matches the item’s key', 'solution.finalAnswerAssertion'));
    }
    const publishedSolution = transitionSolution(solution.value, { transition: 'publish', versionId: solutionVersion.versionId });
    if (!publishedSolution.ok) return err(fromContent(publishedSolution.error));

    // The facts the domain decides on, with the solution as it will be once this transaction commits: it is not published yet, and publishing it first by another call is what this replaces.
    const approval = await this.deps.reviews.findApprovalFor('item_version', version.versionId);
    const signature = approval.ok ? toReviewerSignature(approval.value) : undefined;
    const renderVerdict = await this.deps.renderer.validate(version);
    const publishable = checkPublishable(item, version, {
      ...(signature === undefined ? {} : { signature }),
      solution: { solutionVersionId: solutionVersion.versionId, targetItemVersionId: version.versionId, agreesWithKey: true },
      renderVerdict,
      answerSpecificationAccepted: isKeyAcceptedByExecutor(version.responseSpec),
      asOf: this.deps.clock.now().toISOString(),
    });
    if (!publishable.ok) {
      return err(applicationError(publishable.error.kind, publishable.error.code, publishable.error.message, publishable.error.location, publishable.error.unmet));
    }
    const published = publishVersion(item, { versionId: command.itemVersionId, preconditionsSatisfied: true });
    if (!published.ok) return err(fromContent(published.error));

    const primaryTag = primaryTagOf(version.taxonomyTags);
    const itemEvent: ItemPublished = {
      ...this.envelope(context),
      eventType: 'ItemPublished',
      payload: {
        itemId: item.itemId,
        itemVersionId: version.versionId,
        itemType: version.itemType,
        versionNo: version.versionNo,
        sourceType: version.provenance.sourceType,
        // the precondition guarantees a primary tag
        primaryConceptIdentityId: primaryTag!.conceptIdentityId,
        taxonomyVersionId: primaryTag!.taxonomyVersionId,
      },
    };
    const solutionEvent: SolutionPublished = {
      ...this.envelope(context),
      eventType: 'SolutionPublished',
      payload: { solutionId: solution.value.solutionId, solutionVersionId: solutionVersion.versionId, itemId: item.itemId, targetItemVersionId: version.versionId },
    };

    const written = await this.deps.transactions.run(async (tx) => {
      const savedSolution = await this.deps.solutions.save(publishedSolution.value, [solutionEvent], tx);
      if (!savedSolution.ok) return savedSolution;
      return this.deps.items.save(published.value, [itemEvent], tx);
    });
    if (!written.ok) return err(fromContent(written.error));

    await this.writeAudit(context, this.name, 'ItemVersion', command.itemVersionId);
    return ok(written.value);
  }
}
