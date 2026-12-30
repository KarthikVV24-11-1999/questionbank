import { useCallback, useEffect, useState, type JSX } from 'react';
import type { AuthoringMyQuestion } from '@questionbank/contracts/content-schemas';
import { wordsOf } from '../questions/words-of.js';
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
  /** An upload to show on its own when the page opens, as the page that kept it asks. */
  readonly upload?: string | null;
}

const LABEL_LENGTH = 90;
export const PAGE_SIZE = 20;

const uploadOf = (entry: AuthoringMyQuestion): string | null => entry.question.versions.at(-1)?.provenance.importBatchId ?? null;

/** The first words of the question, which is all a teacher needs to know which it is. */
export function labelOf(entry: AuthoringMyQuestion): string {
  const text = wordsOf(entry.question.versions.at(-1)?.stem);
  if (text.length === 0) return 'A question with no words yet';
  return text.length > LABEL_LENGTH ? `${text.slice(0, LABEL_LENGTH)}…` : text;
}

/** A second press before anything goes for good. The safe answer has the focus, so that a key pressed twice keeps the question. */
function Sure({ question, yes, no, onYes, onNo }: { readonly question: string; readonly yes: string; readonly no: string; readonly onYes: () => void; readonly onNo: () => void }): JSX.Element {
  return (
    <div role="alertdialog" aria-label={question} className="qb-card">
      <p>{question}</p>
      <div className="qb-inline">
        <button type="button" autoFocus onClick={onNo}>
          {no}
        </button>
        <button type="button" onClick={onYes}>
          {yes}
        </button>
      </div>
    </div>
  );
}

