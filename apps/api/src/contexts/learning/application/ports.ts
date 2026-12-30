import type { PrincipalRef } from '@questionbank/domain-types';
import type { Bookmark, ItemStanding } from '../domain/bookmark.js';
import type { ErrorCause, ErrorEntry } from '../domain/error-entry.js';
import type { EvidenceOutcome, MasteryEvidence } from '../domain/mastery-evidence.js';
import type { MasteryRuleSet, MasteryThresholds } from '../domain/mastery-rule-set.js';
import type { Result } from '../domain/result.js';
import type { ExamChoice, LearnerProfile } from '../domain/learner-profile.js';
import type { ReviewSchedule } from '../domain/review-schedule.js';
import type { ApplicationError, AuthorizationContext } from './authorization.js';

export interface ApplicationContext extends AuthorizationContext {
  readonly correlationId: string;
}

/** One row per consequential command (DATA-ARCHITECTURE P3). */
export interface AuditRecord {
  readonly principal: PrincipalRef;
  readonly action: string;
  readonly targetContext: 'learning';
  readonly targetType: string;
  readonly targetId: string;
  readonly targetVersion?: number;
  readonly correlationId: string;
  readonly occurredAt: Date;
}

export interface AuditRecorder {
  record(entry: AuditRecord): Promise<void>;
}

/** The clock lives here, not in the domain: every instant the domain reasons about is supplied. */
export interface Clock {
  now(): Date;
}

export interface IdentifierFactory {
  next(): string;
}

/**
 * Where mastery thresholds are kept (M7-12). Versions are appended and never changed; the repository has no update and no delete, and the table
 * refuses both.
 */
export interface MasteryRuleSetRepository {
  /**
   * Publishes the next version for a scope. The version number is assigned in the same statement that inserts the row, so two publications of the same
   * scope cannot take one number: the second is a `Conflict`.
   */
  append(draft: {
    readonly ruleSetId: string;
    readonly taxonomyVersionId: string | null;
    readonly thresholds: MasteryThresholds;
    readonly thresholdsHash: string;
    readonly principal: PrincipalRef;
    readonly createdAt: Date;
  }): Promise<Result<MasteryRuleSet, ApplicationError>>;

  /** The latest version published for the taxonomy, or the latest platform default where nothing is published for it. */
  currentFor(taxonomyVersionId: string): Promise<Result<MasteryRuleSet, ApplicationError>>;

  /** A version by its identifier: what a transition pinned. */
  byId(ruleSetId: string): Promise<Result<MasteryRuleSet, ApplicationError>>;
}

/**
 * Where Learning's evidence comes from — a port Learning defines and does not implement (M7-04).
 *
 * The implementation lives in `platform/composition/`, which reads scoring and content through the two seams each offers and
 * joins them (M7-05). Learning therefore has no production import of either context, and no event it consumes has to carry a
 * copy of what the owning context knows (DEC-M7-1).
 */

/** The `AttemptScored` fact the evidence is assembled for: identifiers and an instant, nothing of the score. */
export interface ScoredAttemptRef {
  readonly attemptId: string;
  readonly scoreRecordId: string;
  /**
   * When the attempt was scored. It is the same for every slot of the attempt and is **not** the instant of any response: the evidence's
   * `occurredAt` comes from the response log (M7-11), and this is kept on the evidence as `scoredAt`.
   */
  readonly scoredAt: string;
}

/** What assembly decided about a scored attempt, so a response left out is counted and not silently lost. */
export interface AssembledEvidence {
  /** Whose evidence it is. */
  readonly learnerRef: string;
  readonly evidence: readonly MasteryEvidence[];
  /** Slots that were not evidence: unattempted, dropped, bonus, indeterminate. */
  readonly notEvidence: number;
  /** Questions the learner gave up on, which are among the `notEvidence` and are not evidence either; each is an entry in the error notebook (M7-38). */
  readonly gaveUp: readonly import('../domain/error-entry.js').GaveUpSlot[];
}

