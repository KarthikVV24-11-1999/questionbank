import type { JSX } from 'react';
import type { CheckResult } from './generate-api.js';

/** What each check asks, as a person would put it. The stored names never reach a screen. */
const ASKS: Readonly<Record<string, string>> = Object.freeze({
  schema_validity: 'Every part of the question is there',
  renderability: 'The words and equations can be shown',
  answer_verification: 'Solved again without the answer, it comes out the same',
  numeric_spec_completeness: 'A number answer says how close is close enough',
  syllabus_scope: 'It is inside the syllabus',
  item_solution_key_consistency: 'The question, the answer and the solution agree',
  distractor_validity: 'Only one option is right, and the others are fair mistakes',
  duplicate_detection: 'It is not a copy of a question already here',
  difficulty_plausibility: 'It is about as hard as asked',
  ambiguity_clarity: 'It can be read only one way',
  safety_appropriateness: 'It is fit to show a student',
  provenance_licensing_completeness: 'Where it came from is recorded',
});

export const checkWords = (check: string): string => ASKS[check] ?? 'Another check';

export function Checks({ checks, label }: { readonly checks: readonly CheckResult[]; readonly label: string }): JSX.Element {
  return (
    <ul className="qb-list" aria-label={label}>
      {checks.map((one) => (
        <li key={one.check}>
          <strong>{one.outcome === 'pass' ? '✓ Passed' : one.blocking ? '✗ Failed' : '! Look at this'}</strong>
          {`: ${checkWords(one.check)}`}
          {one.outcome === 'fail' && one.detail !== undefined ? <span className="qb-muted">{` (${one.detail})`}</span> : null}
        </li>
      ))}
    </ul>
  );
}
