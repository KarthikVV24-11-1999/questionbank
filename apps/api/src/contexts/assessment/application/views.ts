import type { Attempt } from '../domain/attempt.js';
import { practicePolicyOf } from '../domain/delivery-policy.js';
import type { Form } from '../domain/form.js';
import type { ResponseAnswer, ResponseEvent } from '../domain/response-event.js';

/**
 * The operator's view of a form. It names the item versions the form pins and
 * nothing about what is in them: **no stem, no option, no answer key, no
 * solution**, because a form pins versions and does not contain content. Built
 * field by field, so a field the domain gains next year does not cross unless
 * someone puts it here.
 */
export interface FormSlotView {
  readonly slotId: string;
  readonly ordinal: number;
  readonly itemId: string;
  readonly itemVersionId: string;
  readonly stimulusVersionId?: string;
  readonly marksAvailable: number;
  readonly isAnchor: boolean;
}

export interface FormView {
  readonly formId: string;
  readonly examProfileVersionId: string;
  readonly formType: 'mock' | 'diagnostic';
  readonly state: string;
  readonly sessionRefs: readonly string[];
  readonly publishedAt?: string;
  readonly scheduleWindow?: { readonly opensAt: string; readonly closesAt: string };
  readonly blueprintConformance: Readonly<Record<string, unknown>>;
  readonly sections: readonly {
    readonly ordinal: number;
    readonly sectionSpecRef: string;
    readonly slots: readonly FormSlotView[];
  }[];
}

export function toFormView(form: Form): FormView {
  return Object.freeze({
    formId: form.formId,
    examProfileVersionId: form.examProfileVersionId,
    formType: form.formType,
    state: form.state,
    sessionRefs: Object.freeze([...form.sessionRefs]),
    ...(form.publishedAt === null ? {} : { publishedAt: form.publishedAt }),
    ...(form.scheduleWindow === null ? {} : { scheduleWindow: Object.freeze({ opensAt: form.scheduleWindow.opensAt, closesAt: form.scheduleWindow.closesAt }) }),
    blueprintConformance: form.blueprintConformance,
    sections: Object.freeze(
      form.sections.map((section) =>
        Object.freeze({
          ordinal: section.ordinal,
          sectionSpecRef: section.sectionSpecRef,
          slots: Object.freeze(
            section.slots.map((slot) =>
              Object.freeze({
                slotId: slot.slotId,
                ordinal: slot.ordinal,
                itemId: slot.itemId,
                itemVersionId: slot.itemVersionId,
                ...(slot.stimulusVersionId === null ? {} : { stimulusVersionId: slot.stimulusVersionId }),
                marksAvailable: slot.marksAvailable,
                isAnchor: slot.isAnchor,
              }),
            ),
          ),
        }),
      ),
    ),
  });
}


/**
 * An attempt as its student sees it. **The deadline is the server's**, and `serverNow` lets the device compute its
 * offset once and enforce locally against monotonic time. No slot, item version or key: the package carries what is shown.
 */
export interface AttemptView {
  readonly attemptId: string;
  /** Null for a practice run. */
  readonly formId: string | null;
  readonly mode: string;
  readonly state: string;
  readonly sessionRef: string | null;
  readonly shiftId: string | null;
  readonly slotCount: number;
  /** The selection strategy a practice run pinned (`filtered`, `targeted`, `spaced_review`, `breadth`), so a screen can tell the diagnostic, which is a fixed length, from a run that can be added to. Null for anything that is not a practice run. */
  readonly selectionStrategy: string | null;
  /** The topics a practice run was asked about, so its screen can name them; none for a run that was not asked about topics, and for anything that is not a practice run. */
  readonly conceptIdentityIds: readonly string[];
  /** Null for an untimed attempt. */
  readonly durationMs: number | null;
  /** The one cap on a visit's time on item, pinned for this attempt: the device projects with this value and no other. */
  readonly intervalCapMs: number;
  readonly windowClosesAt: string | null;
  readonly startedAt: string | null;
  readonly deadline: string | null;
  readonly serverNow: string;
  readonly submission: { readonly reason: string; readonly submittedAt: string; readonly pastDeadline: boolean } | null;
}

function practiceOf(attempt: Attempt): { readonly selectionStrategy: string | null; readonly conceptIdentityIds: readonly string[] } {
  const policy = practicePolicyOf(attempt.deliveryPolicy);
  return policy !== null && policy.ok ? { selectionStrategy: policy.value.selectionStrategy, conceptIdentityIds: policy.value.scopeFilter.conceptIdentityIds } : { selectionStrategy: null, conceptIdentityIds: [] };
}

export function toAttemptView(attempt: Attempt, serverNow: string): AttemptView {
  return Object.freeze({
    attemptId: attempt.attemptId,
    formId: attempt.formId,
    mode: attempt.mode,
    state: attempt.state,
    sessionRef: attempt.sessionRef,
    shiftId: attempt.shiftId,
    slotCount: attempt.slots.length,
    ...practiceOf(attempt),
    durationMs: attempt.durationMs,
    intervalCapMs: attempt.intervalCapMs,
    windowClosesAt: attempt.windowClosesAt,
    startedAt: attempt.startedAt,
    deadline: attempt.deadline,
    serverNow,
    submission:
      attempt.submission === null
        ? null
        : Object.freeze({
            reason: attempt.submission.reason,
            submittedAt: attempt.submission.submittedAt,
            pastDeadline: attempt.deadline !== null && attempt.submission.submittedAt >= attempt.deadline,
          }),
  });
}

/**
 * One thing the learner did, as a device's engine holds it: the fields of the engine's `ResponseEvent` and nothing the server added (no item version, no
 * receipt instant, no device). A device resuming an attempt it holds no record of rebuilds its log from these (D68).
 */
export interface LoggedEventView {
  readonly eventId: string;
  readonly attemptId: string;
  readonly slot: string;
  readonly sequence: number;
  readonly monotonicMs: number;
  readonly kind: string;
  readonly answer?: ResponseAnswer;
}

/**
 * The attempt, and the log of what has been done in it (D68, DEC-M7-29). **The log, and not a projection of it with the last sequence:** a device rebuilds its
 * state through the attempt engine from the events themselves, so what it shows and the number it gives its next event are both read from the one
 * log, and a projection would be a second account of the attempt for the device to keep in step with it.
 *
 * Events that reached the server after the attempt was submitted are left out. They are kept and not scored, and an attempt takes no new
 * event once it is submitted, so no number they used can be given again.
 */
export interface AttemptWithLogView extends AttemptView {
  readonly events: readonly LoggedEventView[];
  /** The slots the learner has checked: their answers are final, and a reload or a second device must not unlock them. */
  readonly checkedSlotIds: readonly string[];
}

export function toAttemptWithLogView(view: AttemptView, events: readonly ResponseEvent[], checkedSlotIds: readonly string[]): AttemptWithLogView {
  return Object.freeze({
    ...view,
    checkedSlotIds: Object.freeze([...checkedSlotIds]),
    events: Object.freeze(
      events
        .filter((event) => !event.afterSubmission)
        .map((event) =>
          Object.freeze({
            eventId: event.eventId,
            attemptId: event.attemptId,
            slot: event.slotId,
            sequence: event.sequence,
            monotonicMs: event.clientMonotonicMs,
            kind: event.kind,
            ...(event.answer === null ? {} : { answer: event.answer }),
          }),
        ),
    ),
  });
}
