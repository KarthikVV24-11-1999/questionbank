import type { JSX } from 'react';
import type { ResultDto } from '../api/schemas.js';

/** The result as the server gave it: a number, and the rule behind each mark. It names no answer, because it was never given one. */
/**
 * The result appears by itself: the session asks for it with a growing gap until it is scored (Track P, P-3). Only when it has stopped asking, after about a minute, does this say so and offer the button.
 */
export function ResultPane({ result, stopped, onRefresh }: { readonly result: ResultDto | null; readonly stopped: boolean; readonly onRefresh: () => void }): JSX.Element {
  if (result === null || result.status === 'pending' || result.score === undefined) {
    return (
      <section aria-label="Result">
        <h1>Submitted</h1>
        {stopped ? (
          <>
            <p role="status">Marking is taking longer than it should. Your answers are safe and the paper is handed in. We stopped asking; ask again when you like.</p>
            <button type="button" className="qb-button--main" onClick={onRefresh}>
              Check again
            </button>
          </>
        ) : (
          <p role="status">Your paper is being marked. This can take a moment.</p>
        )}
      </section>
    );
  }
  return (
    <section aria-label="Result">
      <h1 className="qb-count">
        {result.score.totalRaw} out of {result.score.totalMaxAvailable}
      </h1>
      <ol aria-label="Marks by question" className="qb-rows">
        {result.score.itemOutcomes.map((outcome) => (
          <li key={outcome.slotId}>
            {outcome.correctness}: {outcome.marksAwarded} of {outcome.marksAvailable}
          </li>
        ))}
      </ol>
    </section>
  );
}
