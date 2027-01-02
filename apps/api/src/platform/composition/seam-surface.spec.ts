import { noCurriculum } from '../../testing/learning-curriculum.js';
import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import * as contentComposition from '../../contexts/content/public/composition.js';
import * as curriculumComposition from '../../contexts/curriculum/public/composition.js';
import * as assessmentComposition from '../../contexts/assessment/public/composition.js';
import * as learningComposition from '../../contexts/learning/public/composition.js';
import * as scoringComposition from '../../contexts/scoring/public/composition.js';
import * as generationComposition from '../../contexts/generation/public/composition.js';
import { InMemoryIdempotencyStore } from '../../contexts/content/application/ports.js';
import { createMediaStore } from '../persistence/filesystem-media-store.js';

/**
 * What a context's composition seam offers generation is the whole of what generation
 * may do to it (M5-37, ADR-0027). Asserted as sets against literals, so adding a
 * fourth content handler — a deliberate change to what generation may do to content —
 * is a failing test and a reviewed edit, and not a line in a diff.
 */
const pool = {} as Pool;
const clock = { now: () => new Date('2026-10-16T00:00:00.000Z') };
const identifiers = { next: () => 'id-1' };
const audit = { record: async () => undefined };
const principals = { resolve: () => null };

describe('what content offers generation', () => {
  const offered = contentComposition.contentForGeneration({
    pool,
    clock,
    identifiers,
    audit,
    principals,
    mediaStore: createMediaStore({ mediaStorageRoot: './var/media-test', nodeEnv: 'test' }),
    idempotency: new InMemoryIdempotencyStore(),
    reviewPolicy: { warnAfterHours: 48, escalateAfterHours: 72, leaseHours: 4, sampleRate: 0.05 },
  });

  it('is the three writes of a question and its solution, the duplicate candidates, the three published reads and a pure validator', () => {
    expect(Object.keys(offered).sort()).toEqual(['createDraft', 'createSolution', 'duplicatesForProposal', 'itemVersion', 'listCatalogue', 'solution', 'submitForReview', 'validateProposal']);
  });

  it('the handlers are the ones named, each with its own authorization policy', () => {
    const handlers = [offered.createDraft, offered.createSolution, offered.submitForReview, offered.duplicatesForProposal, offered.listCatalogue, offered.itemVersion, offered.solution];
    expect(handlers.map((handler) => handler.name)).toEqual([
      'CreateItemDraft',
      'CreateSolutionDraft',
      'SubmitQuestionForReview',
      'GetDuplicateCandidatesForProposal',
      'ListPublishedCatalogue',
      'GetPublishedItemVersion',
      'GetPublishedSolution',
    ]);
    for (const handler of handlers) {
      expect(handler.policy.allowedRoles.length, handler.name).toBeGreaterThan(0);
    }
  });

  it('a composition module exports its register, its seams for generation and assessment, its scheduled jobs, and nothing else at runtime', () => {
    expect(Object.keys(contentComposition).sort()).toEqual(['contentForAssessment', 'contentForGeneration', 'contentForLearning', 'contentJobs', 'register']);
  });

  it('refuses a seam built without a dependency, as register does', () => {
    expect(() => contentComposition.contentForGeneration({ pool } as never)).toThrow(/missing required dependency/u);
  });
});

