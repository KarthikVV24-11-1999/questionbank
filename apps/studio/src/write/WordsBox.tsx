import { useId, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { ContentRenderer, MINIMUM_DEVICE_PROFILE } from '@questionbank/content-renderer';
import { describeEquation, findEquations, parseQuestionText } from '@questionbank/question-text';
import { dollarProblem, equationProblems } from './write-model.js';

/**
 * One box of words for a question, an option or a step of a solution. An equation is typed between dollar signs, so the whole thing is one run of text a teacher can read, move
 * about in and mend with the keyboard. Under it each equation is shown as a student will see it, with the words a screen reader will say in its place, started from the
 * equation for the teacher to correct. What cannot be drawn is named as it is typed, not when the question is sent.
 */
export interface WordsBoxProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly descriptions: Readonly<Record<string, string>>;
  readonly onDescribe: (equationId: string, words: string) => void;
  /** Said beside the box, when the page has something to say about it (a thing still missing). */
  readonly note?: string | undefined;
  readonly rows?: number;
}

interface Insertion {
  readonly label: string;
  readonly before: string;
  readonly after: string;
  /** What stands between them until the teacher types over it. */
  readonly placeholder: string;
}

const INSERTIONS: readonly Insertion[] = [
  { label: 'Equation in the sentence', before: '$', after: '$', placeholder: 'x' },
  { label: 'Equation on its own line', before: '\n\n$$', after: '$$\n\n', placeholder: 'x' },
  { label: 'Chemistry', before: '$\\ce{', after: '}$', placeholder: 'H2O' },
  { label: 'Fraction', before: '\\frac{', after: '}{}', placeholder: '1' },
  { label: 'Square root', before: '\\sqrt{', after: '}', placeholder: 'x' },
  { label: 'Power', before: '^{', after: '}', placeholder: '2' },
  { label: 'Subscript', before: '_{', after: '}', placeholder: '0' },
];

export function WordsBox(props: WordsBoxProps): JSX.Element {
  const { id, label, value, onChange, descriptions, onDescribe, note, rows = 4 } = props;
  const area = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<{ start: number; end: number } | null>(null);
  const [inside, setInside] = useState(false);
  const toolbarName = useId();
  const equations = findEquations(value);
  const problems = [...equationProblems(value), ...(dollarProblem(value) === null ? [] : [dollarProblem(value) as string])];

  useLayoutEffect(() => {
    if (caret.current === null || area.current === null) return;
    area.current.focus();
    area.current.setSelectionRange(caret.current.start, caret.current.end);
    caret.current = null;
  });

  const insert = (piece: Insertion): void => {
    const element = area.current;
    const start = element?.selectionStart ?? value.length;
    const end = element?.selectionEnd ?? value.length;
    const chosen = value.slice(start, end);
    const middle = chosen.length > 0 ? chosen : piece.placeholder;
    onChange(`${value.slice(0, start)}${piece.before}${middle}${piece.after}${value.slice(end)}`);
    const from = start + piece.before.length;
    caret.current = { start: from, end: from + middle.length };
  };

  const noteId = `${id}-note`;
  return (
    <div
      className="qb-words"
      onFocus={() => setInside(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setInside(false);
      }}
    >
      <label htmlFor={id}>{label}</label>
      <textarea id={id} ref={area} rows={rows} value={value} aria-describedby={noteId} onChange={(event) => onChange(event.target.value)} />
      {/* Kept in the layout when the box is not being used, only hidden: if it were taken away on blur, everything below would move up between the press and the release of a click on a button below, and the click would be lost. */}
      {
        <div role="group" aria-labelledby={toolbarName} className="qb-inline" style={inside ? undefined : { visibility: 'hidden' }}>
          <span id={toolbarName} className="qb-visually-hidden">{`Put into ${label.toLowerCase()}`}</span>
          {INSERTIONS.map((piece) => (
            <button key={piece.label} type="button" onClick={() => insert(piece)} aria-label={`${piece.label}, into ${label.toLowerCase()}`}>
              {piece.label}
            </button>
          ))}
        </div>
      }
      <div id={noteId}>
        {note === undefined ? null : (
          <p className="qb-note" role="note">
            {note}
          </p>
        )}
        {problems.map((problem) => (
          <p key={problem} className="qb-note" role="note">
            {problem}
          </p>
        ))}
      </div>
      {equations.length === 0 ? null : (
        <ul aria-label={`Equations in ${label.toLowerCase()}`} className="qb-plain qb-equations">
          {equations.map((equation) => {
            const shown = equation.kind === 'chem' ? `$\\ce{${equation.source}}$` : `$${equation.source}$`;
            const inputId = `${id}-says-${equation.id.replace(/[^A-Za-z0-9]/gu, '_')}`;
            return (
              <li key={`${equation.display}|${equation.id}`}>
                <span className="qb-equation-shown" aria-hidden="true">
                  <ContentRenderer body={parseQuestionText(shown)} surface={MINIMUM_DEVICE_PROFILE} />
                </span>
                <label htmlFor={inputId}>{`In words, for someone who cannot see ${equation.source}`}</label>
                <input id={inputId} value={descriptions[equation.id] ?? describeEquation(equation)} onChange={(event) => onDescribe(equation.id, event.target.value)} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
