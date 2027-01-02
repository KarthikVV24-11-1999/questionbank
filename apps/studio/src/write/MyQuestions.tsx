import { useCallback, useEffect, useState, type JSX } from 'react';
import type { AuthoringMyQuestion } from '@questionbank/contracts/content-schemas';
import { wordsOf } from '../questions/words-of.js';
import { DIFFICULTY_WORDS } from '../questions/difficulty.js';
import { QuestionLine } from '../questions/QuestionLine.js';
import { useTopics } from '../questions/QuestionView.js';
import { ago, dayAndTime } from '../questions/when.js';
import { reasonWords, stateWords } from './review-words.js';
import type { Unfinished, WriteApi } from './write-api.js';

/**
 * Everything a teacher has written, with where each question stands: draft, waiting for review, changes asked for, approved, published. A reviewer's comment is shown on its question, and
 * "Fix it" opens the same question to mend in place. A question nobody has started reviewing can be taken back; the server says whether anyone has.
 *
 * One table, a question to a row, so that two hundred are read by scrolling a list. Drafts can be ticked, in any view, and sent or deleted together.
 */
export interface MyQuestionsProps {
  readonly api: WriteApi;
  readonly userId: string;
  readonly onOpen: (itemId: string) => void;
  readonly onWrite: () => void;
  readonly onOpenUnfinished: (unfinishedId: string) => void;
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

export function MyQuestions({ api, userId, onOpen, onWrite, onOpenUnfinished, upload = null }: MyQuestionsProps): JSX.Element {
  const [which, setWhich] = useState<string>(upload ?? 'all');
  const [inState, setInState] = useState<string>('all');
  const [page, setPage] = useState(0);
  const [sending, setSending] = useState(false);
  /** What is being asked about before it is done: one question's id, or all the drafts of the chosen upload. */
  const [asking, setAsking] = useState<string | 'upload' | null>(null);
  const [questions, setQuestions] = useState<readonly AuthoringMyQuestion[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const topics = useTopics(api.topics);
  const [halves, setHalves] = useState<readonly Unfinished[]>([]);

  const load = useCallback((): void => {
    const failed = (error: unknown): void => setProblem(error instanceof Error ? error.message : 'Your questions could not be listed.');
    api.mine(userId).then(setQuestions, failed);
    // one that is a change to a question already listed is opened from that question's own row
    api.unfinished().then((found) => setHalves(found.filter((one) => one.itemId === null)), failed);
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

  const discard = (unfinishedId: string): void => {
    setAsking(null);
    setProblem(null);
    api.discardUnfinished(unfinishedId).then(
      () => (setSaid('Deleted.'), load()),
      (error: unknown) => setProblem(error instanceof Error ? error.message : 'That could not be done.'),
    );
  };

  const all = questions ?? [];
  const uploads = [...new Set(all.map(uploadOf).filter((id): id is string => id !== null))].map((id) => {
    const made = all.filter((entry) => uploadOf(entry) === id);
    const versions = made.map((entry) => entry.question.versions.at(-1)).sort((x, y) => (x?.createdAt ?? '').localeCompare(y?.createdAt ?? ''));
    const file = versions.map((version) => version?.provenance.importSource).find((name) => name !== undefined);
    // the file and the time, as two uploads of one day are otherwise the same words
    return { id, label: `${file ?? 'Upload'}, ${dayAndTime(versions[0]?.createdAt ?? '')} (${made.length} ${made.length === 1 ? 'question' : 'questions'})` };
  });
  const inUpload = all.filter((entry) => (which === 'all' ? true : which === 'none' ? uploadOf(entry) === null : uploadOf(entry) === which));
  const states = [...new Set(inUpload.map((entry) => entry.question.lifecycleState))];
  const shown = inUpload.filter((entry) => inState === 'all' || entry.question.lifecycleState === inState);
  const first = Math.min(page, Math.max(0, Math.ceil(shown.length / PAGE_SIZE) - 1)) * PAGE_SIZE;
  const onPage = shown.slice(first, first + PAGE_SIZE);
  const drafts = inUpload.filter((entry) => entry.question.lifecycleState === 'draft');
  // only a draft of what is being looked at stays ticked: what is out of view is never sent or deleted by a tick made earlier
  const chosen = shown.filter((entry) => entry.question.lifecycleState === 'draft' && ticked.has(entry.question.itemId));
  const tickable = onPage.filter((entry) => entry.question.lifecycleState === 'draft');
  const allTicked = tickable.length > 0 && tickable.every((entry) => ticked.has(entry.question.itemId));
  const tick = (ids: readonly string[], on: boolean): void =>
    setTicked((was) => new Set(on ? [...was, ...ids] : [...was].filter((id) => !ids.includes(id))));
  const topicOf = (entry: AuthoringMyQuestion): { readonly path: string; readonly exam: string } => {
    const tags = entry.question.versions.at(-1)?.taxonomyTags ?? [];
    const tag = tags.find((one) => one.isPrimary) ?? tags[0];
    const found = topics.find((one) => one.conceptIdentityId === tag?.conceptIdentityId);
    return { path: found?.path ?? '', exam: found?.exam ?? '' };
  };

  /** Sends these drafts for review, one at a time, and names those that were not ready, with why: the server says what is ready. */
  const sendEach = (these: readonly AuthoringMyQuestion[]): void => {
    setSending(true);
    setProblem(null);
    setSaid(null);
    void (async () => {
      const notReady: string[] = [];
      let sent = 0;
      for (const entry of these) {
        try {
          await api.send(entry.question.itemId);
          sent += 1;
        } catch (error) {
          notReady.push(`${labelOf(entry)} — ${error instanceof Error ? error.message : 'it could not be sent'}`);
        }
      }
      setSaid(`${sent} sent for review.${notReady.length > 0 ? ` ${notReady.length} not ready: ${notReady.join('; ')}` : ''}`);
      setSending(false);
      setTicked(new Set());
      load();
    })();
  };

  /** Deletes these drafts, one at a time; what has been sent for review is not a draft and stays. */
  const deleteEach = (these: readonly AuthoringMyQuestion[], after: () => void): void => {
    setAsking(null);
    setSending(true);
    setProblem(null);
    setSaid(null);
    void (async () => {
      let deleted = 0;
      let failed = 0;
      for (const entry of these) {
        try {
          await api.remove(entry.question.itemId);
          deleted += 1;
        } catch {
          failed += 1;
        }
      }
      setSaid(`${deleted} deleted.${failed > 0 ? ` ${failed} could not be deleted.` : ''}`);
      setSending(false);
      setTicked(new Set());
      after();
      load();
    })();
  };

  return (
    <section aria-label="My questions" className="qb-studio-stack">
      {problem === null ? null : <p role="alert">{problem}</p>}
      {said === null ? null : <p role="status">{said}</p>}
      {halves.length === 0 ? null : (
        <section aria-label="Not finished" className="qb-card">
          <h2>Not finished</h2>
          <ul className="qb-plain">
            {halves.map((half) => {
              const label = half.draft.stem.trim() === '' ? 'A question with no words yet' : half.draft.stem.trim().slice(0, LABEL_LENGTH);
              return (
                <li key={half.unfinishedId} aria-label={label}>
                  <span>{label}</span>
                  <span className="qb-muted">{ago(half.updatedAt)}</span>
                  <button type="button" aria-label={`Keep writing: ${label}`} onClick={() => onOpenUnfinished(half.unfinishedId)}>
                    Keep writing
                  </button>
                  <button type="button" aria-label={`Delete: ${label}`} onClick={() => setAsking(half.unfinishedId)}>
                    Delete
                  </button>
                  {asking !== half.unfinishedId ? null : <Sure question="Delete this question? It cannot be brought back." yes="Delete it" no="Keep it" onYes={() => discard(half.unfinishedId)} onNo={() => setAsking(null)} />}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {questions === null ? (
        problem === null ? <p role="status">Opening your questions…</p> : null
      ) : questions.length === 0 ? (
        halves.length > 0 ? null : (
          <div className="qb-card">
            <p>You have not written a question yet.</p>
            <button type="button" className="qb-button--main" onClick={onWrite}>
              Write a question
            </button>
          </div>
        )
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
          {chosen.length > 0 ? (
            <div className="qb-inline">
              <button type="button" className="qb-button--main" disabled={sending} onClick={() => sendEach(chosen)}>
                {`Send the ${chosen.length} ticked for review`}
              </button>
              <button type="button" disabled={sending} onClick={() => setAsking('ticked')}>
                {`Delete the ${chosen.length} ticked`}
              </button>
            </div>
          ) : drafts.length > 0 && which !== 'all' && which !== 'none' ? (
            <div className="qb-inline">
              <button type="button" disabled={sending} onClick={() => sendEach(drafts)}>
                {`Send all for review (${drafts.length})`}
              </button>
              <button type="button" disabled={sending} onClick={() => setAsking('upload')}>
                {`Delete all from this upload (${drafts.length})`}
              </button>
            </div>
          ) : null}
          {asking === 'upload' && drafts.length > 0 ? (
            <Sure question={`Delete the ${drafts.length} ${drafts.length === 1 ? 'draft' : 'drafts'} of this upload? They cannot be brought back. Questions already sent for review stay.`} yes="Delete them" no="Keep them" onYes={() => deleteEach(drafts, () => setWhich('all'))} onNo={() => setAsking(null)} />
          ) : null}
          {asking === 'ticked' && chosen.length > 0 ? (
            <Sure question={`Delete the ${chosen.length} ticked ${chosen.length === 1 ? 'draft' : 'drafts'}? They cannot be brought back.`} yes="Delete them" no="Keep them" onYes={() => deleteEach(chosen, () => undefined)} onNo={() => setAsking(null)} />
          ) : null}
          <p role="status">{`${shown.length} ${shown.length === 1 ? 'question' : 'questions'}${shown.length > PAGE_SIZE ? `, ${first + 1} to ${Math.min(first + PAGE_SIZE, shown.length)} shown` : ''}`}</p>
          {shown.length === 0 ? null : (
            <table className="qb-table">
              <thead>
                <tr>
                  <th scope="col">
                    <input type="checkbox" aria-label="Tick every draft on this page" checked={allTicked} disabled={sending || tickable.length === 0} onChange={() => tick(tickable.map((entry) => entry.question.itemId), !allTicked)} />
                  </th>
                  <th scope="col">Question</th>
                  <th scope="col">Where it stands</th>
                  <th scope="col">Topic</th>
                  <th scope="col">How hard</th>
                  <th scope="col">Written</th>
                  <th scope="col">What you can do</th>
                </tr>
              </thead>
              <tbody>
                {onPage.map((entry) => {
                  const state = entry.question.lifecycleState;
                  const comment = entry.latestComment;
                  const label = labelOf(entry);
                  const version = entry.question.versions.at(-1);
                  const topic = topicOf(entry);
                  return (
                    <tr key={entry.question.itemId} aria-label={label}>
                      <td>
                        {state === 'draft' ? <input type="checkbox" aria-label={`Tick: ${label}`} checked={ticked.has(entry.question.itemId)} disabled={sending} onChange={() => tick([entry.question.itemId], !ticked.has(entry.question.itemId))} /> : null}
                      </td>
                      <th scope="row">
                        <QuestionLine stem={version?.stem} />
                        {(state === 'changes_requested' || state === 'rejected') && comment !== undefined ? (
                          <div role="note" aria-label="What the reviewer said" className="qb-muted">
                            {reasonWords(comment.reasonCode) === null ? null : <p>{reasonWords(comment.reasonCode)}</p>}
                            {comment.justification === undefined ? null : <p>{comment.justification}</p>}
                          </div>
                        ) : null}
                      </th>
                      <td>{stateWords(state)}</td>
                      <td>{topic.path === '' ? '' : `${topic.exam}: ${topic.path}`}</td>
                      <td>{version === undefined ? '' : DIFFICULTY_WORDS[version.difficultyEstimate]}</td>
                      <td>{ago(version?.createdAt ?? '')}</td>
                      <td>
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
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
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
