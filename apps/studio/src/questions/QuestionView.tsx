import { ContentRenderer, MINIMUM_DEVICE_PROFILE, type ContentBody } from '@questionbank/content-renderer';
import type { AuthoringItem, AuthoringSolutionForQuestion } from '@questionbank/contracts/content-schemas';
import { useEffect, useId, useState, type JSX } from 'react';
import type { Topic } from '../write/write-api.js';
import { DIFFICULTY_WORDS } from './difficulty.js';

/**
 * A question as the people who decide on it see it: the way a student sees it, then the answer, the solution, why each wrong option tempts, and where it came from. Reviewing and
 * publishing both read a question this way, so that what is approved and what is published are looked at in the same words.
 */
export type Version = AuthoringItem['versions'][number];

const body = (value: unknown): ContentBody => value as ContentBody;
const Words = ({ of }: { readonly of: unknown }): JSX.Element => <ContentRenderer body={body(of)} surface={MINIMUM_DEVICE_PROFILE} />;

const optionsOf = (version: Version): readonly { optionId: string; body: unknown }[] => (version.responseSpec.options ?? []).map((option) => ({ optionId: option.optionId, body: option.body }));

export function AsAStudentSees({ version, label, marked }: { readonly version: Version; readonly label: string; /** For the person deciding: the right option is marked, and why each wrong one tempts is said under it. */ readonly marked?: { readonly solution: AuthoringSolutionForQuestion | null } }): JSX.Element {
  const options = optionsOf(version);
  const tempts = new Map((marked?.solution?.content.distractorAnalyses ?? []).map((analysis) => [analysis.optionId, analysis.misconception]));
  return (
    <div className="qb-phone" role="region" aria-label={label}>
      <Words of={version.stem} />
      {options.length === 0 ? null : (
        <ol>
          {options.map((option) => (
            <li key={option.optionId}>
              <Words of={option.body} />
              {marked !== undefined && option.optionId === version.responseSpec.correctOptionId ? (
                <p>
                  <strong>✓ The right answer</strong>
                </p>
              ) : null}
              {tempts.has(option.optionId) ? (
                <div className="qb-muted">
                  <span>Why it tempts: </span>
                  <Words of={tempts.get(option.optionId)} />
                </div>
              ) : null}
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
  if (version.provenance.sourceType === 'ai_generated') return 'Written with AI, and chosen by a Publisher to be sent for review.';
  const reference = version.licensing.licenseRef === undefined ? '' : ` Licence or permission: ${version.licensing.licenseRef}.`;
  const credit = version.licensing.attribution === undefined ? '' : ` Credit: ${version.licensing.attribution}.`;
  return `Licensed from someone else.${reference}${credit}`;
}

export function Answer({ version, solution, marked = false, solutionOnly = false }: { /** Only the worked solution, for a row of an upload. */ readonly solutionOnly?: boolean; readonly version: Version; /** `undefined` while it is being read, `null` when there is none. */ readonly solution: AuthoringSolutionForQuestion | null | undefined; /** The options above already carry the mark and the reasons, so they are not said again. */ readonly marked?: boolean }): JSX.Element {
  // a number has no option to carry its mark, so it is always said
  const saidAbove = marked && version.itemType === 'SINGLE_CORRECT_MCQ';
  const own = useId();
  const options = optionsOf(version);
  const analyses = solution?.content.distractorAnalyses ?? [];
  return (
    <>
      {saidAbove ? null : (
        <section aria-labelledby={`qb-answer-${own}`}>
          <h3 id={`qb-answer-${own}`}>The right answer</h3>
          <p>{answerWords(version)}</p>
        </section>
      )}
      <section aria-labelledby={`qb-solution-${own}`}>
        <h3 id={`qb-solution-${own}`}>The solution</h3>
        {solution === undefined ? (
          <p>Loading the solution…</p>
        ) : solution === null ? (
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
      {solutionOnly || saidAbove || analyses.length === 0 ? null : (
        <section aria-labelledby={`qb-tempts-${own}`}>
          <h3 id={`qb-tempts-${own}`}>Why each wrong option tempts</h3>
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
      {solutionOnly ? null : (
        <section aria-labelledby={`qb-from-${own}`}>
          <h3 id={`qb-from-${own}`}>Where it came from</h3>
          <p>{whereFrom(version)}</p>
        </section>
      )}
    </>
  );
}

/** The topics by name, read once, for a screen that shows where a question sits. Until they arrive, or if they cannot be read, the topic is said to be unnamed. */
export function useTopics(load: (() => Promise<readonly Topic[]>) | undefined): readonly Topic[] {
  const [topics, setTopics] = useState<readonly Topic[]>([]);
  useEffect(() => {
    let current = true;
    if (load !== undefined) load().then((found) => current && setTopics(found), () => undefined);
    return () => {
      current = false;
    };
  }, [load]);
  return topics;
}

/** What a reviewer is asked to judge a question on and cannot see in the question itself: how hard the author says it is, and the topic it was written under. */
export function About({ version, topics }: { readonly version: Version; readonly topics: readonly Topic[] }): JSX.Element {
  const tag = version.taxonomyTags.find((one) => one.isPrimary) ?? version.taxonomyTags[0];
  const topic = tag === undefined ? undefined : topics.find((one) => one.conceptIdentityId === tag.conceptIdentityId);
  return (
    <dl className="qb-about" aria-label="About this question">
      <div>
        <dt>Topic</dt>
        <dd>{tag === undefined ? 'None chosen' : (topic?.path ?? 'Not named here')}</dd>
      </div>
      <div>
        <dt>How hard the author says it is</dt>
        <dd>{DIFFICULTY_WORDS[version.difficultyEstimate] ?? version.difficultyEstimate}</dd>
      </div>
    </dl>
  );
}