export type EvidenceSourceFailure =
  | { readonly code: 'ATTEMPT_NOT_SCORED'; readonly message: string }
  | { readonly code: 'ITEM_VERSION_UNRESOLVED'; readonly message: string; readonly itemVersionIds: readonly string[] }
  /** A slot scoring counted as a response has no response standing in the log: the two disagree, and a retry will not make them agree. */
  | { readonly code: 'RESPONSE_INSTANT_UNRESOLVED'; readonly message: string; readonly slotRefs: readonly string[] }
  | { readonly code: 'SOURCE_UNAVAILABLE'; readonly message: string };

export type EvidenceSourceResult =
  | { readonly ok: true; readonly value: AssembledEvidence }
  | { readonly ok: false; readonly error: EvidenceSourceFailure };

export interface MasteryEvidenceSource {
  /**
   * The evidence one scored attempt implies. **All or nothing**: an attempt with a slot whose item version cannot be resolved
   * yields a failure naming it, never the evidence for the others, because a mastery update from part of an attempt is a
   * wrong update that nothing would flag.
   */
  evidenceForScoredAttempt(attempt: ScoredAttemptRef): Promise<EvidenceSourceResult>;
}

/** What a stored response counts as: a re-score can change it, and can say it no longer counts. */
export type EvidenceCorrectionOutcome = EvidenceOutcome | 'withdrawn';

export interface StoredAttemptEvidence {
  readonly evidenceId: string;
  readonly slotRef: string;
  readonly conceptIdentityId: string;
  readonly taxonomyVersionId: string;
  readonly outcome: EvidenceCorrectionOutcome;
}

/** A response ready to be stored: the evidence, whose it is, and what it is called. */
export interface NewEvidenceRow {
  readonly evidenceId: string;
  readonly learnerRef: string;
  readonly evidence: MasteryEvidence;
  readonly recordedAt: Date;
}

/**
 * What one learner's ledger offers inside a transaction (M7-14). Every call is for the learner the transaction was opened for, so a handler cannot
 * read or write another learner's evidence by accident; and everything written commits together or not at all, so evidence, the sittings it was placed in
 * and the states it produced are never out of step.
 */
