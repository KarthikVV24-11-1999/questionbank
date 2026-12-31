import type { PrincipalRef } from '@questionbank/domain-types';
import type { Result } from './result.js';
import type { ContentError } from './content-error.js';
import type { LifecycleState } from './item-lifecycle.js';
import type { Item } from './item.js';
import type { ItemVersion } from './item-version.js';
import type { MediaAsset, MediaAssetVersion } from './media-asset.js';
import type { ContentEvent, ItemReviewEscalated } from './events/content-events.js';
import type { ReviewDecision, ReviewedOwnerType } from './review-decision.js';
import type { ReviewAssignment } from './review/review-assignment.js';
import type { Solution, SolutionVersion } from './solution.js';
import type { Stimulus, StimulusVersion } from './stimulus.js';

/**
 * What the application layer needs from persistence, declared by the domain so
 * the dependency points inward. Infrastructure implements these; nothing here
 * knows that Postgres exists.
 *
 * **Every `save` takes the events the change produces**, and writes them in the
 * same transaction as the aggregate (§9 rule 4, P4). Write-then-publish loses
 * the event whenever the process dies between the two, and the two orderings
 * are indistinguishable in a code review — so the transaction is not something
 * a caller can forget to join.
 */

export type RepositoryError = ContentError<'CONFLICT' | 'NOT_FOUND' | 'PERSISTENCE_REJECTED'>;

/**
 * Opaque handle to an in-flight Postgres transaction, threaded through
 * repository writes that must commit or roll back together (M4-28).
 *
 * Domain declares only this marker shape — no `pg` import, so F2 holds —
 * and constructs nothing: `infrastructure/transaction-runner.ts` is the one
 * place a `TransactionContext` is ever created or unwrapped. A repository
 * method that accepts one is opting into an externally managed transaction;
 * omitting it keeps that method's own self-contained connect/BEGIN/COMMIT,
 * exactly as before this existed.
 */
export interface TransactionContext {
  readonly kind: 'TransactionContext';
}

export interface ItemRepository {
  /**
   * One aggregate, one transaction (§10): the item, every version, and each
   * version's options, matching members and pairs, numeric specification,
   * tags, provenance and licensing.
   *
   * `tx`, when supplied, threads an externally managed transaction through
   * instead of opening this method's own (M4-28) — the caller owns commit
   * and rollback, and this call neither connects nor releases a client.
   */
  save(
    item: Item,
    events?: readonly ContentEvent[],
    tx?: TransactionContext,
  ): Promise<Result<Item, RepositoryError>>;

  findById(itemId: string): Promise<Result<Item, RepositoryError>>;

  /**
   * Discards a draft (FR-TCH-06 rule 3). Permanent from every read path — the
   * row is retained only so the audit record has something to name, and the
   * database refuses the call for anything that is not an unpublished draft
   * (`item_only_drafts_are_deleted`).
   */
  deleteDraft(itemId: string): Promise<Result<true, RepositoryError>>;

  /** FR-TCH-06 rule 1 — drafts are visible only to their author and Content Ops. */
  findDraftsByAuthor(authorId: string): Promise<Result<readonly Item[], RepositoryError>>;

  /**
   * Every question a person wrote, in whatever state it is in, newest change first. Authorship is the latest version's, as it is for the queue, so a question another person
   * edited and sent back is still its author's to see. `findDraftsByAuthor` keeps answering for drafts alone.
   */
  findByAuthor(authorId: string): Promise<Result<readonly Item[], RepositoryError>>;

  /** Every question in one lifecycle state, oldest first: what is approved and waiting, for the person who publishes. */
  findByState(state: LifecycleState, limit: number): Promise<Result<readonly Item[], RepositoryError>>;

  /** Takes a question off its author's own list. It is not deleted: it, its versions and what reviewers said of it stay. */
  removeFromAuthorsList(itemId: string): Promise<Result<true, RepositoryError>>;

  /** The questions that are live for students or have been stopped, newest change first, those whose words hold `text`, a page at a time, with how many there are. */
  findLive(criteria: { readonly text: string; readonly limit: number; readonly offset: number; readonly subject?: string; readonly topics?: readonly string[] }): Promise<Result<{ readonly items: readonly Item[]; readonly total: number }, RepositoryError>>;

  /** The version students see, or `NotFound` when nothing is published. */
  findPublishedVersion(itemId: string): Promise<Result<ItemVersion, RepositoryError>>;

