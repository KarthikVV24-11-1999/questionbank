/** The checks that need a second opinion from a model, in the vocabulary's order. */
export const JUDGED_CHECKS = [
  'answer_verification',
  'syllabus_scope',
  'item_solution_key_consistency',
  'distractor_validity',
  'ambiguity_clarity',
  'safety_appropriateness',
] as const;
export type JudgedCheckId = (typeof JUDGED_CHECKS)[number];

/** The registry rows a judged check runs under. Pinned data, never a constant — the deployment supplies them. */
export interface JudgedCheckConfig {
  readonly modelVersionId: string;
  readonly promptVersionId: string;
}

export type PrecheckConfig = Readonly<Record<JudgedCheckId, JudgedCheckConfig>>;
