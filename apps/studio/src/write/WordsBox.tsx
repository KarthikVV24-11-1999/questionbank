import { createContext, useContext, useLayoutEffect, useRef, useState, type JSX, type KeyboardEvent } from 'react';
import { ContentRenderer, MINIMUM_DEVICE_PROFILE } from '@questionbank/content-renderer';
import { checkEquation, describeEquation, findEquations, parseQuestionText } from '@questionbank/question-text';
import { dollarProblem, equationProblems } from './write-model.js';

/**
 * One box of words for a question, an option or a step of a solution. An equation is typed between dollar signs, so the whole thing is one run of text a teacher can read, move
 * about in and mend with the keyboard. Under it each equation is shown as a student will see it, with the words a screen reader will say in its place, started from the
 * equation for the teacher to correct. What cannot be drawn is named as it is typed, not when the question is sent.
 *
 * One small toolbar puts equations in, under whichever box last had the cursor; the others keep its room, so that nothing moves under the pointer as the cursor goes from box to box.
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
  /** What stands on the label's line, at its far end. */
  readonly beside?: JSX.Element;
}

interface Insertion {
  readonly label: string;
  readonly before: string;
  readonly after: string;
  /** What stands between them until the teacher types over it. */
  readonly placeholder: string;
}

const INSERTIONS: readonly Insertion[] = [
  { label: 'Equation', before: '$', after: '$', placeholder: 'x' },
  { label: 'On its own line', before: '\n\n$$', after: '$$\n\n', placeholder: 'x' },
  { label: 'Chemistry', before: '$\\ce{', after: '}$', placeholder: 'H2O' },
  { label: 'Fraction', before: '\\frac{', after: '}{}', placeholder: '1' },
  { label: 'Square root', before: '\\sqrt{', after: '}', placeholder: 'x' },
  { label: 'Power', before: '^{', after: '}', placeholder: '2' },
  { label: 'Subscript', before: '_{', after: '}', placeholder: '0' },
];

/** Which box the toolbar is under, shared by the boxes of one page. */
export const ActiveBox = createContext<{ readonly active: string | null; readonly setActive: (id: string) => void } | null>(null);

/** One stop for the Tab key; the arrows move along it. */
function Toolbar({ label, onPick }: { readonly label: string; readonly onPick: (piece: Insertion) => void }): JSX.Element {
  const [at, setAt] = useState(0);
  const key = (event: KeyboardEvent<HTMLDivElement>): void => {
    const by = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (by === 0) return;
    event.preventDefault();
    const next = (at + by + INSERTIONS.length) % INSERTIONS.length;
    setAt(next);
    event.currentTarget.querySelectorAll('button')[next]?.focus();
  };
  return (
    <div role="toolbar" aria-label={`Put into ${label.toLowerCase()}`} className="qb-toolbar" onKeyDown={key}>
      {INSERTIONS.map((piece, index) => (
        <button key={piece.label} type="button" tabIndex={index === at ? 0 : -1} onMouseDown={(event) => event.preventDefault()} onClick={() => onPick(piece)}>
          {piece.label}
        </button>
      ))}
    </div>
  );
}

export function WordsBox(props: WordsBoxProps): JSX.Element {
  const { id, label, value, onChange, descriptions, onDescribe, note, rows = 4 } = props;
  const area = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<{ start: number; end: number } | null>(null);
  const equations = findEquations(value);
  const shared = useContext(ActiveBox);
  const [own, setOwn] = useState(false);
  const toolbar = shared === null ? own : shared.active === id;
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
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
    <div className="qb-words">
      {props.beside === undefined ? (
        <label htmlFor={id}>{label}</label>
      ) : (
        <div className="qb-option-head">
          <label htmlFor={id}>{label}</label>
          {props.beside}
        </div>
      )}
      <textarea id={id} ref={area} rows={rows} value={value} aria-describedby={noteId} onFocus={() => (shared === null ? setOwn(true) : shared.setActive(id))} onChange={(event) => onChange(event.target.value)} />
      <div className="qb-toolbar-room">{toolbar ? <Toolbar label={label} onPick={insert} /> : null}</div>
      <div id={noteId}>
        {note === undefined || problems.includes(note) ? null : (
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
          {equations.map((equation, index) => {
            const drawable = checkEquation(equation) === null;
            const shown = equation.kind === 'chem' ? `$\\ce{${equation.source}}$` : `$${equation.source}$`;
            const key = `${equation.display}|${equation.id}`;
            const inputId = `${id}-says-${equation.id.replace(/[^A-Za-z0-9]/gu, '_')}`;
            const words = descriptions[equation.id] ?? describeEquation(equation);
            const open = editing.has(key);
            const which = `equation ${index + 1} in ${label.toLowerCase()}`;
            return (
              <li key={key}>
                {drawable ? (
                  <span className="qb-equation-shown" aria-hidden="true">
                    <ContentRenderer body={parseQuestionText(shown)} surface={MINIMUM_DEVICE_PROFILE} />
                  </span>
                ) : null}
                <p className="qb-said">
                  <span className="qb-muted">{`Read aloud as: ${words}`}</span>{' '}
                  <button
                    type="button"
                    className="qb-link"
                    aria-expanded={open}
                    aria-label={`${open ? 'Done editing' : 'Edit'} the words for ${which}`}
                    onClick={() => setEditing((was) => new Set(open ? [...was].filter((one) => one !== key) : [...was, key]))}
                  >
                    {open ? 'Done' : 'Edit'}
                  </button>
                </p>
                {open ? <input id={inputId} autoFocus aria-label={`Read aloud words for ${which}`} value={words} onChange={(event) => onDescribe(equation.id, event.target.value)} /> : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
