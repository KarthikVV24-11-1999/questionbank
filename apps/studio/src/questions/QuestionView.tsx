import { ContentRenderer, MINIMUM_DEVICE_PROFILE, type ContentBody } from '@questionbank/content-renderer';
import type { AuthoringItem, AuthoringSolutionForQuestion } from '@questionbank/contracts/content-schemas';
import type { JSX } from 'react';

/**
 * A question as the people who decide on it see it: the way a student sees it, then the answer, the solution, why each wrong option tempts, and where it came from. Reviewing and
 * publishing both read a question this way, so that what is approved and what is published are looked at in the same words.
 */
export type Version = AuthoringItem['versions'][number];

const body = (value: unknown): ContentBody => value as ContentBody;
const Words = ({ of }: { readonly of: unknown }): JSX.Element => <ContentRenderer body={body(of)} surface={MINIMUM_DEVICE_PROFILE} />;

const optionsOf = (version: Version): readonly { optionId: string; body: unknown }[] => (version.responseSpec.options ?? []).map((option) => ({ optionId: option.optionId, body: option.body }));

export function AsAStudentSees({ version, label }: { readonly version: Version; readonly label: string }): JSX.Element {
  const options = optionsOf(version);
  return (
    <div className="qb-phone" role="region" aria-label={label}>
      <Words of={version.stem} />
      {options.length === 0 ? null : (
        <ol>
          {options.map((option) => (
            <li key={option.optionId}>
              <Words of={option.body} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** The right answer, in words: which option, or the number with what it may differ by and its unit. */
export function answerWords(version: Version): string {
  if (version.itemType === 'SINGLE_CORRECT_MCQ') {
    const at = optionsOf(version).findIndex((option) => option.optionId === version.responseSpec.correctOptionId);
    return at < 0 ? 'No option is marked right.' : `Option ${at + 1}`;
  }
  const spec = version.responseSpec.spec;
  if (spec === undefined) return 'No answer is given.';
  const tolerance = spec.toleranceValue === undefined || Number(spec.toleranceValue) === 0 ? '' : `, give or take ${spec.toleranceValue}`;
  const unit = spec.unit?.canonical === undefined ? '' : ` ${spec.unit.canonical}`;
  return `${spec.expectedValue}${unit}${tolerance}`;
}

export function whereFrom(version: Version): string {
  if (version.provenance.sourceType === 'original') return 'The author’s own work.';
  const reference = version.licensing.licenseRef === undefined ? '' : ` Licence or permission: ${version.licensing.licenseRef}.`;
  const credit = version.licensing.attribution === undefined ? '' : ` Credit: ${version.licensing.attribution}.`;
  return `Licensed from someone else.${reference}${credit}`;
}

export function Answer({ version, solution }: { readonly version: Version; readonly solution: AuthoringSolutionForQuestion | null }): JSX.Element {
  const options = optionsOf(version);
  const analyses = solution?.content.distractorAnalyses ?? [];
  return (
    <>
      <section aria-labelledby="qb-answer">
        <h3 id="qb-answer">The right answer</h3>
        <p>{answerWords(version)}</p>
      </section>
      <section aria-labelledby="qb-solution">
        <h3 id="qb-solution">The solution</h3>
        {solution === null ? (
          <p>There is no solution written for this question.</p>
        ) : (
          <ol>
            {solution.content.steps.map((step) => (
              <li key={step.ordinal}>
                <Words of={step.body} />
              </li>
            ))}
          </ol>
        )}
      </section>
      {analyses.length === 0 ? null : (
        <section aria-labelledby="qb-tempts">
          <h3 id="qb-tempts">Why each wrong option tempts</h3>
          <ul>
            {analyses.map((analysis) => {
              const at = options.findIndex((option) => option.optionId === analysis.optionId);
              return (
                <li key={analysis.optionId}>
                  <strong>{`Option ${at + 1}: `}</strong>
                  <Words of={analysis.misconception} />
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <section aria-labelledby="qb-from">
        <h3 id="qb-from">Where it came from</h3>
        <p>{whereFrom(version)}</p>
      </section>
    </>
  );
}
