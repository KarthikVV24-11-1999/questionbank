import type { JSX } from 'react';
import type { ResultDto } from '../api/schemas.js';
import type { SittableSlot } from '../package/types.js';
import type { PracticeReview } from '../practice/review.js';
import { DiagnosticButton } from './DiagnosticButton.js';
import { PractiseButton } from './PractiseButton.js';
import type { PracticeLinks } from './practice-links.js';
import { screenHref } from './screen-context.js';
import { useRemote } from './use-remote.js';

/**
 * The end of a practice run (Track P, P-3): how many were right, then each question with its topic and how it went, then the one thing to do next and a way to see where they stand.
 * A paper's result is not this and is not changed by it.
 *
 * **Counts and words only.** The topic of a question comes from Learning (`practice/review.ts`) and is left out where there is none; the next action is the home screen's own rule. Where they stand is a
 * link, not a claim made here: a standing is asserted only on enough answers and says "too early to say" until then (D-002), and a run of ten says nothing about a topic that the map would not.
 *
 * **It leads with the count, and each question is a row** (Track Q): the topic on the left, how it went on the right, in a word and a shape. The next step is the button that starts it, the same one the home screen has:
 * what the result names is one tap away, and the way back to Home is the one link the screen below carries, not a second.
 */
const HOW: Readonly<Record<string, { readonly words: string; readonly kind: 'right' | 'wrong' | 'other' }>> = {
  correct: { words: 'Right', kind: 'right' },
  incorrect: { words: 'Wrong', kind: 'wrong' },
  unattempted: { words: 'Not answered', kind: 'other' },
  indeterminate: { words: 'Marked by hand later', kind: 'other' },
};
const how = (correctness: string) => HOW[correctness] ?? { words: 'Not counted', kind: 'other' as const };

export function PracticeResult({ result, slots, practice }: { readonly result: ResultDto; readonly slots: readonly SittableSlot[]; readonly practice: PracticeLinks }): JSX.Element {
  const outcomes = new Map((result.score?.itemOutcomes ?? []).map((outcome) => [outcome.slotId, outcome.correctness]));
  const right = [...outcomes.values()].filter((correctness) => correctness === 'correct').length;
  const review = useRemote(() => practice.review());
  return (
    <section aria-label="Result">
      <h1 className="qb-count">
        {right} of {slots.length} right
      </h1>
      <ol aria-label="How each question went" className="qb-rows">
        {slots.map((slot) => {
          const topic = review.status === 'loaded' ? review.value.topicOf.get(slot.slotId) : undefined;
          const outcome = how(outcomes.get(slot.slotId) ?? 'unattempted');
          return (
            <li key={slot.slotId}>
              <span className="qb-row__what">
                Question {slot.ordinal}
                {topic === undefined ? '' : ` · ${topic}`}
              </span>
              <span className="qb-row__how" data-how={outcome.kind}>
                {outcome.words}
              </span>
            </li>
          );
        })}
      </ol>
      {review.status === 'loaded' ? <Next review={review.value} practice={practice} /> : null}
      <p>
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
          then={action.then}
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
