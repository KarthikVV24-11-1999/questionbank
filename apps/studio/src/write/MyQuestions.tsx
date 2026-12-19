import { useCallback, useEffect, useState, type JSX } from 'react';
import type { AuthoringMyQuestion } from '@questionbank/contracts/content-schemas';
import { reasonWords, stateWords } from './review-words.js';
import type { WriteApi } from './write-api.js';

/**
 * Everything a teacher has written, with where each question stands: draft, waiting for review, changes asked for, approved, published. A reviewer's comment is shown on its question, and
 * "Fix it" opens the same question to mend in place. A question nobody has started reviewing can be taken back; the server says whether anyone has.
 */
export interface MyQuestionsProps {
  readonly api: WriteApi;
  readonly userId: string;
  readonly onOpen: (itemId: string) => void;
  readonly onWrite: () => void;
}

const LABEL_LENGTH = 90;

/** The first words of the question, which is all a teacher needs to know which it is. */
export function labelOf(entry: AuthoringMyQuestion): string {
  const stem = entry.question.versions.at(-1)?.stem;
  const blocks = (stem?.blocks ?? []) as readonly { kind?: string; inlines?: readonly { value?: string }[]; textAlternative?: string }[];
  const text = blocks
    .map((block) => (block.kind === 'PARAGRAPH' ? (block.inlines ?? []).map((inline) => inline.value ?? '').join('') : (block.textAlternative ?? '')))
    .join(' ')
    .trim();
  if (text.length === 0) return 'A question with no words yet';
  return text.length > LABEL_LENGTH ? `${text.slice(0, LABEL_LENGTH)}…` : text;
}

export function MyQuestions({ api, userId, onOpen, onWrite }: MyQuestionsProps): JSX.Element {
  const [questions, setQuestions] = useState<readonly AuthoringMyQuestion[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);

  const load = useCallback((): void => {
    api.mine(userId).then(setQuestions, (error: unknown) => setProblem(error instanceof Error ? error.message : 'Your questions could not be listed.'));
  }, [api, userId]);
  useEffect(load, [load]);

  const takeBack = (itemId: string): void => {
    setProblem(null);
    setSaid(null);
    api.withdraw(itemId).then(
      () => {
        setSaid('Taken back. It is a draft again, and you can change it.');
        load();
      },
      (error: unknown) => setProblem(error instanceof Error ? error.message : 'It could not be taken back.'),
    );
  };

  return (
    <section aria-label="My questions" className="qb-studio-stack">
      {problem === null ? null : <p role="alert">{problem}</p>}
      {said === null ? null : <p role="status">{said}</p>}
      {questions === null ? (
        problem === null ? <p role="status">Opening your questions…</p> : null
      ) : questions.length === 0 ? (
        <div className="qb-card">
          <p>You have not written a question yet.</p>
          <button type="button" className="qb-button--main" onClick={onWrite}>
            Write a question
          </button>
        </div>
      ) : (
        <ul className="qb-questions">
          {questions.map((entry) => {
            const state = entry.question.lifecycleState;
            const comment = entry.latestComment;
            const label = labelOf(entry);
            return (
              <li key={entry.question.itemId} className="qb-card">
                <h2>{label}</h2>
                <p>
                  <strong>{stateWords(state)}</strong>
                </p>
                {(state === 'changes_requested' || state === 'rejected') && comment !== undefined ? (
                  <div role="note" aria-label="What the reviewer said">
                    {reasonWords(comment.reasonCode) === null ? null : <p>{reasonWords(comment.reasonCode)}</p>}
                    {comment.justification === undefined ? null : <p>{comment.justification}</p>}
                  </div>
                ) : null}
                <div className="qb-inline">
                  {state === 'changes_requested' ? (
                    <button type="button" className="qb-button--main" aria-label={`Fix it: ${label}`} onClick={() => onOpen(entry.question.itemId)}>
                      Fix it
                    </button>
                  ) : null}
                  {state === 'draft' || state === 'rejected' ? (
                    <button type="button" aria-label={`Keep writing: ${label}`} onClick={() => onOpen(entry.question.itemId)}>
                      Keep writing
                    </button>
                  ) : null}
                  {state === 'in_review' ? (
                    <button type="button" aria-label={`Take it back: ${label}`} onClick={() => takeBack(entry.question.itemId)}>
                      Take it back
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