describe('what content offers assessment (M6-14, M6-17)', () => {
  const offered = contentComposition.contentForAssessment({
    pool,
    clock,
    identifiers,
    audit,
    principals,
    mediaStore: createMediaStore({ mediaStorageRoot: './var/media-test', nodeEnv: 'test' }),
    idempotency: new InMemoryIdempotencyStore(),
    reviewPolicy: { warnAfterHours: 48, escalateAfterHours: 72, leaseHours: 4, sampleRate: 0.05 },
  });

  it('is exactly seven handlers: the catalogue, the duplicate candidates, the two version reads, the answer keys for scoring and the solution for a released slot', () => {
    expect(Object.keys(offered).sort()).toEqual(['answerKeys', 'duplicates', 'itemVersion', 'listCatalogue', 'solution', 'stimulusVersion']);
    expect([offered.listCatalogue.name, offered.duplicates.name, offered.itemVersion.name, offered.stimulusVersion.name, offered.answerKeys.name, offered.solution.name]).toEqual([
      'ListPublishedCatalogue',
      'GetDuplicateCandidates',
      'GetPublishedItemVersion',
      'GetPublishedStimulusVersion',
      'GetAnswerKeysForScoring',
      'GetPublishedSolution',
    ]);
  });

  it('admits the system to all five, a learner only to the two reads of a delivered version, and the answer keys to the system and no one else', () => {
    for (const handler of [offered.listCatalogue, offered.duplicates, offered.itemVersion, offered.stimulusVersion]) {
      expect(handler.policy.allowedRoles, handler.name).toContain('system');
    }
    expect(offered.listCatalogue.policy.allowedRoles).not.toContain('learner');
    expect(offered.duplicates.policy.allowedRoles).not.toContain('learner');
    expect(offered.itemVersion.policy.allowedRoles).toContain('learner');
    expect(offered.stimulusVersion.policy.allowedRoles).toContain('learner');
    expect(offered.answerKeys.policy.allowedRoles).toEqual(['system']);
  });

  it('refuses a seam built without a dependency, as register does', () => {
    expect(() => contentComposition.contentForAssessment({ pool } as never)).toThrow(/missing required dependency/u);
  });
});

describe('what curriculum offers generation', () => {
  const offered = curriculumComposition.curriculumForGeneration({ pool, clock, identifiers, audit, principals });

  it('is exactly two queries: a syllabus version and what a topic builds on', () => {
    expect(Object.keys(offered)).toEqual(['taxonomyVersion', 'prerequisites']);
    expect(offered.prerequisites.name).toBe('GetConceptPrerequisites');
    expect(offered.taxonomyVersion.name).toBe('GetTaxonomyVersion');
    expect(offered.taxonomyVersion.policy.allowedRoles).toContain('generation_pipeline');
  });

  it('a composition module exports its register, its three seams, its in-memory executor, and nothing else at runtime', () => {
    expect(Object.keys(curriculumComposition).sort()).toEqual(['InMemoryMigrationExecutor', 'curriculumForAssessment', 'curriculumForGeneration', 'curriculumForLearning', 'register']);
  });
});

describe('what curriculum offers assessment', () => {
  const offered = curriculumComposition.curriculumForAssessment({ pool, clock, identifiers, audit, principals });

  it('is exactly two reads — the pins an attempt copies, for learners among others, and the scoring rules, for the system — and no command', () => {
    expect(Object.keys(offered).sort()).toEqual(['examProfilePins', 'scoringSpec']);
    expect([offered.examProfilePins.name, offered.scoringSpec.name]).toEqual(['GetExamProfilePins', 'GetExamProfileScoringSpec']);
    expect(offered.examProfilePins.policy.allowedRoles).toContain('learner');
    expect(offered.examProfilePins.policy.allowedRoles).not.toContain('generation_pipeline');
    // the marking rules are for scoring's consumer: the system's alone
    expect(offered.scoringSpec.policy.allowedRoles).toEqual(['system']);
  });
});

describe('what curriculum offers learning (M8-19)', () => {
  const offered = curriculumComposition.curriculumForLearning({ pool, clock, identifiers, audit, principals });

  it('is exactly five reads and the bound on one of them, each read the system\'s alone, and no command', () => {
    expect(Object.keys(offered).sort()).toEqual(['batchBound', 'examOptions', 'nameConcepts', 'resolveExam', 'resolveScope', 'scopeNodes']);
    const reads = [offered.examOptions, offered.resolveExam, offered.scopeNodes, offered.resolveScope, offered.nameConcepts];
    expect(reads.map((read) => read.name)).toEqual(['ListExamOptions', 'ResolveExamChoice', 'ListScopeNodes', 'ResolveScopeNodes', 'NameConcepts']);
    for (const read of reads) expect(read.policy.allowedRoles, read.name).toEqual(['system']);
    expect(offered.batchBound).toBe(200);
  });
});

describe('generation’s own composition', () => {
  it('exports its register, the provider a deployment’s key chooses, the owner’s trial of it, and nothing else at runtime', () => {
    expect(Object.keys(generationComposition).sort()).toEqual(['evaluateStarterSet', 'generationJobs', 'liveGeneration', 'register', 'tryGeneration']);
  });
});

