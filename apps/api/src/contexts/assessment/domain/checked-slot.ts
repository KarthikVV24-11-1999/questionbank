declare const checkedSlotBrand: unique symbol;

/**
 * A slot the learner has checked (Track P, ADR-0066). **It cannot be made from an attempt id and a slot id by anyone who asks**: the brand makes the type
 * nominal, and the one place that constructs a value is the repository that writes and reads `assessment.slot_check`
 * (`infrastructure/slot-check.repository.ts`). The correct answer of a question is read only through one of these, so reaching it for a slot that has not been
 * checked is a type error, the way a solution is reached only through a `ReleasedSlot`. A fitness rule fails a second constructor.
 *
 * Being checked is also what makes the answer final: from the row's existence the database refuses every event that would change it.
 */
export interface CheckedSlot {
  readonly [checkedSlotBrand]: true;
  readonly attemptId: string;
  readonly slotId: string;
  readonly itemVersionId: string;
}

/**
 * Makes a `CheckedSlot`. **Only the repository behind `assessment.slot_check` calls this**, and the fitness rule `CHECKED_SLOT_FORGED` fails any other production caller.
 * Tests build one through the in-memory slot checks in `testing/assessment-fakes.ts`.
 */
export function makeCheckedSlot(attemptId: string, slotId: string, itemVersionId: string): CheckedSlot {
  return Object.freeze({ attemptId, slotId, itemVersionId }) as CheckedSlot;
}
