import { policy, type AuthorizationPolicy } from './authorization.js';
import { ROLES } from '../../../platform/auth/roles.js';

/**
 * Who may do what in the generation context.
 *
 * Two kinds of caller, kept apart on purpose:
 *
 *   - **`generation_pipeline`** is the machine — the pre-check battery and the
 *     scheduler that starts runs. It may start a run, record a verdict, and act on
 *     the battery's result through `DisposeCandidate` (ADR-0029); it cannot read a
 *     candidate back, and it cannot accept or reject by its own say-so.
 *   - **`content_ops`** is the human who intervenes. It may accept or reject a
 *     candidate by hand, read candidates, and start a run. It may **not** record a
 *     verdict: the battery's results are the audit trail a decision rests on, and a
 *     person able to write them could write the result they wanted.
 *
 * Disposing hands the candidate to content's authoring commands under the caller's
 * principal, so both roles are also roles content's own policies admit — for
 * `CreateItemDraft` and `SubmitItemForReview` and for nothing else of content's; the
 * two policy sets are separate and agree.
 */
export const GENERATION_PIPELINE_ROLE = ROLES.generationPipeline;
export const CONTENT_OPS_ROLE = ROLES.contentOps;

export const START_GENERATION_RUN_POLICY: AuthorizationPolicy = policy('StartGenerationRun', [
  GENERATION_PIPELINE_ROLE,
  CONTENT_OPS_ROLE,
]);

/**
 * Declaring a budget is a spending decision, and a person's: `content_ops` alone. The
 * pipeline that spends against a ceiling cannot set it, so a run cannot raise its own
 * limit.
 */
export const DECLARE_AI_BUDGET_POLICY: AuthorizationPolicy = policy('DeclareAIBudget', [CONTENT_OPS_ROLE]);

/**
 * Recording an evaluation is a person's, `content_ops` alone. The pipeline is what a pass lets through, so
 * it cannot certify itself: a machine that could record its own version's evaluation could activate any
 * version it liked, and F31 would gate nothing.
 */
export const RECORD_EVALUATION_RUN_POLICY: AuthorizationPolicy = policy('RecordEvaluationRun', [CONTENT_OPS_ROLE]);

/** Only the pipeline proposes: a human typing a candidate in would be a human authoring through the AI's door, which is content's own. */
export const PROPOSE_CANDIDATE_POLICY: AuthorizationPolicy = policy('ProposeCandidate', [GENERATION_PIPELINE_ROLE]);

/** The battery is the machine's: the verdicts it writes are the audit trail a human decision rests on. */
export const RUN_PRECHECK_BATTERY_POLICY: AuthorizationPolicy = policy('RunPrecheckBattery', [GENERATION_PIPELINE_ROLE]);

export const RECORD_PRECHECK_VERDICT_POLICY: AuthorizationPolicy = policy('RecordPrecheckVerdict', [
  GENERATION_PIPELINE_ROLE,
]);

/**
 * **The pipeline may only turn a candidate down.** The handler acts on `dispositionOf`,
 * a function of the verdicts the battery recorded: it rejects a candidate that failed a
 * blocking check and leaves every other one for a person. It writes nothing into content.
 */
export const DISPOSE_CANDIDATE_POLICY: AuthorizationPolicy = policy('DisposeCandidate', [GENERATION_PIPELINE_ROLE]);

/** Keeping or turning down a candidate that passed is a person's: `content_ops`, the Publisher. */
export const ACCEPT_CANDIDATE_POLICY: AuthorizationPolicy = policy('AcceptCandidate', [CONTENT_OPS_ROLE]);

export const REJECT_CANDIDATE_POLICY: AuthorizationPolicy = policy('RejectCandidate', [CONTENT_OPS_ROLE]);

export const GET_CANDIDATE_POLICY: AuthorizationPolicy = policy('GetCandidate', [CONTENT_OPS_ROLE]);

export const LIST_RUN_CANDIDATES_POLICY: AuthorizationPolicy = policy('ListRunCandidates', [CONTENT_OPS_ROLE]);

/** Asking for questions on a topic, setting the month's limit, and reading what came of it: the Publisher's. */
export const REQUEST_TOPIC_QUESTIONS_POLICY: AuthorizationPolicy = policy('RequestTopicQuestions', [CONTENT_OPS_ROLE]);
export const SET_MONTHLY_LIMIT_POLICY: AuthorizationPolicy = policy('SetMonthlyLimit', [CONTENT_OPS_ROLE]);
export const GET_GENERATION_OVERVIEW_POLICY: AuthorizationPolicy = policy('GetGenerationOverview', [CONTENT_OPS_ROLE]);
export const LIST_GENERATION_RUNS_POLICY: AuthorizationPolicy = policy('ListGenerationRuns', [CONTENT_OPS_ROLE]);
export const GET_GENERATION_RUN_POLICY: AuthorizationPolicy = policy('GetGenerationRun', [CONTENT_OPS_ROLE]);
/** Whoever decides on a question may see that a model wrote it and what the checks said. */
export const GET_GENERATION_OF_QUESTION_POLICY: AuthorizationPolicy = policy('GetGenerationOfQuestion', [CONTENT_OPS_ROLE, ROLES.reviewer]);

/** Every policy this module declares — what the specs walk, so a policy cannot be added unseen. */
export const GENERATION_POLICIES: readonly AuthorizationPolicy[] = Object.freeze([
  START_GENERATION_RUN_POLICY,
  DECLARE_AI_BUDGET_POLICY,
  RECORD_EVALUATION_RUN_POLICY,
  PROPOSE_CANDIDATE_POLICY,
  RUN_PRECHECK_BATTERY_POLICY,
  RECORD_PRECHECK_VERDICT_POLICY,
  DISPOSE_CANDIDATE_POLICY,
  ACCEPT_CANDIDATE_POLICY,
  REJECT_CANDIDATE_POLICY,
  GET_CANDIDATE_POLICY,
  LIST_RUN_CANDIDATES_POLICY,
  REQUEST_TOPIC_QUESTIONS_POLICY,
  SET_MONTHLY_LIMIT_POLICY,
  GET_GENERATION_OVERVIEW_POLICY,
  LIST_GENERATION_RUNS_POLICY,
  GET_GENERATION_RUN_POLICY,
  GET_GENERATION_OF_QUESTION_POLICY,
]);
