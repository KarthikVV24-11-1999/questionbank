import type { ReactNode } from 'react';
import type { AnswerFacts } from '../practice/verdict-events.js';
import type { SlotCheckDto, SlotSolutionDto, Verdict } from '../api/schemas.js';
import type { AssessmentApi } from '../api/assessment-api.js';
import type { PracticeReview } from '../practice/review.js';
import type { ScreenContext } from './screen-context.js';

/**
 * What the sitting of a practice run is given beyond a paper's (M8-33): the solution of a question once it is checked, the telling of the outcome to analytics, and the means of adding
 * questions to the run. A paper is given none of them, which is what makes it a paper: its answers are not judged while it is open, and its screen is not changed by any of this.
 */
export interface PracticeLinks {
  /** The top of every page, shown again once the run is over and the person is no longer sitting. */
  readonly header?: ReactNode;
  /** The question to have open when the result is shown. */
  readonly openQuestion?: string;
  /** What a question of a submitted run came to: the answer handed in and the right one. */
  readonly reveal: (slotId: string) => Promise<SlotCheckDto>;
  /** What the topics of the run are called, or null where it is about no one topic or the name cannot be read. */
  readonly about: (conceptIdentityIds: readonly string[]) => Promise<string | null>;
  /** Whether the learner asked to check this run's answers at the end and not one at a time, kept on the device. */
  readonly endChecking: { readonly read: () => boolean; readonly write: (atEnd: boolean) => void };
  /**
   * The solution of a question that has been checked, at the depth the plan allows: `full` first, `basic` if it is refused. `null` when the question has none, which the screen says plainly.
   * Rejects when it cannot be had.
   */
  readonly solution: (slotId: string) => Promise<SlotSolutionDto | null>;
  /** The learner has been told how a checked answer came out: once for each answer, whoever asks how often. */
  readonly told: (slotId: string, answerKey: string, verdict: Verdict, facts: AnswerFacts) => void;
  /** What the end of the run says besides the count: the topic of each question and the one thing to do next (P-3). Never rejects: what cannot be read is left out. */
  readonly review: () => Promise<PracticeReview>;
  /** What the end of the run starts the next practice with: the same buttons the home screen has, so that what the result names is one tap away and not a link back to Home. */
  readonly begin?: { readonly assessment: Pick<AssessmentApi, 'createPracticeAttempt' | 'createDiagnosticAttempt' | 'startAttempt' | 'getPracticeAvailability'>; readonly context: ScreenContext; readonly onOpen: (href: string) => void };
  /** Adds questions to the run and brings the screen up on the run as it now is, with the package it now has, verified as the first was. Rejects with words for the learner. Absent for a run that is not added to (the diagnostic is a fixed length). */
  readonly grow?: () => Promise<void>;
}