export interface LedgerTransaction {
  /** What the learner's ledger holds for one attempt, each response at what it counts as now: its latest correction if it has one. */
  attemptEvidence(attemptRef: string): Promise<readonly StoredAttemptEvidence[]>;
  /** Records what a re-score made of responses already stored; the rows they correct are left as they were (D72). */
  correctEvidence(corrections: readonly { readonly evidenceId: string; readonly outcome: EvidenceCorrectionOutcome }[], recordedAt: Date): Promise<void>;
  /** A concept's transitions that have not been revoked, oldest first. */
  activeTransitions(taxonomyVersionId: string, conceptIdentityId: string): Promise<readonly import('../domain/mastery-transition.js').MasteryTransition[]>;
  /** Revokes transitions a correction does not support. They are kept, with the responses they were made on, and no longer read as where the concept stands. */
  revokeTransitions(transitionIds: readonly string[], revokedAt: Date): Promise<void>;
  /** Stores the evidence rows that are new, and returns those: a response already stored for its attempt and slot is not stored twice. */
  insertEvidence(rows: readonly NewEvidenceRow[]): Promise<readonly NewEvidenceRow[]>;
  /** The learner's sittings, earliest first. */
  sessions(): Promise<readonly import('../domain/study-session.js').StudySession[]>;
  /** Places a response in a sitting: records its extent, assigns the response to it, and folds the sittings it bridged into it. */
  placeEvidence(
    evidenceId: string,
    session: import('../domain/study-session.js').StudySession,
    absorbed: readonly string[],
  ): Promise<void>;
  /** The evidence behind each of the concepts, with the sitting each response is in. */
  conceptEvidence(
    taxonomyVersionId: string,
    conceptIdentityIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly import('../domain/concept-state.js').ConceptEvidence[]>>;
  saveConceptStates(
    taxonomyVersionId: string,
    states: readonly import('../domain/concept-state.js').ConceptState[],
    ruleSetId: string,
    /** Per concept, the weakest state since it was last strong; absent or `null` while it is held at `strong`. */
    floors: ReadonlyMap<string, import('../domain/concept-state.js').MasteryState | null>,
  ): Promise<void>;
  /** Removes the states of concepts a correction left with no evidence at all: a state is derived, and there is nothing left to derive it from. */
  dropConceptStates(taxonomyVersionId: string, conceptIdentityIds: readonly string[]): Promise<void>;
  /** Where each concept stands in its history of transitions: held at `strong` or not, the floor, and a promotion still awaiting verification. */
  conceptTracking(taxonomyVersionId: string, conceptIdentityIds: readonly string[]): Promise<ReadonlyMap<string, ConceptTracking>>;
  /** Appends transitions with their qualifying and verifying responses. */
  saveTransitions(taxonomyVersionId: string, transitions: readonly import('../domain/mastery-transition.js').MasteryTransition[], recordedAt: Date): Promise<void>;
  /** Verifies a stored promotion, once. */
  verifyTransition(transitionId: string, verifiedAt: string, verifyingEvidence: readonly string[]): Promise<void>;
  /** Stores the error entries that are new; one already stored for its attempt and slot is left as it is, which is what makes a replay write nothing more (M7-38). */
  insertErrorEntries(entries: readonly ErrorEntry[], recordedAt: Date): Promise<void>;
  /**
   * Clears the learner's open entries for the concept a verified transition is about, that happened no later than the transition (M7-38). The table's own guard decides
   * whether the transition may clear them and refuses if it may not; this asks it to, and says how many it did.
   */
  resolveErrorEntries(transitionId: string): Promise<number>;
  /** Stores the schedules of concepts a delivery touched, replacing each one's previous (M7-47): a schedule is derived, and is the same row recomputed. */
  saveReviewSchedules(taxonomyVersionId: string, schedules: readonly import('../domain/review-schedule.js').ReviewSchedule[], ruleSetId: string): Promise<void>;
  /**
   * Records that concepts have lapsed often enough to be escalated (M7-48), and returns the ones that were **not already** escalated: a concept has one open escalation
   * at a time, and a delivery that finds it escalated writes nothing and reports nothing. A concept whose earlier escalation was resolved can be escalated again (D85).
   */
  escalate(taxonomyVersionId: string, escalations: readonly { readonly conceptIdentityId: string; readonly lapseCount: number }[], ruleSetId: string, escalatedAt: Date): Promise<readonly string[]>;
  /**
   * Resolves the open escalations of these concepts (D85), each with why, and returns the ones that had one. The escalation is not changed: the resolution is a row
   * beside it, and a concept with none open is passed over.
   */
  resolveEscalations(taxonomyVersionId: string, resolutions: readonly { readonly conceptIdentityId: string; readonly reason: 'recovered' | 'lapses_corrected' }[], ruleSetId: string, resolvedAt: Date): Promise<readonly { readonly conceptIdentityId: string; readonly reason: 'recovered' | 'lapses_corrected' }[]>;
  /** Removes the schedules of concepts a correction left with no evidence at all. */
  dropReviewSchedules(taxonomyVersionId: string, conceptIdentityIds: readonly string[]): Promise<void>;
}

/** The learner's own error notebook entries, outside the evidence transaction: the one thing a learner edits is the cause. */
export interface ErrorEntryStore {
  find(learnerRef: string, errorEntryId: string): Promise<Result<ErrorEntry, ApplicationError>>;
  list(learnerRef: string, options: { readonly openOnly: boolean }): Promise<Result<readonly ErrorEntry[], ApplicationError>>;
  setCause(learnerRef: string, errorEntryId: string, cause: ErrorCause): Promise<Result<ErrorEntry, ApplicationError>>;
}

export interface BookmarkStore {
  /** Adds a bookmark; the same item again returns the one already there. */
  add(bookmark: Bookmark): Promise<Result<Bookmark, ApplicationError>>;
  list(learnerRef: string): Promise<Result<readonly Bookmark[], ApplicationError>>;
}

/** Where an item's standing comes from — a port whose adapter calls content through the seam the composition root passes; Learning names no content handler. */
export interface ItemStandingSource {
  standings(itemIds: readonly string[], context: ApplicationContext): Promise<Result<readonly ItemStanding[], ApplicationError>>;
}

/** What the ledger knows of one concept's transitions, from the last one stored. */
export interface ConceptTracking {
  readonly held: boolean;
  readonly floor: import('../domain/concept-state.js').MasteryState | null;
  /** The last transition if it is a promotion not yet verified. */
  readonly open: {
    readonly transitionId: string;
    /** What the concept was before this promotion (the weakest state since it was last strong): `weak` is what makes a verified promotion the north-star event. */
    readonly from: import('../domain/concept-state.js').MasteryState;
    readonly occurredAt: string;
    readonly qualifyingEvidence: readonly string[];
    readonly ruleSetId: string;
    readonly ruleSetHash: string;
  } | null;
}

/** Thrown inside a transaction to roll it back and report a specific failure, where an ordinary error would be reported as the ledger being unavailable. */
export class LedgerAbort extends Error {
  constructor(readonly failure: ApplicationError) {
    super(failure.message);
  }
}

export interface LearningLedger {
  /** Runs `work` in one transaction for one learner, serialised against any other for the same learner; a failure rolls everything back. */
  inTransaction<T>(learnerRef: string, work: (tx: LedgerTransaction) => Promise<T>): Promise<Result<T, ApplicationError>>;
}

/** A schedule with the taxonomy version its concept is in, as the learner reads it. */
export interface ScheduledConcept extends ReviewSchedule {
  readonly taxonomyVersionId: string;
}

/** The learner's review schedule, outside the evidence transaction: what is due now. */
export interface ReviewStore {
  /** Concepts due at or before `asOf`, most overdue first. A concept that has been escalated is not here: it is not repeated again (M7-48). */
  due(learnerRef: string, asOf: Date): Promise<Result<readonly ScheduledConcept[], ApplicationError>>;
  /** The concepts escalated to remediation, earliest first. */
  escalations(learnerRef: string): Promise<Result<readonly EscalatedConcept[], ApplicationError>>;
}

export interface EscalatedConcept {
  readonly taxonomyVersionId: string;
  readonly conceptIdentityId: string;
  readonly lapseCount: number;
  readonly escalatedAt: string;
}

/** The learner's concept states, read for remediation (M7-28): the concepts to work on, weakest first, as identifiers and nothing else. */
export interface ConceptReader {
  /** `within`, where given, limits the answer to those concepts: the learner's declared scope (M8-21), applied before the limit so the answer is the weakest *in scope*. */
  weakest(learnerRef: string, taxonomyVersionId: string, limit: number, within?: ReadonlySet<string>): Promise<Result<readonly string[], ApplicationError>>;
}

/** What the learner last got wrong, for practice to bring round again first. */
export interface MissedResponseReader {
  lastAnsweredWrongly(learnerRef: string): Promise<Result<readonly string[], ApplicationError>>;
}

/** A topic students are weak or developing on, and how many of them. */
export interface NeededTopic {
  readonly taxonomyVersionId: string;
  readonly conceptIdentityId: string;
  readonly students: number;
}

export interface NeededTopicReader {
  neededTopics(): Promise<Result<readonly NeededTopic[], ApplicationError>>;
}

/** Content's counts, as Learning asks for them: the composition root answers from content's seam. */
export interface PublishedQuestionCounts {
  publishedByConcept(conceptIdentityIds: readonly string[], context: { readonly correlationId: string }): Promise<Result<ReadonlyMap<string, number>, ApplicationError>>;
}

/** One response behind a concept's state, as the learner can be shown it (M8-28): when, how it came out, and which attempt it was given in. No question and no answer: Learning does not hold them. */
export interface ConceptResponse {
  readonly evidenceId: string;
  readonly attemptRef: string;
  readonly slotRef: string;
  readonly occurredAt: string;
  readonly outcome: import('../domain/mastery-evidence.js').EvidenceOutcome;
  readonly difficultyEstimate: import('../domain/mastery-evidence.js').DifficultyEstimate;
}

/**
 * The learner's concept map as it is stored, for the learner to read (M8-28): the states of one taxonomy version, a single state, and the responses behind one. Decay is not applied here
 * (`readConceptMap` does that against the instant of the read); a response a re-score withdrew is not a response.
 */
export interface ConceptMapStore {
  states(learnerRef: string, taxonomyVersionId: string): Promise<Result<import('../domain/concept-map.js').ConceptMap, ApplicationError>>;
  /** How many questions were answered since the instant; a withdrawn one is not counted. */
  answeredSince(learnerRef: string, taxonomyVersionId: string, since: string): Promise<Result<number, ApplicationError>>;
  /** How many of the answers standing on each concept were wrong; a concept with none wrong is not listed. */
  wrongAnswers(learnerRef: string, taxonomyVersionId: string): Promise<Result<ReadonlyMap<string, number>, ApplicationError>>;
  /** The newest first, `limit` of them from `offset`, with how many there are in all. */
  responses(
    learnerRef: string,
    taxonomyVersionId: string,
    conceptIdentityId: string,
    page: { readonly limit: number; readonly offset: number },
  ): Promise<Result<{ readonly total: number; readonly responses: readonly ConceptResponse[] }, ApplicationError>>;
}

/** One scored attempt's slots as a report reads them: every slot, attributed to its concept, with marks as decimal text. */
export interface ReportSlotSource {
  slotsForScoredAttempt(attempt: ScoredAttemptRef): Promise<
    | { readonly ok: true; readonly value: { readonly learnerRef: string; readonly slots: readonly import('../domain/diagnostic-report.js').ReportSlot[] } }
    | { readonly ok: false; readonly error: EvidenceSourceFailure }
  >;
}

/**
 * One scored attempt's responses with the time each took, for the learner it belongs to (M7-46): every response that was given, attributed to its concept, with the
 * time on item as the response log counts it and what that count lost (M7-45). A port Learning defines and the composition root implements from scoring, assessment and
 * content; an attempt that is not the learner's is not found, and says no more than an attempt that does not exist.
 */
export interface UnansweredSlot {
  readonly slotRef: string;
  readonly conceptIdentityId: string;
  readonly taxonomyVersionId: string;
}

export interface PaceSlotSource {
  paceSlotsForAttempt(learnerRef: string, attemptId: string): Promise<Result<readonly import('../domain/pace-analytics.js').PaceSlot[], ApplicationError>>;
  /** The topic of each question of the learner's own attempt that has no answer: nothing about them is analysed, but each is still on a topic. */
  unansweredSlotsForAttempt(learnerRef: string, attemptId: string): Promise<Result<readonly UnansweredSlot[], ApplicationError>>;
}

export interface StoredReport {
  readonly reportId: string;
  readonly learnerRef: string;
  readonly attemptRef: string;
  readonly scoreRecordRef: string;
  readonly generatedAt: string;
  readonly findings: readonly import('../domain/diagnostic-report.js').Finding[];
}

/** Reports are appended and never changed. */
export interface DiagnosticReportStore {
  /** Stores the report; `false` where one already exists for the attempt's score record, which is left as it was. */
  insert(report: StoredReport): Promise<Result<boolean, ApplicationError>>;
  /** The newest report for the learner's attempt, which after a re-score is the one for the score that stands. */
  latest(learnerRef: string, attemptRef: string): Promise<Result<StoredReport | null, ApplicationError>>;
}

/**
 * Where the learner profile is kept (M8-18). One row per learner. A save is made over the version it read: the first save is of a profile that was not there, and a later one of the
 * version the learner saw, so two tabs saving at once cannot silently overwrite each other (the second is a `Conflict`, and reads again). A save may carry several changes, so the
 * version stored is the profile's own and the one checked is the one read.
 */
export interface LearnerProfileStore {
  find(learnerRef: string): Promise<Result<LearnerProfile | null, ApplicationError>>;
  /** `expectedVersion` is the version the profile was read at, or `null` for a first save: the write happens only if that is still the version in the store. */
  save(profile: LearnerProfile, expectedVersion: number | null): Promise<Result<LearnerProfile, ApplicationError>>;
}

/** An exam a learner may choose, with the years Curriculum has a profile version active for. */
export interface ExamOption {
  readonly examCode: string;
  readonly displayName: string;
  readonly years: readonly string[];
}

/** One chapter or topic of a taxonomy version, as a learner picks it. */
export interface ScopeNode {
  readonly nodeId: string;
  readonly conceptIdentityId: string;
  readonly parentNodeId: string | null;
  readonly displayName: string;
  readonly depth: number;
}

export interface ScopeOptions {
  readonly taxonomyVersionId: string;
  readonly nodes: readonly ScopeNode[];
  readonly conceptTotal: number;
}

/** A concept as a learner is shown it (M8-27): what it is called and the names above it in the syllabus, outermost first. Never an identifier a learner reads. */
export interface NamedConcept {
  readonly conceptIdentityId: string;
  readonly name: string;
  readonly path: readonly string[];
}

export interface ResolvedScope {
  readonly conceptIdentityIds: readonly string[];
  readonly conceptTotal: number;
}

/**
 * What the profile needs of Curriculum (M8-19), as a port Learning defines and the composition root implements from Curriculum's seam (ADR-0043's pattern). Learning imports nothing of
 * Curriculum, so these are the shapes it speaks in. Every answer is whole or it is a failure that names what could not be resolved; a half-resolved scope is never returned.
 */
export interface CurriculumSource {
  examOptions(context: { readonly correlationId: string }): Promise<Result<readonly ExamOption[], ApplicationError>>;
  /** The exam and year to the profile version active for them, and the taxonomy version that profile is built on (INV-04). */
  resolveExam(examCode: string, targetYear: string, context: { readonly correlationId: string }): Promise<Result<ExamChoice, ApplicationError>>;
  scopeOptions(taxonomyVersionId: string, context: { readonly correlationId: string }): Promise<Result<ScopeOptions, ApplicationError>>;
  /** The chapters picked, to the concepts they stand for (each with everything under it). A chapter the version does not have is named, and nothing is returned. */
  resolveScope(taxonomyVersionId: string, nodeIds: readonly string[], context: { readonly correlationId: string }): Promise<Result<ResolvedScope, ApplicationError>>;
  /** The names of the concepts, in the order asked and without repeats, each with its path. All or nothing: one the version does not have fails the whole read and is named. The size of the batch is the adapter's concern, not Learning's. */
  conceptNames(taxonomyVersionId: string, conceptIdentityIds: readonly string[], context: { readonly correlationId: string }): Promise<Result<readonly NamedConcept[], ApplicationError>>;
}

/**
 * The rate limiter, as Learning asks for it (M8-20): the shapes of the platform's, declared here because a context reaches `platform/` for the role vocabulary and nothing else (ADR-0026).
 * The composition root hands in the platform's limiter, which satisfies them structurally; `platform/rate-limit/identity-ports.spec.ts` assigns it to these as it does to identity's.
 */
export interface RateTier {
  readonly max: number;
  readonly windowMs: number;
}

export interface RatePolicy {
  readonly tiers: readonly RateTier[];
}

export type RateDecision = { readonly allowed: true } | { readonly allowed: false; readonly retryAfterSeconds: number; readonly tier: 'burst' | 'sustained' };

export interface RateLimiter {
  hit(key: string, policy: RatePolicy): Promise<RateDecision>;
}

/** What the profile routes are limited by: where a request came from, and who it is for. */
export interface RouteLimits {
  readonly source: RatePolicy;
  readonly subject: RatePolicy | null;
}