  /**
   * Which items pin this stimulus version — the supplied fact FR-TCH-03 rule 3
   * consumes at `transitionStimulus`.
   *
   * It lives here rather than on `StimulusRepository` because it counts
   * *items*, and one query with one implementation is worth more than putting
   * it where its caller happens to sit.
   */
  countPublishedItemsUsingStimulusVersion(
    stimulusVersionId: string,
  ): Promise<Result<number, RepositoryError>>;

  /**
   * The review queue's candidate source (M4-16). `ListMyDrafts` is
   * author-scoped; nothing else lists submitted work. Returns only items
   * whose `lifecycleState` is `in_review` — the state restriction is a
   * `WHERE`, not a filter applied after the fact, so a caller cannot widen
   * it by accident.
   *
   * `excludeAuthorId` is the source-level half of INV-12 (M4-04 re-checks
   * after selection, the same discipline the claim predicate uses). Paged by
   * a stable keyset on `item_id` — never `OFFSET`, which a concurrent insert
   * shifts under a page boundary — so `nextCursor` names the last id this
   * page returned and a later page never duplicates or skips a row.
   */
  findSubmittedForReview(
    criteria: SubmittedForReviewCriteria,
  ): Promise<Result<SubmittedForReviewPage, RepositoryError>>;
}

export interface SubmittedForReviewCriteria {
  readonly subject?: string;
  readonly excludeAuthorId?: string;
  readonly limit: number;
  readonly cursor?: string;
}

export interface SubmittedForReviewPage {
  readonly items: readonly Item[];
  readonly nextCursor?: string;
}

export interface ReviewDecisionRepository {
  /**
   * Append-only. A reviewer who changes their mind records a second decision,
   * because the history is what FR-TCH-09 rule 1 needs when comments have to
   * persist against the version they addressed.
   *
   * One transaction, one schema, one pool (M4-19): the decision row, its
   * `candidatesShownIds` as rows in `review_candidate_shown`, and — when
   * `claimedAssignmentId` is supplied — that assignment's transition to
   * `decided`, all commit together or none does. `claimedAssignmentId` is
   * optional because not every reviewed owner type has a claim behind it yet
   * (M4-18's claim exists for items only); omitting it writes the decision
   * and its candidate rows with no assignment side effect.
   *
   * `tx`, when supplied, threads an externally managed transaction through
   * instead of opening this method's own (M4-28) — same discipline as
   * `ItemRepository.save`'s `tx` parameter, and for the same reason: the
   * decision, its candidate rows, the assignment's transition and the
   * lifecycle transition this decision drives all commit together or none
   * does.
   */
  record(
    decision: ReviewDecision,
    claimedAssignmentId?: string,
    tx?: TransactionContext,
  ): Promise<Result<ReviewDecision, RepositoryError>>;

  /** Every decision against an item version, most recent first — `findAllFor('item_version', …)` under a name M4-33 reads more easily. */
  findByItemVersion(itemVersionId: string): Promise<Result<readonly ReviewDecision[], RepositoryError>>;

  /** A reviewer's decisions within an instant range, oldest first — the throughput instrument's source (M4-33). */
  findByReviewer(
    reviewerId: string,
    range: { readonly from: string; readonly to: string },
  ): Promise<Result<readonly ReviewDecision[], RepositoryError>>;

  /** Every decision within an instant range, across every reviewer, oldest first — the throughput instrument's aggregate source (M4-33). */
  findWithinRange(
    range: { readonly from: string; readonly to: string },
  ): Promise<Result<readonly ReviewDecision[], RepositoryError>>;

  /**
   * The most recent **approving** decision for a version — the signature
   * M3-11's precondition consumes, or nothing.
   *
   * Keyed on the version rather than the item: an approval of version 1 says
   * nothing about version 2, whose key may differ (INV-07).
   */
  findApprovalFor(
    ownerType: ReviewedOwnerType,
    ownerVersionId: string,
  ): Promise<Result<ReviewDecision, RepositoryError>>;

  /** Every decision for a version, most recent first. */
  findAllFor(
    ownerType: ReviewedOwnerType,
    ownerVersionId: string,
  ): Promise<Result<readonly ReviewDecision[], RepositoryError>>;
}

