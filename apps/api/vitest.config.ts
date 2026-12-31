import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // Integration specs share one database and reshape its schema, so no two
    // spec files may run at the same time.
    fileParallelism: false,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.spec.ts', 'src/testing/**', 'src/fitness-fixtures/**'],
      // ENGINEERING-HANDBOOK §5: ≥80% line and ≥70% branch overall, and 100%
      // branch on marking. A drop below these fails the build.
      thresholds: {
        lines: 80,
        branches: 70,
        functions: 80,
        statements: 80,
        'src/contexts/curriculum/domain/value-objects/marking-rule-set.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/curriculum/domain/value-objects/marking-rule-set-hash.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/curriculum/domain/value-objects/marking-rule.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/curriculum/domain/value-objects/award.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/curriculum/domain/value-objects/condition.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // The 100% rule follows correctness-bearing-ness, not layer
        // (ADR-0008). It covers every module that determines *what* gets
        // scored or *how*: the scoring domain, both repositories, and the
        // application code that resolves which rule set version, item
        // versions and profile version get pinned, plus the authorization
        // that decides whether a re-score runs at all.
        //
        // A bug in any of those yields a correct score computed over the wrong
        // inputs — which looks right, passes review, and is worse than a crash.
        //
        // Excluded: modules that only move a finished result around, and
        // type-only modules, where a threshold would be theatre because there
        // is no runtime code to cover. `scoring-rules.spec.ts` sweeps for any
        // in-scope module missing a threshold.
        'src/contexts/scoring/domain/result.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/scoring-error.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/scoring-input.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/answer-key.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/numeric/normalize.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/numeric/decimal.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/numeric/compare.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/numeric/unit.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/numeric/answer-form.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/marking-rule-data.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/conditions/evaluate-condition.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/awards/apply-award.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/overrides/apply-overrides.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/rule-selection.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/item-outcome.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/curriculum/domain/value-objects/aggregation-spec.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/aggregation-data.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/aggregate-scores.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/score-record.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/score-attempt.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/schema-version-registry.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/rescoring-operation.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/domain/rescoring-dry-run.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/infrastructure/score-record.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/infrastructure/rescoring-operation.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/application/authorization.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/application/handler-registry.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/application/handlers/scoring-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/application/handlers/rescoring-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/scoring/application/queries/scoring-queries.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // Content, under the same ADR-0008 rule. "Correctness-bearing" reads
        // here as *determines what gets published* — a body that validates is
        // a body that can reach a student, and a defect in this validator is
        // an unrenderable item on one of four surfaces, or an equation with no
        // reading order. Thresholds land with the module, never after it.
        'src/contexts/content/application/answer-key-projection.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // Content authoring. An authoring handler decides who may touch a draft and
        // whether an edit lands at all; a gap here is either somebody else's
        // answer key edited, or an author's work silently lost.
        'src/contexts/content/application/authorization.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M4-26. A role reaching a review capability DEC-M4-9/DEC-M4-1 never
        // assigned it is exactly the class of bug this rule exists to catch.
        'src/contexts/content/application/review/policies.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M4-27. Exercised by the integration project (real Postgres).
        'src/contexts/content/application/review/handlers/assignment-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M4-29. Exercised by the integration project (real Postgres).
        'src/contexts/content/application/review/handlers/reviewer-edit-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M4-31. Exercised by the integration project (real Postgres).
        'src/contexts/content/application/review/handlers/ageing-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M4-32. Exercised by the integration project (real Postgres).
        'src/contexts/content/application/review/handlers/fingerprint-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/review/queries/duplicate-queries.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/review/queries/queue-queries.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/handler-registry.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/handlers/unfinished-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/unfinished.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/handlers/authoring-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/handlers/stimulus-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/handlers/solution-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/handlers/media-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/ports.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // The handler that decides which version students see. ADR-0008's
        // "correctness-bearing" reads here as: a defect publishes the wrong
        // thing, or publishes something that should not have been.
        'src/contexts/content/application/handlers/lifecycle-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // A question and its solution submitted, decided and published together: a defect here publishes half a question or approves one nobody could open.
        'src/contexts/content/application/handlers/question-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/queries/question-queries.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/outbox-emitter.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // Import decides what enters the corpus and under whose licence.
        'src/contexts/content/application/import/import-batch.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/handlers/import-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // The boundary that keeps a key off a learner's screen (DEC-4).
        'src/contexts/content/application/queries/delivery-queries.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/queries/authoring-queries.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/review-decision.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/review/review-assignment.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/review/queue-ordering.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/review/self-review.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/review/ageing.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/review/review-policy.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/review/rejection-taxonomy.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/review/decision-evidence.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/review/edit-scope.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/review/fingerprint.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/review/trigram.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/review/qc-sampling.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/review-decision.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/transaction-runner.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/review/review-assignment.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/review/review-escalation.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/review/fingerprint.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/review/review-candidate-shown.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/final-answer-agreement.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/events/content-events.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/media-asset.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/solution.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/stimulus.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/item.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // Candidate acceptance (generation). Correctness-bearing by ADR-0008: a candidate that can be
        // accepted unpinned, or out of order, is what INV-01 and F28 exist to stop.
        // The assessment domain decides what a learner did and whether it counts: all of it is
        // correctness-bearing (ADR-0008), so every module carries the threshold.
        'src/contexts/content/infrastructure/published-catalogue.reader.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/queries/catalogue-queries.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/queries/version-taxonomy-queries.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/version-taxonomy.reader.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/queries/item-standing-queries.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/item-standing.reader.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M7-04. The evidence every mastery state is derived from: a wrong value here is a wrong state nothing would flag.
        'src/contexts/learning/domain/mastery-evidence.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M7-12. The thresholds every promotion is decided against: a rule set that validates wrongly changes what counts as knowing something.
        'src/contexts/learning/domain/mastery-rule-set.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M7-13. A wrong session count credits mastery for evidence massed in one afternoon, which is what the rule exists to prevent.
        'src/contexts/learning/domain/study-session.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M7-14. What a learner is told they know, derived from their evidence: a wrong state is a wrong claim about a person.
        'src/contexts/learning/domain/concept-state.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/learning/domain/concept-map.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/learning/application/handlers/record-evidence-handler.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/learning/infrastructure/learning-ledger.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M7-15. The north-star event and its refusals: a gain that is granted wrongly is a claim about a person that nothing would flag.
        'src/contexts/learning/domain/mastery-transition.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M7-16. The relay's consumer decides retry against dead letter, and an attempt dead-lettered wrongly is a mastery update that never happens.
        'src/platform/composition/learning-consumer.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/learning/application/handlers/rule-set-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/learning/application/authorization.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/learning/infrastructure/mastery-rule-set.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M7-05. Decides which responses are evidence and for which concept; an unresolved version must fail the attempt whole.
        'src/platform/composition/learning-evidence.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M7-11. Dates a response for the clauses of D-002 measured on its instant; a wrong instant is a wrong state nothing would flag.
        'src/contexts/assessment/domain/response-timing.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/application/handlers/response-timing-handler.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/anchor-pool.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/infrastructure/anchor-pool.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/blueprint.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/assembly.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/exposure.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/infrastructure/exposure-ledger.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/form-state.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/application/authorization.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/application/handler-registry.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/application/policies.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/application/views.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/application/handlers/form-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/application/handlers/sweep-handler.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/api/assessment.controller.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/api/assessment.module.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/api/problem-details.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/api/dto/assessment-schemas.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/public/composition.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/infrastructure/published-versions.reader.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/form-package.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/application/handlers/package-handler.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/infrastructure/content-form-reader.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/infrastructure/package-signer.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/application/consumers/scoring-consumer.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/application/handlers/expiry-handler.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/queries/scoring-key-queries.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/platform/outbox/relay.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/platform/outbox/payload-discipline.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/platform/scheduling/scheduler.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/platform/scheduling/system-timers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/response-log.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/application/handlers/attempt-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/infrastructure/curriculum-pin-source.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/result.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/uuid.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/assessment-error.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/json-document.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/attempt-state.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/attempt.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/response-event.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/domain/form.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/infrastructure/repository-errors.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/infrastructure/form.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/infrastructure/attempt.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/assessment/infrastructure/response-log.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/domain/result.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/domain/generation-error.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/domain/model-pin.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/domain/generation-candidate.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/domain/precheck-vocabulary.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/domain/json-document.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/domain/generation-run.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/infrastructure/outbox-emitter.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/infrastructure/repository-errors.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/infrastructure/generation-run.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/infrastructure/generation-candidate.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/authorization.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/policies.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/handler-registry.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/queries/candidate-queries.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/compose-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/handlers/run-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/handlers/verdict-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/content-draft-acl.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/handlers/decision-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/domain/uuid.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/domain/version-registry.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/infrastructure/version-registry.repository.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/domain/canonical-json.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/infrastructure/provider/recorded-provider.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M5-37. The provider a deployment has when none was chosen: a gap here is a
        // path on which a proposal or a judgement is answered without a provider.
        'src/contexts/generation/infrastructure/provider/unconfigured-provider.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/handlers/propose-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/infrastructure/content-command-authoring.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/handlers/battery-handlers.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/prechecks/provenance-check.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/prechecks/judge.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/prechecks/solve-input.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/prechecks/verification-check.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/prechecks/judgement-checks.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/prechecks/syllabus-check.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/infrastructure/curriculum-syllabus-reader.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/prechecks/index.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/application/proposal-validation.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/shape.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/proposed-item.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/application/prechecks/content-checks.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/generation/infrastructure/content-proposal-checks.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/content-error.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/content-body.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/content-body-projections.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/item.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/item-lifecycle.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/item-version.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/licensing-status.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/locale-variant.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/media-asset.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/pre-submission-validation.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/provenance.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/publication-preconditions.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/response-specification.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/solution.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/stimulus.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/contexts/content/domain/taxonomy-tag.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M0-09, closes D27. Decides whether an item can publish — a gap
        // here is a render failure silently softened to a warning, or a
        // surface silently dropped from what gets checked.
        'src/contexts/content/infrastructure/render-validator.adapter.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M0-26. This decides what boots and what closes — a gap here is a
        // leaked pool on shutdown (the real bug this threshold's own proof
        // found) or an override silently reaching the production path.
        'src/platform/composition/app-factory.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M0-02. This decides what a secret is and what boots — a gap here
        // is a signing key with no default reaching production, or a
        // malformed value reaching the application silently coerced.
        'src/platform/config/config.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M0-03. This decides what leaks — a gap here is PII reaching a log
        // line because a key nobody reviewed was let through the allowlist.
        'src/platform/observability/serializer.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/platform/observability/logger.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M0-04. The span tree that stands in for a trace until an OTel
        // exporter exists (D31) — a gap here is a parent link that silently
        // breaks, or PII surviving into a span the way it would a log line.
        'src/platform/observability/telemetry.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/platform/observability/recording-telemetry.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M0-05. This decides who is who — a gap here is a forged token
        // accepted, an unknown principal kind coerced, or an expired token
        // treated as live.
        'src/platform/auth/roles.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/platform/auth/token.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M0-06. The one PrincipalResolver every context's controller
        // depends on — a gap here is a refusal that leaks the token, or one
        // context quietly seeing a different notion of "authenticated" than
        // another.
        'src/platform/auth/principal-resolver.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M0-07. The one adapter serving every context's audit port — a gap
        // here is a compliance record silently wrong or silently missing.
        // Exercised by the integration project (real Postgres); the threshold
        // holds over the combined run, not the unit-only one.
        'src/platform/persistence/audit-recorder.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M4-22 (DEC-M4-4, ADR-0020). The TypeScript specification the audit
        // chain's PL/pgSQL twin is asserted byte-identical against.
        'src/platform/persistence/audit-link.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M4-23/M4-24. Exercised by the integration project (real Postgres).
        'src/platform/persistence/audit-chain.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        'src/platform/persistence/audit-anchor.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M4-25. F41.
        'src/platform/persistence/audit-chain-verify.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M0-08. Closes D22 — a gap here is a retried autosave rewriting a
        // row or writing a second audit record.
        'src/platform/persistence/idempotency-store.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
        // M0-10. A gap here is a path-traversal key reaching the
        // filesystem, or the filesystem adapter silently standing in for
        // S3 in production instead of refusing to boot.
        'src/platform/persistence/filesystem-media-store.ts': {
          branches: 100,
          lines: 100,
          functions: 100,
          statements: 100,
        },
      },
    },
    projects: [
      {
        test: {
          name: 'unit',
          globals: true,
          environment: 'node',
          include: ['src/**/*.spec.ts'],
          exclude: ['src/**/*.integration.spec.ts'],
        },
      },
      {
        test: {
          name: 'integration',
          globals: true,
          environment: 'node',
          include: ['src/**/*.integration.spec.ts'],
          /**
           * **Thirty seconds, not vitest's five.** Thirty-four tests here run a
           * full `revertMigrations`/`applyMigrations` cycle inside the test
           * body, and the migration count grows with every milestone — 25 and
           * counting. Five seconds is a unit-test default; against a real
           * database doing real DDL it is a clock these tests race, and the
           * race gets tighter each track.
           *
           * This was not theoretical: `content-schema.integration.spec.ts`'s
           * up-down-up test timed out on a CI runner at `ae67899`, passed on
           * the commit before and the commit after, and nothing about it had
           * changed. A correct test reported as a failure because the machine
           * was slower is the same defect class ENGINEERING-HANDBOOK §5's
           * condition-not-duration rule exists to prevent.
           *
           * A test that genuinely hangs now takes 30s to say so. That is the
           * trade, and it is the right one: this suite already runs in minutes,
           * and a false red costs more than a slow true one.
           */
          testTimeout: 30_000,
          // Integration specs share one database and reshape its schema, so
          // they run one file at a time, in one worker.
          sequence: { concurrent: false },
          pool: 'forks',
          poolOptions: { forks: { singleFork: true } },
        },
      },
    ],
  },
});
