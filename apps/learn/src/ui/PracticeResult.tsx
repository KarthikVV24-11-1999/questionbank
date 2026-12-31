import { useEffect, type JSX } from 'react';
import type { ResultDto } from '../api/schemas.js';
import type { SittableSlot } from '../package/types.js';
import type { PracticeReview } from '../practice/review.js';
import { DiagnosticButton } from './DiagnosticButton.js';
import { PractiseButton } from './PractiseButton.js';
import { AfterCheck } from './AfterCheck.js';
import { QuestionPane } from './QuestionPane.js';
import type { PracticeLinks } from './practice-links.js';
import { screenHref } from './screen-context.js';
import { useAsk, useRemote } from './use-remote.js';
import { Failed } from './Failed.js';

/**
 * The end of a practice run: how many were right, then each question with its topic and how it went, then the one thing to do next and a way to see where they stand.
 * A paper's result is not this and is not changed by it.
 *
 * **Counts and words only.** The topic of a question comes from Learning (`practice/review.ts`) and is left out where there is none; the next action is the home screen's own rule. Where they stand is a
 * link, not a claim made here: a standing is asserted only on enough answers and says "too early to say" until then (D-002), and a run of ten says nothing about a topic that the map would not.
 *
 * **It leads with the count, and each question is a row**: the topic on the left, how it went on the right, in a word and a shape. The next step is the button that starts it, the same one the home screen has:
 * what the result names is one tap away, and the way back to Home is the one link the screen below carries, not a second.
 */
const HOW: Readonly<Record<string, { readonly words: string; readonly kind: 'right' | 'wrong' | 'other' }>> = {
  correct: { words: 'Right', kind: 'right' },
  incorrect: { words: 'Wrong', kind: 'wrong' },
  unattempted: { words: 'Not answered', kind: 'other' },
  indeterminate: { words: 'Marked by hand later', kind: 'other' },
};
const how = (correctness: string) => HOW[correctness] ?? { words: 'Not counted', kind: 'other' as const };

/** How long was spent on a question, as a person says it. */
function spent(ms: number): string {
  const seconds = Math.round(ms / 1_000);
  const minutes = Math.floor(seconds / 60);
  return minutes === 0 ? `${seconds} s` : `${minutes} min ${seconds % 60} s`;
}

/** One question of the run, shut to a row and opened to the question itself: the answer given, the right one, the solution and the time. Read when it is opened and not before. */
function ResultRow({ slot, topic, outcome, timeOnItemMs, stimulus, practice }: { readonly slot: SittableSlot; readonly topic: string | undefined; readonly outcome: { readonly words: string; readonly kind: string }; readonly timeOnItemMs: number; readonly stimulus: unknown; readonly practice: PracticeLinks }): JSX.Element {
  const opened = useAsk((slotId: string) => practice.reveal(slotId));
  const check = opened.value;
  useEffect(() => {
    if (practice.openQuestion === slot.slotId) opened.go(slot.slotId);
  }, []);
  return (
    <li>
      <button type="button" className="qb-row" aria-expanded={check !== null} disabled={opened.busy} onClick={() => (check === null ? opened.go(slot.slotId) : opened.reset())}>
        <span className="qb-row__what">
          Question {slot.ordinal}
          {topic === undefined ? '' : ` · ${topic}`}
        </span>
        <span className="qb-row__how" data-how={outcome.kind}>
          {outcome.words}
        </span>
      </button>
      {opened.failure === null ? null : <p role="alert">This question could not be opened just now. Try again.</p>}
      {check === null ? null : (
        <div className="qb-row__open">
          <QuestionPane slot={slot} stimulus={stimulus} answer={check.answer} correct={check.correct} locked onAnswer={() => undefined} onClear={() => undefined} />
          {timeOnItemMs > 0 ? <p>{`Time spent: ${spent(timeOnItemMs)}`}</p> : null}
          <AfterCheck slot={slot} check={check} practice={practice} later />
        </div>
      )}
    </li>
  );
}

export function PracticeResult({ result, slots, practice, times = new Map(), stimuli = new Map(), gaveUp = new Set() }: { readonly result: ResultDto; readonly slots: readonly SittableSlot[]; readonly practice: PracticeLinks; readonly times?: ReadonlyMap<string, number>; readonly gaveUp?: ReadonlySet<string>; readonly stimuli?: ReadonlyMap<string, unknown> }): JSX.Element {
  const outcomes = new Map((result.score?.itemOutcomes ?? []).map((outcome) => [outcome.slotId, outcome.correctness]));
  const right = [...outcomes.values()].filter((correctness) => correctness === 'correct').length;
  const review = useRemote(() => practice.review());
  const total = slots.reduce((sum, slot) => sum + (times.get(slot.slotId) ?? 0), 0);
  return (
    <section aria-label="Result">
      <h1 className="qb-count">
        {right} of {slots.length} right
      </h1>
      {total > 0 ? <p className="qb-quiet">{`Time taken: ${spent(total)}`}</p> : null}
      <ol aria-label="How each question went" className="qb-rows">
        {slots.map((slot) => {
          const topic = review.status === 'loaded' ? review.value.topicOf.get(slot.slotId) : undefined;
          const correctness = outcomes.get(slot.slotId) ?? 'unattempted';
          const outcome = correctness === 'unattempted' && gaveUp.has(slot.slotId) ? { words: 'You didn’t know this one', kind: 'other' } : how(correctness);
          return <ResultRow key={slot.slotId} slot={slot} topic={topic} outcome={outcome} timeOnItemMs={times.get(slot.slotId) ?? 0} stimulus={slot.stimulusVersionId === undefined ? undefined : stimuli.get(slot.stimulusVersionId)} practice={practice} />;
        })}
      </ol>
      {review.status === 'loaded' ? <Next review={review.value} practice={practice} /> : null}
      {review.status === 'failed' ? <Failed message={review.message} again={review.again} /> : null}
      <p className="qb-alone">
        <a href={screenHref({ map: true })}>See where you stand</a>
      </p>
    </section>
  );
}

/** The one next step, named, with the button that starts it where the screen was given the means to start it. */
function Next({ review, practice }: { readonly review: PracticeReview; readonly practice: PracticeLinks }): JSX.Element | null {
  const next = review.next;
  if (next === null || next.action.kind === 'nothing') return null;
  const action = next.action;
  const begin = practice.begin;
  return (
    <section className="qb-card" aria-label="What to do next">
      <p>{action.kind === 'practise' ? `Next: practise ${next.topic ?? 'a topic that needs it'}.` : action.kind === 'diagnostic' ? 'Next: see where you stand across the chapters you have studied.' : 'Next: read your report.'}</p>
      {action.kind === 'practise' && begin !== undefined ? (
        <PractiseButton
          main
          conceptIdentityId={action.conceptIdentityId}
          others={action.then}
          {...(next.topic === null ? {} : { topicName: next.topic })}
          label={next.topic === null ? 'Practise this' : `Practise ${next.topic}`}
          source="recommendation"
          exam={review.exam}
          assessment={begin.assessment}
          context={begin.context}
          onOpen={begin.onOpen}
        />
      ) : null}
      {action.kind === 'diagnostic' && begin !== undefined ? <DiagnosticButton exam={review.exam} assessment={begin.assessment} context={begin.context} onOpen={begin.onOpen} /> : null}
      {action.kind === 'read-report' ? (
        <a className="qb-button qb-button--main" href={screenHref({ report: action.attemptId })}>
          Read your report
        </a>
      ) : null}
    </section>
  );
}