/**
 * Column-derived priority within the candidate set (M4-18, reconciled M4-46).
 * `domain/review/queue-ordering.ts` (M4-03) is the **specification** three of
 * these four terms are checked against — escalated, concept batch and
 * oldest, in that precedence. Not the fourth: **confidence is `Fail —
 * blocked`**, since M3's validation findings are never persisted and
 * `duplicateCandidateCount` depends on a fingerprint that (M4-32) does not
 * exist until after the claim commits. Computing confidence in the
 * application layer before the claim would mean a second connection
 * deciding order ahead of `claimNext`'s own locking statement — exactly the
 * SELECT-then-INSERT race M4-18 exists to close.
 *
 * `'escalated_first'` is **derived** from `state_entered_at` and
 * `escalateAfterHours` — never read from `content.review_escalation`, which
 * only the unscheduled sweep (M4-31) populates and would silently degrade
 * this to `'oldest_first'` in any real deployment. `review_escalation`
 * remains the record of "Content Ops was notified", not "this item is
 * overdue" (DEC-M4-1).
 */
export type ReviewClaimOrdering = 'escalated_first' | 'oldest_first';

export interface ClaimNextReviewAssignment {
  readonly subject: string;
  readonly reviewer: PrincipalRef;
  readonly ordering: ReviewClaimOrdering;
  readonly now: string;
  readonly leaseExpiresAt: string;
  /**
   * `ReviewPolicy.escalateAfterHours`, supplied by the caller — thresholds
   * live in typed config (F16), never as a SQL literal. Read only when
   * `ordering === 'escalated_first'`.
   */
  readonly escalateAfterHours: number;
  /** Versions the reviewer has passed over for now: they are not handed to them again while they say so. */
  readonly skip?: readonly string[];
}

export interface ReviewAssignmentRepository {
  /** How many questions of a subject wait for this reviewer, the one they hold included, how long the oldest has waited, and whether they hold one. */
  countWaitingFor(reviewerId: string, subject: string, now: string): Promise<Result<{ readonly waiting: number; readonly oldestSince?: string; readonly held: boolean }, RepositoryError>>;

  /**
   * The one piece of concurrency in this milestone that can silently be
   * wrong (M4-18). One statement: `SELECT … FOR UPDATE SKIP LOCKED` over the
   * candidate set, then the assignment INSERT, in the same transaction — not
   * a read followed by a separate write, which races.
   *
   * Self-review is excluded twice, on purpose. The predicate excludes the
   * version's author; it does not reach `editedBy` (approve-with-edits,
   * M4-15), because a version's editor is a fact this query does not carry
   * inline the way `authoredBy` is. The re-check after selection, `assertAssignable`
   * (M4-04, INV-12), reads the whole candidate and catches that case for
   * real — not a redundant check, the one that actually closes the hole.
   *
   * `NOT_FOUND` when the candidate set is empty; a self-review the re-check
   * catches is `PERSISTENCE_REJECTED`, since `RepositoryError`'s code union
   * has no fourth member to name it more precisely.
   */
  claimNext(criteria: ClaimNextReviewAssignment): Promise<Result<ReviewAssignment, RepositoryError>>;

  /**
   * Content Ops' push path (M4-27, DEC-M4-9) — the only other way an
   * assignment is created. Names the reviewer directly rather than selecting
   * a candidate, but the invariant is the same: `NOT_FOUND` when the version
   * does not exist, `CONFLICT` when it already carries a live claim (the
   * partial unique index, the same one `claimNext` relies on), and a
   * self-review re-check — `assertAssignable` against `authoredBy`/`editedBy`
   * loaded fresh, on the same terms `claimNext` uses — before the row is
   * written.
   */
  assign(criteria: AssignReview): Promise<Result<ReviewAssignment, RepositoryError>>;

  /** Optimistic concurrency on `aggregate_version`; a stale write is `Conflict`. */
  release(
    assignmentId: string,
    at: string,
    expectedVersion: number,
  ): Promise<Result<ReviewAssignment, RepositoryError>>;

  /**
   * Pushes `leaseExpiresAt` forward on a live claim, in place — the one
   * update the M4-21 trigger permits without a state transition (M4-27's own
   * migration). `newLeaseExpiresAt` must be strictly later than the stored
   * one, or the trigger itself refuses the write as `PERSISTENCE_REJECTED`;
   * how far forward is a decision `ReviewPolicy` makes at the application
   * layer, never this method's to compute. Optimistic on `aggregate_version`,
   * same as `release`; a stale write, or one against an assignment that is no
   * longer `claimed`, is `Conflict`.
   */
  extendLease(
    assignmentId: string,
    newLeaseExpiresAt: string,
    expectedVersion: number,
  ): Promise<Result<ReviewAssignment, RepositoryError>>;

