import { projectLog } from '../../domain/response-log.js';
import type { AttemptRepository, ResponseLog, SlotChecks } from '../../domain/repository-ports.js';
import { err, ok, type Result } from '../../domain/result.js';
import { applicationError, fromAssessment, type ApplicationError } from '../authorization.js';
import type { CheckSlot } from '../commands/attempt-commands.js';
import type { Handler } from '../handler-registry.js';
import { CHECK_SLOT_POLICY } from '../policies.js';
import type { ApplicationContext, CorrectAnswer, ResponseJudge } from '../ports.js';
import { gate, ownAttempt } from './attempt-handlers.js';

/**
 * What a learner is told when they check a slot of a practice run (ADR-0066, FR-PRA-04). **Built field by field**, so a field the key gains next year does not
 * cross unless someone writes it here: the slot, the word, the answer that was judged, and the right answer. Not the marks, not the rule's explanation, not the key itself.
 */
export const CHECK_OUTCOMES = ['correct', 'incorrect', 'unattempted', 'indeterminate'] as const;
export type CheckOutcome = (typeof CHECK_OUTCOMES)[number];

export interface SlotCheckView {
  readonly attemptId: string;
  readonly slotId: string;
  readonly outcome: CheckOutcome;
  /** The answer that was judged, as the learner gave it; `null` when nothing was answered. It is final: the database refuses any later change. */
  readonly answer: unknown;
  readonly correct: CorrectAnswer;
}

export interface SlotCheckDependencies {
  readonly attempts: Pick<AttemptRepository, 'findById'>;
  readonly responses: Pick<ResponseLog, 'findByAttempt'>;
  readonly checks: SlotChecks;
  readonly judge: ResponseJudge;
}

/**
 * Checks one slot of the learner's own practice run, and makes its answer final.
 *
 * **Order is the safety.** The check row is written first (`checks.check`, which takes the attempt row FOR UPDATE and commits), and only then is the log read and judged. An answer
 * that was being written when the check arrived is in that log; any answer after it is refused by the database (`SLOT_ALREADY_CHECKED`). So the answer judged is the answer that stands,
 * and the solution that opens with the check cannot be read and then answered.
 *
 * **Sending it again returns the same answer and writes nothing.** The log is closed for that slot, so the judge is asked the same question and the row is not written twice.
 *
 * **While it is open, only a run that pinned immediate feedback.** A mock and the diagnostic pinned `deferred` and are refused whatever is asked (`FEEDBACK_NOT_IMMEDIATE`), before and by the table.
 * **A practice run that has been submitted may be read back**, checked or not and whatever it pinned: its answers can no longer change, so saying how one came out gives nothing away. Nothing is written.
 * Checking with nothing answered is allowed and says `unattempted`: it is the explicit skip FRS 277 asks for, and it opens the solution the same way.
 *
 * What this surface is, and is not, for the key-free argument is set out in ADR-0066 (which amends ADR-0050): the verdict and the right answer of a question the learner can no longer change are served;
 * the key, the rule and the marks are not, and the right answer is reached only through a `CheckedSlot`.
 */
export class CheckSlotHandler implements Handler<CheckSlot, SlotCheckView> {
  readonly name = 'CheckSlot';
  readonly policy = CHECK_SLOT_POLICY;

  constructor(private readonly deps: SlotCheckDependencies) {}

  async handle(command: CheckSlot, context: ApplicationContext): Promise<Result<SlotCheckView, ApplicationError>> {
    const denied = gate(this.policy, context);
    if (denied !== null) return err(denied);
    const owned = await ownAttempt(this.deps, command.attemptId, context);
    if (!owned.ok) return owned;
    const attempt = owned.value;

    const finished = attempt.mode === 'practice' && attempt.state === 'submitted';
    if (!finished && (attempt.mode !== 'practice' || attempt.deliveryPolicy['feedbackMode'] !== 'immediate')) {
      return err(applicationError('RuleViolation', 'FEEDBACK_NOT_IMMEDIATE', 'only a practice run can be checked while it is being sat', 'attemptId'));
    }
    if (!finished && attempt.state !== 'in_progress') {
      return err(applicationError('PreconditionFailed', 'ATTEMPT_NOT_IN_PROGRESS', `a ${attempt.state} attempt cannot have an answer checked`, 'state'));
    }
    if (!attempt.slots.some((slot) => slot.slotId === command.slotId)) {
      return err(applicationError('NotFound', 'NOT_FOUND', `no slot ${command.slotId} in this attempt`, 'slotId'));
    }

    const checked = finished ? await this.deps.checks.finished(attempt.attemptId, command.slotId) : await this.deps.checks.check(attempt.attemptId, command.slotId);
    if (!checked.ok) {
      if (checked.error.message.startsWith('assessment_slot_check_refused')) {
        return err(applicationError('RuleViolation', 'CHECK_REFUSED', 'this attempt can no longer be checked', 'attemptId'));
      }
      return err(fromAssessment(checked.error));
    }

    // Only now: the row is committed, so the log below is the log that stands.
    const events = await this.deps.responses.findByAttempt(attempt.attemptId);
    if (!events.ok) return err(fromAssessment(events.error));
    // an answer that reached the server after the submission is not the one that was handed in
    const answer = projectLog(attempt, events.value.filter((event) => !event.afterSubmission)).slots.find((slot) => slot.slot === command.slotId)?.answer ?? null;

    const correct = await this.deps.judge.correctAnswerOf(checked.value, context);
    if (!correct.ok) return correct;

    let outcome: CheckOutcome = 'unattempted';
    if (answer !== null) {
      const judged = await this.deps.judge.judge(attempt, command.slotId, answer, context);
      if (!judged.ok) return judged;
      outcome = (CHECK_OUTCOMES as readonly string[]).includes(judged.value) ? (judged.value as CheckOutcome) : 'indeterminate';
    }
    return ok(Object.freeze({ attemptId: attempt.attemptId, slotId: command.slotId, outcome, answer, correct: correct.value }));
  }
}
