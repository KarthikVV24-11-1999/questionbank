import type { JSX } from 'react';
import type { ResultDto } from '../api/schemas.js';
import type { SittableSlot } from '../package/types.js';
import { TOKENS } from '../tokens.js';
import type { PracticeReview } from '../practice/review.js';
import type { PracticeLinks } from './practice-links.js';
import { screenHref } from './screen-context.js';
import { useRemote } from './use-remote.js';

/**
 * The end of a practice run (Track P, P-3): how many were right, then each question with its topic and how it went, then the one thing to do next and a way to see where they stand.
 * A paper's result is not this and is not changed by it.
 *
 * **Counts and words only.** The topic of a question comes from Learning (`practice/review.ts`) and is left out where there is none; the next action is the home screen's own rule. Where they stand is a
 * link, not a claim made here: a standing is asserted only on enough answers and says "too early to say" until then (D-002), and a run of ten says nothing about a topic that the map would not.
 */
const WORDS: Readonly<Record<string, string>> = {
  correct: 'right',
  incorrect: 'wrong',
  unattempted: 'not answered',
  indeterminate: 'marked by hand later',
};
const how = (correctness: string): string => WORDS[correctness] ?? 'not counted';

export function PracticeResult({ result, slots, practice }: { readonly result: ResultDto; readonly slots: readonly SittableSlot[]; readonly practice: PracticeLinks }): JSX.Element {
  const outcomes = new Map((result.score?.itemOutcomes ?? []).map((outcome) => [outcome.slotId, outcome.correctness]));
  const right = [...outcomes.values()].filter((correctness) => correctness === 'correct').length;
  const review = useRemote(() => practice.review());
  return (
    <section aria-label="Result" style={{ padding: TOKENS.spaceMedium }}>
      <h1>
        {right} of {slots.length} right
      </h1>
      <ol aria-label="How each question went">
        {slots.map((slot) => {
          const topic = review.status === 'loaded' ? review.value.topicOf.get(slot.slotId) : undefined;
          return (
            <li key={slot.slotId}>
              Question {slot.ordinal}
              {topic === undefined ? '' : ` · ${topic}`}: {how(outcomes.get(slot.slotId) ?? 'unattempted')}
            </li>
          );
        })}
      </ol>
      {review.status === 'loaded' ? <Next review={review.value} /> : null}
      <p>
        <a href={screenHref({ map: true })}>See where you stand</a>
      </p>
    </section>
  );
}

function Next({ review }: { readonly review: PracticeReview }): JSX.Element | null {
  const next = review.next;
  if (next === null || next.action.kind === 'nothing') return null;
  const action = next.action;
  return (
    <p aria-label="What to do next">
      {action.kind === 'practise' ? `Next: practise ${next.topic ?? 'a topic that needs it'}.` : action.kind === 'diagnostic' ? 'Next: see where you stand across the chapters you have studied.' : 'Next: read your report.'}{' '}
      <a href={screenHref({})}>What to do next</a>
    </p>
  );
}