  /** Every lease past expiry, released in one statement. Idempotent: a second run finds nothing left to release. */
  releaseExpired(now: string): Promise<Result<readonly ReviewAssignment[], RepositoryError>>;

  findById(assignmentId: string): Promise<Result<ReviewAssignment, RepositoryError>>;

  /** The claim this reviewer still holds in this subject, if any: what they are shown again when they ask for the next question and already have one. */
  findLiveClaimBy(reviewerId: string, subject: string, now: string): Promise<Result<ReviewAssignment | undefined, RepositoryError>>;

  /**
   * Whether a **live** claim exists for this item version, as of `now` — an
   * expired lease is not begun work (FR-TCH-08 rule 2, M4-30).
   *
   * `tx` is not optional, unlike `save`/`record`'s. This read is meaningless
   * outside a transaction: it locks the same `content.item_version` row
   * `claimNext`'s own `FOR UPDATE OF v SKIP LOCKED` locks, **without**
   * `SKIP LOCKED`, so a concurrent claim and a concurrent call to this
   * method block behind each other rather than racing past — whichever
   * transaction reaches the row first decides the other's answer. That is
   * the property that makes a claim and a withdrawal in overlapping
   * transactions resolve to exactly one winner, which neither a port
   * nor a read-only projection could promise on its own (W4, superseded).
   */
  hasLiveClaim(itemVersionId: string, now: string, tx: TransactionContext): Promise<Result<boolean, RepositoryError>>;
}

export interface AssignReview {
  readonly itemVersionId: string;
  readonly subject: string;
  readonly reviewer: PrincipalRef;
  readonly now: string;
  readonly leaseExpiresAt: string;
}

/**
 * The duplicate-detection cache (M4-09/M4-20, DEC-M4-2). One row per item
 * version, recomputed and replaced — `save` upserts, there is no history.
 */
export interface ItemFingerprintRecord {
  readonly itemId: string;
  readonly itemVersionId: string;
  readonly subject: string;
  readonly exactHash: string;
  readonly skeletonHash: string;
  readonly normalizedText: string;
  readonly computedAt: string;
}

export interface FingerprintRepository {
  /** Writes or rewrites a version's fingerprint. With `tx`, in the caller's transaction, so a fingerprint is written with the submission it belongs to. */
  save(fingerprint: ItemFingerprintRecord, tx?: TransactionContext): Promise<Result<true, RepositoryError>>;

  /**
   * Whether this item version already has a fingerprint on record — the
   * check the claimed item's payload-building read (M4-32,
   * `ClaimNextForReviewHandler`) makes before computing one, so an
   * already-fingerprinted version is never re-hashed on every claim.
   * `undefined`, not an error, when there is none yet.
   */
  findByItemVersionId(itemVersionId: string): Promise<Result<ItemFingerprintRecord | undefined, RepositoryError>>;

  /** Exact-match, B-tree backed — authoritative, never touches the trigram index. */
  findByExactHash(subject: string, exactHash: string): Promise<Result<readonly ItemFingerprintRecord[], RepositoryError>>;

  /** Exact-match, B-tree backed — authoritative, never touches the trigram index. */
  findBySkeletonHash(
    subject: string,
    skeletonHash: string,
  ): Promise<Result<readonly ItemFingerprintRecord[], RepositoryError>>;

  /**
   * Recall-widening only (DEC-M4-2) — narrowed by the trigram GIN index when
   * `pg_trgm` is installed, by a full scan of the subject's fingerprints
   * when it is not. Both paths score and rank identically, in-repo, via
   * `domain/review/trigram.ts` — the index only decides which rows reach
   * that scoring, never the ranking itself, so the two paths return the
   * same candidates.
   */
  findSimilarCandidates(
    subject: string,
    normalizedText: string,
    limit: number,
  ): Promise<Result<readonly { readonly fingerprint: ItemFingerprintRecord; readonly similarity: number }[], RepositoryError>>;
}