export function MyQuestions({ api, userId, onOpen, onWrite, upload = null }: MyQuestionsProps): JSX.Element {
  const [which, setWhich] = useState<string>(upload ?? 'all');
  const [inState, setInState] = useState<string>('all');
  const [page, setPage] = useState(0);
  const [sending, setSending] = useState(false);
  /** What is being asked about before it is done: one question's id, or all the drafts of the chosen upload. */
  const [asking, setAsking] = useState<string | 'upload' | null>(null);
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
        setSaid('Taken back. It is a draft again, and you can change it or delete it.');
        load();
      },
      (error: unknown) => setProblem(error instanceof Error ? error.message : 'It could not be taken back.'),
    );
  };

  const getRidOf = (itemId: string, how: 'delete' | 'remove'): void => {
    setAsking(null);
    setProblem(null);
    setSaid(null);
    (how === 'delete' ? api.remove(itemId) : api.removeFromList(itemId)).then(
      () => {
        setSaid(how === 'delete' ? 'Deleted.' : 'Removed from your list.');
        load();
      },
      (error: unknown) => setProblem(error instanceof Error ? error.message : 'That could not be done.'),
    );
  };

  const all = questions ?? [];
  const uploads = [...new Set(all.map(uploadOf).filter((id): id is string => id !== null))].map((id) => {
    const made = all.filter((entry) => uploadOf(entry) === id);
    const day = made.map((entry) => entry.question.versions.at(-1)?.createdAt ?? '').sort()[0] ?? '';
    return { id, label: `Upload of ${day.slice(0, 10)} (${made.length} ${made.length === 1 ? 'question' : 'questions'})` };
  });
  const inUpload = all.filter((entry) => (which === 'all' ? true : which === 'none' ? uploadOf(entry) === null : uploadOf(entry) === which));
  const states = [...new Set(inUpload.map((entry) => entry.question.lifecycleState))];
  const shown = inUpload.filter((entry) => inState === 'all' || entry.question.lifecycleState === inState);
  const first = Math.min(page, Math.max(0, Math.ceil(shown.length / PAGE_SIZE) - 1)) * PAGE_SIZE;
  const onPage = shown.slice(first, first + PAGE_SIZE);
  const drafts = inUpload.filter((entry) => entry.question.lifecycleState === 'draft');

  /** Sends every draft of the chosen upload for review, one at a time, and names those that were not ready, with why: the server says what is ready. */
  const sendAll = (): void => {
    setSending(true);
    setProblem(null);
    setSaid(null);
    void (async () => {
      const notReady: string[] = [];
      let sent = 0;
      for (const entry of drafts) {
        try {
          await api.send(entry.question.itemId);
          sent += 1;
        } catch (error) {
          notReady.push(`${labelOf(entry)} — ${error instanceof Error ? error.message : 'it could not be sent'}`);
        }
      }
      setSaid(`${sent} sent for review.${notReady.length > 0 ? ` ${notReady.length} not ready: ${notReady.join('; ')}` : ''}`);
      setSending(false);
      load();
    })();
  };

  /** Deletes every draft of the chosen upload, one at a time; what has been sent for review is not a draft and stays. */
  const deleteAll = (): void => {
    setAsking(null);
    setSending(true);
    setProblem(null);
    setSaid(null);
    void (async () => {
      let deleted = 0;
      let failed = 0;
      for (const entry of drafts) {
        try {
          await api.remove(entry.question.itemId);
          deleted += 1;
        } catch {
          failed += 1;
        }
      }
      setSaid(`${deleted} deleted.${failed > 0 ? ` ${failed} could not be deleted.` : ''}`);
      setSending(false);
      setWhich('all');
      load();
    })();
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
        <>
          {uploads.length === 0 ? null : (
            <div className="qb-inline">
              <div className="qb-field">
                <label htmlFor="qb-which-upload">Which questions</label>
                <select id="qb-which-upload" value={which} onChange={(event) => (setWhich(event.target.value), setPage(0))}>
                  <option value="all">All of them</option>
                  <option value="none">The ones I wrote here</option>
                  {uploads.map((one) => (
                    <option key={one.id} value={one.id}>
                      {one.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="qb-field">
                <label htmlFor="qb-which-state">Where they stand</label>
                <select id="qb-which-state" value={inState} onChange={(event) => (setInState(event.target.value), setPage(0))}>
                  <option value="all">Any</option>
                  {states.map((one) => (
                    <option key={one} value={one}>
                      {stateWords(one)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
          {drafts.length > 0 && which !== 'all' && which !== 'none' ? (
            <div className="qb-inline">
              <button type="button" disabled={sending} onClick={sendAll}>
                {`Send all for review (${drafts.length})`}
              </button>
              <button type="button" disabled={sending} onClick={() => setAsking('upload')}>
                {`Delete all from this upload (${drafts.length})`}
              </button>
            </div>
          ) : null}
          {asking === 'upload' && drafts.length > 0 ? (
            <Sure question={`Delete the ${drafts.length} ${drafts.length === 1 ? 'draft' : 'drafts'} of this upload? They cannot be brought back. Questions already sent for review stay.`} yes="Delete them" no="Keep them" onYes={deleteAll} onNo={() => setAsking(null)} />
          ) : null}
          <p role="status">{`${shown.length} ${shown.length === 1 ? 'question' : 'questions'}${shown.length > PAGE_SIZE ? `, ${first + 1} to ${Math.min(first + PAGE_SIZE, shown.length)} shown` : ''}`}</p>
          <ul className="qb-questions">
            {onPage.map((entry) => {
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
                    {state === 'draft' ? (
                      <button type="button" aria-label={`Delete: ${label}`} disabled={sending} onClick={() => setAsking(entry.question.itemId)}>
                        Delete
                      </button>
                    ) : null}
                    {state === 'changes_requested' || state === 'rejected' ? (
                      <button type="button" aria-label={`Remove from my list: ${label}`} onClick={() => setAsking(entry.question.itemId)}>
                        Remove from my list
                      </button>
                    ) : null}
                    {state === 'in_review' ? (
                      <button type="button" aria-label={`Take it back: ${label}`} onClick={() => takeBack(entry.question.itemId)}>
                        Take it back
                      </button>
                    ) : null}
                  </div>
                  {asking !== entry.question.itemId ? null : state === 'draft' ? (
                    <Sure question="Delete this question? It cannot be brought back." yes="Delete it" no="Keep it" onYes={() => getRidOf(entry.question.itemId, 'delete')} onNo={() => setAsking(null)} />
                  ) : (
                    <Sure question="Remove this from your list? You will not see it here again." yes="Remove it" no="Keep it" onYes={() => getRidOf(entry.question.itemId, 'remove')} onNo={() => setAsking(null)} />
                  )}
                </li>
              );
            })}
          </ul>
          {shown.length > PAGE_SIZE ? (
            <nav aria-label="Pages of questions" className="qb-inline">
              <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>
                Earlier ones
              </button>
              <button type="button" disabled={first + PAGE_SIZE >= shown.length} onClick={() => setPage(page + 1)}>
                Later ones
              </button>
            </nav>
          ) : null}
        </>
      )}
    </section>
  );
}
