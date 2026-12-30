import type { JSX, ReactNode } from 'react';
import type { AssessmentApi } from '../api/assessment-api.js';
import type { ProfileApi } from '../api/learning-api.js';
import { loadReview, type ReviewReads } from '../practice/review.js';
import { nameTopicsSoftly, topicName } from '../names/topic-names.js';
import { pinsOf } from '../home/exam-pins.js';
import { NAMES_PER_REQUEST } from '../api/learning-api.js';
import type { Verdict } from '../api/schemas.js';
import type { BootResult, RunKind } from '../bootstrap.js';
import { unreachable } from '../bootstrap.js';
import type { AnswerFacts } from '../practice/verdict-events.js';
import { screenHref, type ScreenContext } from './screen-context.js';
import { Root } from './Root.js';

/**
 * The practice run, sat (M8-24, closes D87; DEC-M8-15 in docs/IMPLEMENTATION-DECISIONS.md). It is the same screen a paper is sat on, one question at a time with the palette, the sync indicator and the confirmation before
 * it is finished, over a run's own package: the answers go into the response log the paper's go into, by the same writer, and are sent by the same session after the commit
 * that holds them. Nothing about delivery is rebuilt here; a second runtime for practice would have been the second set of bugs.
 *
 * What differs is stated, not hidden. A run has no clock, so none is shown and none submits it. It can be put down and picked up (the link above the question), which a paper cannot. It
 * is finished through the attempt routes like a paper, and its result is read the same way and says `pending` until it has been scored.
 *
 * **It checks an answer when the learner asks, and can be added to** (M8-33, closes D111; DEC-M8-20 in docs/IMPLEMENTATION-DECISIONS.md; ADR-0066). Choosing an answer says nothing; checking one makes it final, and then the
 * screen shows the right answer, the learner's own, and the solution this file fetches. With no connection a check waits and the answer stays saved. Adding questions asks the server for more, then brings the run up again, which fetches the package the run now has and verifies it as the first was.
 */
export interface PracticeScreenProps {
  readonly boot: () => Promise<BootResult>;
  readonly every: (ms: number, fn: () => void) => () => void;
  readonly onOnline: (fn: () => void) => () => void;
  readonly onUpdateWanted?: () => void;
  readonly assessment: Pick<AssessmentApi, 'getSlotSolution' | 'growPracticeAttempt' | 'checkSlot' | 'getPracticeAvailability'>;
  /** What is kept on this device about a run: what it was asked to be, for when the server cannot say, and how the learner chose to check it. */
  /** Shown above the result, when the run is over. */
  readonly header?: ReactNode;
  /** The question to have open on the result, where the learner came to read one again. */
  readonly openQuestion?: string | null;
  readonly memory?: { readonly read: (key: string) => string | null; readonly write: (key: string, value: string) => void };
  /** What the end of the run reads from Learning: the topic of each question, and what to do next. */
  readonly learning: ReviewReads;
  readonly profiles?: Pick<ProfileApi, 'getProfile'>;
  /** What the end of the run starts the next practice with, and the page it is started from. Absent, and the result names the next step and offers no button for it. */
  readonly starting?: { readonly assessment: Pick<AssessmentApi, 'createPracticeAttempt' | 'createDiagnosticAttempt' | 'startAttempt' | 'getPracticeAvailability'>; readonly context: ScreenContext };
  readonly attemptId: string;
  /** The telling of a verdict to analytics, made once for the page (`practice/verdict-events.ts`). */
  readonly told: (slotId: string, answerKey: string, verdict: Verdict, facts: AnswerFacts) => void;
  /** Brings the page up on an address: how a run is opened again once it has more questions. */
  readonly onOpen: (href: string) => void;
}

/** The HTTP status a client error carries, from the client's own error or a plain one. */
const statusOf = (error: unknown): number | null => {
  const carrier = error as { status?: unknown; problem?: { status?: unknown } };
  const status = carrier.status ?? carrier.problem?.status;
  return typeof status === 'number' ? status : null;
};

/** How many questions one tap adds. */
export const QUESTIONS_ADDED = 5;

export function PracticeScreen({ boot, every, onOnline, onUpdateWanted, assessment, learning, profiles, starting, attemptId, told, onOpen, memory, openQuestion = null, header }: PracticeScreenProps): JSX.Element {
  const runKey = `qb.run.${attemptId}`;
  const checkKey = `qb.check.${attemptId}`;
  /** The server says what a run is; where it cannot be asked, what it said when the run was last opened here stands. */
  const bootRun = async (): Promise<BootResult> => {
    const booted = await boot();
    if (booted.kind !== 'ready') return booted;
    if (booted.run !== undefined) {
      memory?.write(runKey, JSON.stringify(booted.run));
      return booted;
    }
    const kept = memory?.read(runKey) ?? null;
    return kept === null ? booted : { ...booted, run: JSON.parse(kept) as RunKind };
  };
  const practice = {
    ...(header === undefined ? {} : { header }),
    ...(openQuestion === null ? {} : { openQuestion }),
    reveal: (slotId: string) => assessment.checkSlot(attemptId, slotId),
    about: async (conceptIdentityIds: readonly string[]): Promise<string | null> => {
      if (conceptIdentityIds.length === 0) return null;
      const exam = pinsOf(profiles === undefined ? null : await profiles.getProfile().catch(() => null));
      if (exam === null) return null;
      const names = await nameTopicsSoftly(learning, conceptIdentityIds.slice(0, NAMES_PER_REQUEST).map((conceptIdentityId) => ({ taxonomyVersionId: exam.taxonomyVersionId, conceptIdentityId })));
      const [only, ...more] = conceptIdentityIds;
      if (more.length === 0) return names.has(only as string) ? topicName(names, only as string) : null;
      // the chapter is the one whose name stands above every other topic of the run
      const named = [...names.values()];
      return named.find((chapter) => named.every((other) => other === chapter || other.path.includes(chapter.name)))?.name ?? null;
    },
    endChecking: { read: () => memory?.read(checkKey) === 'end', write: (atEnd: boolean) => memory?.write(checkKey, atEnd ? 'end' : 'each') },
    solution: async (slotId: string) => {
      try {
        // the full depth says why the option the learner chose is tempting; where the plan does not hold it the server refuses with 402 and the basic depth, which is never withheld, is what is shown
        try {
          return await assessment.getSlotSolution(attemptId, slotId, 'full');
        } catch (error) {
          if (statusOf(error) !== 402) throw error;
          return await assessment.getSlotSolution(attemptId, slotId, 'basic');
        }
      } catch (error) {
        if (statusOf(error) === 404) return null;
        throw error;
      }
    },
    told,
    review: () => loadReview(learning, profiles, attemptId, (ids) => assessment.getPracticeAvailability(ids)),
    ...(starting === undefined ? {} : { begin: { ...starting, onOpen } }),
    grow: async (): Promise<void> => {
      try {
        await assessment.growPracticeAttempt(attemptId, QUESTIONS_ADDED);
      } catch (error) {
        throw unreachable(error) ? new Error('More questions need a connection. Your run is as it was.') : error;
      }
      onOpen(screenHref({ practice: attemptId }));
    },
  };
  return <Root boot={bootRun} every={every} onOnline={onOnline} {...(onUpdateWanted === undefined ? {} : { onUpdateWanted })} leaveHref={screenHref({})} practice={practice} />;
}