export interface MediaAssetRepository {
  /** One aggregate, one transaction: the asset, its versions and their licensing. */
  save(asset: MediaAsset, events?: readonly ContentEvent[]): Promise<Result<MediaAsset, RepositoryError>>;

  findById(assetId: string): Promise<Result<MediaAsset, RepositoryError>>;

  findPublishedVersion(assetId: string): Promise<Result<MediaAssetVersion, RepositoryError>>;

  /** The media library (FR-QM-06), oldest first so the list is stable. */
  list(): Promise<Result<readonly MediaAsset[], RepositoryError>>;

  /**
   * How much **published** content references this asset version — the fact
   * FR-QM-06 rule 3 consumes to refuse retirement.
   *
   * Spans items, stimuli and solutions in one query. Counting them separately
   * and adding would give three chances to forget one, and the answer that
   * matters is "is anything using it", not "how many of each".
   */
  countReferencingPublishedContent(
    assetVersionId: string,
  ): Promise<Result<number, RepositoryError>>;
}

export interface SolutionRepository {
  /** One aggregate, one transaction: the solution, its versions, steps, analyses and approaches. */
  save(solution: Solution, events?: readonly ContentEvent[], tx?: TransactionContext): Promise<Result<Solution, RepositoryError>>;

  findById(solutionId: string): Promise<Result<Solution, RepositoryError>>;

  /** The solution written for an item version in whatever state it is in, or `NotFound`. */
  findForItemVersion(itemVersionId: string): Promise<Result<Solution, RepositoryError>>;

  /**
   * The published solution for a specific item version — the supplied fact
   * M3-11's publication precondition consumes.
   *
   * Keyed on the *version*, not the item: a solution written for version 1
   * says nothing about version 2, whose key may differ (FR-TCH-04 rule 3).
   */
  findPublishedForItemVersion(
    itemVersionId: string,
  ): Promise<Result<SolutionVersion, RepositoryError>>;
}

export interface StimulusRepository {
  /** One aggregate, one transaction: the stimulus, its versions and their licensing. */
  save(stimulus: Stimulus, events?: readonly ContentEvent[]): Promise<Result<Stimulus, RepositoryError>>;

  findById(stimulusId: string): Promise<Result<Stimulus, RepositoryError>>;

  /** The version an item authored today would pin, or `NotFound`. */
  findPublishedVersion(stimulusId: string): Promise<Result<StimulusVersion, RepositoryError>>;
}

/** M4-31's sweep — the facts a new `review_escalation` row and its event need. */
export interface EscalateReviewVersion {
  readonly itemId: string;
  readonly itemVersionId: string;
  readonly subject: string;
  readonly reason: string;
  readonly escalatedAt: string;
}

export interface ReviewEscalationRepository {
  /**
   * Writes one `review_escalation` row and the `ItemReviewEscalated` event
   * it produces together, inside `tx` — both or neither (M4-31, same
   * discipline as `ReviewDecisionRepository.record`'s candidate rows).
   *
   * **Idempotent by construction, not by the caller's discipline.** When a
   * row for this item version already exists, nothing is written and this
   * returns `false`; a genuinely new escalation returns `true`. That
   * boolean is the only signal `SweepReviewAgeingHandler` needs to decide
   * whether anything just happened — a second sweep at the same instant
   * finds every already-escalated item answers `false` and emits nothing.
   */
  escalateIfNew(
    criteria: EscalateReviewVersion,
    event: ItemReviewEscalated,
    tx: TransactionContext,
  ): Promise<Result<boolean, RepositoryError>>;

  /**
   * When Content Ops was notified for each of these item versions — Tier-3-
   * dependent (M4-33): a version absent from the returned map has not
   * necessarily gone unnoticed, only that nothing has swept it yet (D36).
   * Never the answer to "is this item overdue" — `GetQueueHealth`'s overdue
   * list is derived from `ageState`, not from this.
   */
  findNotifiedAt(
    itemVersionIds: readonly string[],
  ): Promise<Result<ReadonlyMap<string, string>, RepositoryError>>;
}

/**
 * One row of the published catalogue: a published, non-retired item's current
 * version and the facts a consumer needs to *choose* it. **Only facts content
 * itself holds** — what the item is, how hard it was authored to be, what it is
 * about and whether it hangs on a passage.
 *
 * Nothing here is a blueprint concept. How many items a section wants, what
 * they are worth in marks, how the difficulty should be spread — those are the
 * consumer's, and a field added here to serve one of them would make the next
 * blueprint change an edit to content. There is no answer key and no solution
 * either, which is why a listing is exactly where a key leaks by accident.
 */
