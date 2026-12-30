import type { JSX } from 'react';
import { ContentRenderer } from '@questionbank/content-renderer';
import type { SlotCheckDto, SlotSolutionDto } from '../api/schemas.js';
import type { SittableSlot } from '../package/types.js';
import type { PracticeLinks } from './practice-links.js';
import { useRemote } from './use-remote.js';

/**
 * What a learner is shown once a question is checked (UX-ARCHITECTURE §4 moment 2 and §7): how it came out, in words that name the thing and do not judge the person (§15), then the
 * solution in the order that moment needs — why the option *they* chose is tempting, the method, and the rest folded away.
 *
 * **What is not there is said, not hidden.** A question with no solution says so plainly; one whose solution cannot be fetched says that, and that opening the question again asks again. A solution
 * with nothing on the learner's own option starts at the method, and says so in its first line: "That's a common trap" is only said where something is written about why *their* option tempts.
 */
const body = (value: unknown) => value as Parameters<typeof ContentRenderer>[0]['body'];

export const HEADLINES: Readonly<Record<SlotCheckDto['outcome'], string>> = {
  correct: 'That is right.',
  incorrect: "That's a common trap.",
  unattempted: 'You asked to see the answer without giving one.',
  indeterminate: 'This one is marked when the run is scored.',
};

/** Said for a wrong answer until the solution is in, and after it where nothing is written about the learner's own option. */
export const NOT_QUITE = 'Not quite. Here is how it works.';

const chosenOptions = (answer: SlotCheckDto['answer']): Set<string> => new Set(Array.isArray(answer) ? answer.map(String) : answer === null ? [] : [String(answer)]);

/** The analyses of the options the learner chose, which is what makes a wrong answer "a common trap". */
const analysesOnMine = (solution: SlotSolutionDto, check: SlotCheckDto) => {
  const mine = chosenOptions(check.answer);
  return solution.sections.filter((section) => section.kind === 'why_wrong').flatMap((section) => (section.analyses ?? []).filter((analysis) => mine.has(analysis.optionId)));
};

/** What is said first. A wrong answer is "a common trap" only when the solution holds an explanation for the option the learner chose; otherwise, and until it is known, it is said without that claim. */
export function headlineOf(check: SlotCheckDto, solution: SlotSolutionDto | null): string {
  if (check.outcome !== 'incorrect') return HEADLINES[check.outcome];
  return solution !== null && analysesOnMine(solution, check).length > 0 ? HEADLINES.incorrect : NOT_QUITE;
}

/** `later` is the reading of a run after it has ended, where nobody is told as they go: the words say what happened and nothing about having asked. */
export function AfterCheck({ slot, check, practice, later = false }: { readonly slot: SittableSlot; readonly check: SlotCheckDto; readonly practice: PracticeLinks; readonly later?: boolean }): JSX.Element {
  const remote = useRemote(() => practice.solution(slot.slotId));
  const solution = remote.status === 'loaded' ? remote.value : null;
  return (
    <section aria-label="After checking" className="qb-after">
      <p role="status" className="qb-verdict" data-outcome={check.outcome}>
        {later && check.outcome === 'unattempted' ? 'You did not answer this one.' : headlineOf(check, solution)}
      </p>
      {remote.status === 'loading' ? <p role="status">Loading the explanation…</p> : null}
      {remote.status === 'failed' ? <p role="note">{later && check.outcome === 'unattempted' ? 'There is no worked solution to show for a question you did not try.' : 'We could not load the explanation just now. Open this question again to ask again.'}</p> : null}
      {remote.status === 'loaded' && remote.value === null ? <p>There is no worked solution for this question yet.</p> : null}
      {remote.status === 'loaded' && remote.value !== null ? <Solution solution={remote.value} slot={slot} check={check} /> : null}
    </section>
  );
}

function Solution({ solution, slot, check }: { readonly solution: SlotSolutionDto; readonly slot: SittableSlot; readonly check: SlotCheckDto }): JSX.Element {
  const mine = chosenOptions(check.answer);
  const analyses = solution.sections.filter((section) => section.kind === 'why_wrong').flatMap((section) => section.analyses ?? []);
  const onMyOptions = analyses.filter((analysis) => mine.has(analysis.optionId));
  const onOthers = analyses.filter((analysis) => !mine.has(analysis.optionId));
  const methods = solution.sections.filter((section) => section.kind === 'method');
  const alternates = solution.sections.filter((section) => section.kind === 'alternate');
  const optionBody = (optionId: string): unknown => slot.item.options?.find((option) => option.optionId === optionId)?.body;
  const folded = onOthers.length > 0 || alternates.length > 0;

  return (
    <div className="qb-solution">
      {onMyOptions.length === 0 ? null : (
        <section aria-label="Why the option you chose is tempting">
          <h2>Why the option you chose is tempting</h2>
          {onMyOptions.map((analysis) => (
            <div key={analysis.optionId}>
              <ContentRenderer body={body(analysis.explanation)} surface="offline" />
            </div>
          ))}
        </section>
      )}
      {methods.map((section, index) => (
        <section key={`method-${index}`} aria-label="The method">
          <h2>{section.label ?? 'The method'}</h2>
          <Steps steps={section.steps ?? []} />
        </section>
      ))}
      {!folded ? null : (
        <details>
          <summary>Other options and other approaches</summary>
          {onOthers.map((analysis) => (
            <div key={analysis.optionId}>
              <p>
                <strong>Another option:</strong>
              </p>
              {optionBody(analysis.optionId) === undefined ? null : <ContentRenderer body={body(optionBody(analysis.optionId))} surface="offline" />}
              <ContentRenderer body={body(analysis.explanation)} surface="offline" />
            </div>
          ))}
          {alternates.map((section, index) => (
            <section key={`alternate-${index}`}>
              <h2>{section.label ?? 'Another approach'}</h2>
              {section.applicabilityNote === undefined ? null : <p>{section.applicabilityNote}</p>}
              <Steps steps={section.steps ?? []} />
            </section>
          ))}
        </details>
      )}
    </div>
  );
}

function Steps({ steps }: { readonly steps: NonNullable<SlotSolutionDto['sections'][number]['steps']> }): JSX.Element {
  return (
    <ol>
      {[...steps]
        .sort((a, b) => a.ordinal - b.ordinal)
        .map((step) => (
          <li key={step.ordinal}>
            <ContentRenderer body={body(step.body)} surface="offline" />
          </li>
        ))}
    </ol>
  );
}