describe('what content offers learning (M7-03)', () => {
  const offered = contentComposition.contentForLearning({
    pool,
    clock,
    identifiers,
    audit,
    principals,
    mediaStore: createMediaStore({ mediaStorageRoot: './var/media-test', nodeEnv: 'test' }),
    idempotency: new InMemoryIdempotencyStore(),
    reviewPolicy: { warnAfterHours: 48, escalateAfterHours: 72, leaseHours: 4, sampleRate: 0.05 },
  });

  it('is exactly two reads and the bound on a call to them, the reads the system\'s alone, and no command', () => {
    expect(Object.keys(offered)).toEqual(['batchBound', 'taxonomyForItemVersions', 'itemStanding']);
    expect(offered.taxonomyForItemVersions.name).toBe('GetVersionTaxonomy');
    expect(offered.itemStanding.name).toBe('GetItemStanding');
    expect(offered.taxonomyForItemVersions.policy.allowedRoles).toEqual(['system']);
    expect(offered.itemStanding.policy.allowedRoles).toEqual(['system']);
  });

  it('refuses one more identifier than the bound it states, on each read, and takes the bound itself (D86)', async () => {
    const system = { principal: { kind: 'system' as const, id: '00000000-0000-4000-8000-0000000000f7', roleContext: ['system' as const] }, correlationId: 'bound' };
    const ids = (count: number) => Array.from({ length: count }, (_, n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
    const over = ids(offered.batchBound + 1);
    expect(await offered.itemStanding.handle({ itemIds: over }, system)).toMatchObject({ ok: false, error: { code: 'ITEM_STANDING_QUERY_INVALID' } });
    expect(await offered.taxonomyForItemVersions.handle({ itemVersionIds: over }, system)).toMatchObject({ ok: false, error: { code: 'VERSION_TAXONOMY_QUERY_INVALID' } });
    // at the bound the question is put to the store (and not refused for its size)
    const atBound = ids(offered.batchBound);
    expect(await offered.itemStanding.handle({ itemIds: atBound }, system)).not.toMatchObject({ error: { code: 'ITEM_STANDING_QUERY_INVALID' } });
    expect(await offered.taxonomyForItemVersions.handle({ itemVersionIds: atBound }, system)).not.toMatchObject({ error: { code: 'VERSION_TAXONOMY_QUERY_INVALID' } });
  });

  it('refuses a seam built without a dependency, as register does', () => {
    expect(() => contentComposition.contentForLearning({ pool } as never)).toThrow(/missing required dependency/u);
  });
});

describe('what assessment offers learning (M7-11)', () => {
  const offered = assessmentComposition.assessmentForLearning({ pool });

  it('is exactly one read, the system\'s alone, and no command', () => {
    expect(Object.keys(offered)).toEqual(['responseTimings']);
    expect(offered.responseTimings.name).toBe('GetResponseTimings');
    expect(offered.responseTimings.policy.allowedRoles).toEqual(['system']);
  });

  it('a composition module exports its register, its consumers and jobs, and its one seam for learning', () => {
    expect(Object.keys(assessmentComposition).sort()).toEqual(['assessmentConsumers', 'assessmentForLearning', 'assessmentJobs', 'register']);
  });

  it('refuses a seam built without a dependency, as register does', () => {
    expect(() => assessmentComposition.assessmentForLearning({} as never)).toThrow(/missing required dependency/u);
  });
});

describe('what scoring offers learning (M7-02)', () => {
  const offered = scoringComposition.scoringForLearning({ pool, clock, identifiers, audit, principals });

  it('is exactly one read, the system\'s alone, and no command', () => {
    expect(Object.keys(offered)).toEqual(['outcomesForAttempt']);
    expect(offered.outcomesForAttempt.name).toBe('GetAttemptOutcomes');
    expect(offered.outcomesForAttempt.policy.allowedRoles).toEqual(['system']);
  });

  it('a composition module exports its register and its two seams, and nothing else at runtime', () => {
    expect(Object.keys(scoringComposition).sort()).toEqual(['register', 'scoringForAssessment', 'scoringForLearning']);
  });

  it('refuses a seam built without a dependency, as register does', () => {
    expect(() => scoringComposition.scoringForLearning({ pool } as never)).toThrow(/missing required dependency/u);
  });
});

describe('learning’s own composition (M7-04, M7-16)', () => {
  it('offers the one constructor and the vocabulary the root checks against, the recorder the relay\'s consumer calls, and the learner\'s routes', () => {
    expect(Object.keys(learningComposition).sort()).toEqual(['EVIDENCE_OUTCOMES', 'createMasteryEvidence', 'learningForAssessment', 'learningForLearner', 'learningForRelay', 'register']);
  });

  it('offers exactly two handlers to assessment, a learner\'s own, each answering in concept identifiers (M8-21)', () => {
    const offered = learningComposition.learningForAssessment({ pool });
    expect(Object.keys(offered).sort()).toEqual(['learnerScope', 'missedQuestions', 'remediationConcepts']);
    expect([offered.remediationConcepts.name, offered.learnerScope.name]).toEqual(['SuggestRemediationConcepts', 'GetLearnerScope']);
    expect(offered.remediationConcepts.policy.allowedRoles).toEqual(['learner']);
    expect(offered.learnerScope.policy.allowedRoles).toEqual(['learner']);
    expect([offered.missedQuestions.name, offered.missedQuestions.policy.allowedRoles]).toEqual(['GetMissedQuestions', ['learner']]);
  });

  it('offers exactly seventeen handlers to the learner, each theirs alone, and the routes are made of nothing else (M7-38, M7-42, M7-46, M7-47, M7-52, M8-20, M8-28, M8-29)', () => {
    const offered = learningComposition.learningForLearner({ curriculum: noCurriculum, pool, clock, identifiers, standings: { standings: async () => ({ ok: true, value: [] }) }, paceSlots: { unansweredSlotsForAttempt: async () => ({ ok: true, value: [] }), paceSlotsForAttempt: async () => ({ ok: true, value: [] }) } });
    expect(Object.keys(offered).sort()).toEqual(['conceptEvidence', 'conceptMap', 'conceptNames', 'createBookmark', 'examChoices', 'getProfile', 'getReport', 'learnerScope', 'listBookmarks', 'listErrorEntries', 'paceAnalytics', 'remediationConcepts', 'reviewPlan', 'scopeOptions', 'setErrorCause', 'skipOnboarding', 'updateProfile']);
    expect(Object.values(offered).map((handler) => handler.name).sort()).toEqual(['CreateBookmark', 'GetConceptEvidence', 'GetConceptMap', 'GetConceptNames', 'GetDiagnosticReport', 'GetLearnerProfile', 'GetLearnerScope', 'GetPaceAnalytics', 'GetReviewPlan', 'GetScopeOptions', 'ListBookmarks', 'ListErrorEntries', 'ListExamChoices', 'SetErrorCause', 'SkipOnboarding', 'SuggestRemediationConcepts', 'UpdateLearnerProfile']);
    for (const handler of Object.values(offered)) expect(handler.policy.allowedRoles, handler.name).toEqual(['learner']);
    expect(() => learningComposition.learningForLearner({ curriculum: noCurriculum, pool } as never)).toThrow(/missing required dependency/u);
    expect(() => learningComposition.register({ pool, clock, identifiers, standings: offered.listBookmarks as never, paceSlots: {} as never } as never)).toThrow(/missing required dependency: principals/u);
  });

  it('offers exactly two handlers to the relay, the system\'s alone', () => {
    const offered = learningComposition.learningForRelay({ pool, clock, identifiers });
    expect(Object.keys(offered)).toEqual(['recordEvidence', 'generateReport']);
    expect(Object.values(offered).map((handler) => handler.name)).toEqual(['RecordMasteryEvidence', 'GenerateDiagnosticReport']);
    for (const handler of Object.values(offered)) expect(handler.policy.allowedRoles, handler.name).toEqual(['system']);
  });

  it('refuses a seam built without a dependency, as register does', () => {
    expect(() => learningComposition.learningForRelay({ pool } as never)).toThrow(/missing required dependency/u);
  });
});