export interface PublishedCatalogueEntry {
  readonly itemId: string;
  readonly itemVersionId: string;
  readonly versionNo: number;
  readonly itemType: ItemVersion['itemType'];
  readonly difficultyBand: ItemVersion['difficultyEstimate'];
  readonly subject: string;
  readonly taxonomyVersionId: string;
  /** The concept the item is mainly about. */
  readonly primaryConceptIdentityId: string;
  /** Every concept it is tagged with, the primary one included, in a stable order. */
  readonly conceptIdentityIds: readonly string[];
  readonly stimulusVersionId?: string;
}

/** Filters on those same facts, and nothing else. */
export interface PublishedCatalogueCriteria {
  readonly subject?: string;
  readonly itemTypes?: readonly ItemVersion['itemType'][];
  readonly difficultyBands?: readonly ItemVersion['difficultyEstimate'][];
  readonly conceptIdentityIds?: readonly string[];
  /** Keyset cursor: the last `itemId` of the previous page. */
  readonly cursor?: string;
  readonly limit: number;
}

export interface PublishedCataloguePage {
  readonly entries: readonly PublishedCatalogueEntry[];
  readonly nextCursor?: string;
}

/**
 * Enumerates what is published. **Published means `published`**: a draft, an
 * item in review, one with changes requested, a suspended one and a retired one
 * are none of them listed, because each of them is either not yet or no longer
 * something to put in front of a student.
 */
export interface PublishedCatalogueReader {
  list(criteria: PublishedCatalogueCriteria): Promise<Result<PublishedCataloguePage, RepositoryError>>;
}

/**
 * Where a *specific* published version lives, by its own id. A form pins item
 * and stimulus versions, and a package built from a form must serve exactly
 * those: resolving by the item's id would return whatever is current today,
 * which is the drift INV-04 exists to forbid. A version that was published and
 * has since been superseded, suspended or retired is still the version an
 * attempt was pinned to, so it is still found; a version that was **never**
 * published is not.
 */
export interface PublishedVersionReader {
  /** The owning item of a version that has been published, or `NOT_FOUND`. */
  itemOfPublishedVersion(itemVersionId: string): Promise<Result<string, RepositoryError>>;
  /** The owning stimulus of a version that has been published, or `NOT_FOUND`. */
  stimulusOfPublishedVersion(stimulusVersionId: string): Promise<Result<string, RepositoryError>>;
}

/**
 * What an item version says it is about and how hard its author judged it, for a version looked up by its own id (M7-03).
 *
 * **Primary tag only** (DEC-M7-5). `item_taxonomy_tag.weight` is deliberately not read: a secondary tag at weight 0.4 is not
 * evidence for its concept, and a calibrated multi-concept rule needs item statistics that do not exist yet. **The difficulty
 * is an author's judgement, not a measured p-value** (DEC-M7-3), and is named `difficultyEstimate` so no reader has to infer it.
 */
export interface VersionTaxonomyEntry {
  readonly itemVersionId: string;
  readonly conceptIdentityId: string;
  readonly taxonomyVersionId: string;
  readonly difficultyEstimate: ItemVersion['difficultyEstimate'];
}

/**
 * Looks versions up by id, as `PublishedVersionReader` does and for the same reason: an attempt was pinned to a version, and a
 * version that has since been superseded or retired is still the one the learner answered. **A version that was never
 * published is not found**, and a version with no primary tag is not either — an absent id is the caller's to report.
 */
/** An item's lifecycle and the version a learner should be shown, for Learning's bookmarks (M7-38). */
export interface ItemStandingEntry {
  readonly itemId: string;
  readonly state: 'published' | 'suspended' | 'retired';
  /** The current published version while published; the last one published after that. */
  readonly itemVersionId: string | null;
}

/** An item that is not here, or is a draft or in review, is absent from the answer: it was never something a learner could have bookmarked from a delivery. */
export interface ItemStandingReader {
  forItems(itemIds: readonly string[]): Promise<Result<readonly ItemStandingEntry[], RepositoryError>>;
}

export interface VersionTaxonomyReader {
  forVersions(itemVersionIds: readonly string[]): Promise<Result<readonly VersionTaxonomyEntry[], RepositoryError>>;
}
