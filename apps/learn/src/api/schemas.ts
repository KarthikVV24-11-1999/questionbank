import { z } from 'zod';

/**
 * The assessment responses the learner app reads, validated at the boundary by the contracts client. Mirrored from
 * `openapi/assessment.yaml` by hand (the generator covers the content document only, D18), so `assessment-api.spec.ts` reads the
 * document and holds these to its required fields: a field the server starts or stops sending fails there, not on a learner's device.
 */
export const attemptSchema = z.object({
  attemptId: z.string(),
  /** Null for a practice run, which is of no form. */
  formId: z.string().nullable(),
  mode: z.enum(['mock', 'diagnostic', 'practice']),
  state: z.enum(['created', 'in_progress', 'submitted', 'abandoned']),
  sessionRef: z.string().nullable(),
  shiftId: z.string().nullable(),
  slotCount: z.number().int(),
  /** A practice run's pinned strategy, null for anything else. `breadth` is the diagnostic, which is a fixed length and is not offered more questions. */
  selectionStrategy: z.string().nullable(),
  /** The topics a practice run was asked for; empty where it named none. */
  conceptIdentityIds: z.array(z.string()),
  durationMs: z.number().int().nullable(),
  /** The one cap on a visit's time on item. Read, never chosen: the projection the learner sees uses this and no other. */
  intervalCapMs: z.number().int().min(1),
  windowClosesAt: z.string().nullable(),
  startedAt: z.string().nullable(),
  deadline: z.string().nullable(),
  serverNow: z.string(),
  submission: z.object({ reason: z.enum(['manual', 'expiry', 'recovered']), submittedAt: z.string(), pastDeadline: z.boolean() }).nullable(),
});
export type AttemptDto = z.infer<typeof attemptSchema>;

/**
 * One event of the log, as the engine holds it. The server's route names exactly these fields and nothing it added, so a device resuming an attempt it
 * holds no record of rebuilds its log from them (D68).
 */
export const loggedEventSchema = z.object({
  eventId: z.string(),
  attemptId: z.string(),
  slot: z.string(),
  sequence: z.number().int().min(0),
  monotonicMs: z.number().int().min(0),
  kind: z.enum(['select', 'change', 'clear', 'visit', 'leave', 'flag', 'unflag', 'skip']),
  answer: z.union([z.string(), z.number(), z.array(z.union([z.string(), z.number()]))]).optional(),
});

/** The attempt as `GET` gives it: the view, and the log of what has been done in it. */
export const attemptWithLogSchema = attemptSchema.extend({ events: z.array(loggedEventSchema), checkedSlotIds: z.array(z.string()) });
export type AttemptWithLogDto = z.infer<typeof attemptWithLogSchema>;

/** How many questions there are on each topic asked about: published, and ready to be given now. */
export const practiceAvailabilitySchema = z.object({
  topics: z.array(z.object({ conceptIdentityId: z.string(), published: z.number().int(), ready: z.number().int() })),
  published: z.number().int(),
  ready: z.number().int(),
});
export type PracticeAvailabilityDto = z.infer<typeof practiceAvailabilitySchema>;

export const createdAttemptSchema = z.object({ attempt: attemptSchema, replayed: z.boolean() });

export const ingestReportSchema = z.object({
  attemptId: z.string(),
  state: z.string(),
  results: z.array(z.object({ eventId: z.string(), outcome: z.enum(['accepted', 'late', 'replayed', 'rejected']), code: z.string().optional(), message: z.string().optional() })),
  acknowledged: z.array(z.string()),
});
export type IngestReportDto = z.infer<typeof ingestReportSchema>;

export const resultSchema = z.object({
  attemptId: z.string(),
  status: z.enum(['pending', 'scored']),
  score: z
    .object({
      scoreRecordId: z.string(),
      attemptId: z.string(),
      generation: z.number().int(),
      totalRaw: z.string(),
      totalMaxAvailable: z.string(),
      computedAt: z.string(),
      sectionScores: z.array(z.unknown()),
      itemOutcomes: z.array(z.object({ slotId: z.string(), correctness: z.string(), marksAwarded: z.string(), marksAvailable: z.string(), ruleAppliedId: z.string() }).passthrough()),
    })
    .passthrough()
    .optional(),
});
export type ResultDto = z.infer<typeof resultSchema>;

export const signingKeySchema = z.object({ algorithm: z.literal('Ed25519'), keyId: z.string(), publicKey: z.string() });

/**
 * What checking an answer says (ADR-0066, amending ADR-0050): the word, the answer that was judged and the right answer, of a question that can no longer be changed.
 * No marks, no rule, and no key: the right answer is built field by field by the server and reaches a learner by no other route.
 */
export const slotCheckSchema = z.object({
  attemptId: z.string(),
  slotId: z.string(),
  outcome: z.enum(['correct', 'incorrect', 'unattempted', 'indeterminate']),
  answer: z.union([z.string(), z.number(), z.array(z.union([z.string(), z.number()])), z.null()]),
  correct: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('options'), optionIds: z.array(z.string()) }),
    z.object({ kind: z.literal('matches'), matches: z.array(z.object({ left: z.string(), right: z.string() })) }),
    z.object({ kind: z.literal('value'), value: z.string(), unit: z.string().optional() }),
  ]),
});
export type SlotCheckDto = z.infer<typeof slotCheckSchema>;
export type Verdict = SlotCheckDto['outcome'];

/**
 * A question's solution as the server serves it once the question is checked (FRS 277, ADR-0066): sections in reading order, the authored bodies left as the content renderer takes them.
 * `why_wrong` comes first when there is one, then the method, then other approaches; `full` depth adds the first and the last.
 */
export const slotSolutionSchema = z.object({
  attemptId: z.string(),
  slotId: z.string(),
  itemVersionId: z.string(),
  solutionVersionId: z.string(),
  depth: z.enum(['basic', 'full']),
  sections: z.array(
    z.object({
      kind: z.enum(['why_wrong', 'method', 'alternate']),
      label: z.string().optional(),
      applicabilityNote: z.string().optional(),
      analyses: z.array(z.object({ optionId: z.string(), explanation: z.unknown() })).optional(),
      steps: z.array(z.object({ ordinal: z.number().int(), body: z.unknown(), conceptRefs: z.array(z.string()) })).optional(),
    }),
  ),
});
export type SlotSolutionDto = z.infer<typeof slotSolutionSchema>;
