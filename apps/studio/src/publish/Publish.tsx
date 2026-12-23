import { useEffect, useId, useState, type FormEvent, type JSX } from 'react';
import type { AuthoringItem, AuthoringSolutionForQuestion } from '@questionbank/contracts/content-schemas';
import { reasonsFor } from '@questionbank/contracts/review-taxonomy';
import { About, Answer, AsAStudentSees, useTopics } from '../questions/QuestionView.js';
import type { Topic } from '../write/write-api.js';
import { wordsOf } from '../questions/words-of.js';
import { reasonWords } from '../write/review-words.js';
import { PasswordNeeded } from '../session/staff-api.js';
import type { PublishApi } from './publish-api.js';

/**
 * Publish: what is approved and waiting, oldest first. A question opens as a student will see it, with its answer and solution beside it, and Publish makes it live for students. When
 * the password is needed it is asked for, and then the same question is published; nothing has to be found again.
 */
export interface PublishProps {
  readonly api: PublishApi;
  readonly stepUp: (password: string) => Promise<void>;
  /** Reads the topics by name, so that the question's topic can be shown beside it. */
  readonly topics?: () => Promise<readonly Topic[]>;
}

/** The first words of a question, so a list of them can be told apart. */
function startOf(item: AuthoringItem): string {
  const words = wordsOf(item.versions.at(-1)?.stem);
  return words.length > 70 ? `${words.slice(0, 70)}…` : words.length > 0 ? words : 'A question';
}

export function Publish({ api, stepUp, topics: loadTopics }: PublishProps): JSX.Element {
  const topics = useTopics(loadTopics);
  const [list, setList] = useState<readonly AuthoringItem[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // each solution is kept under the question it belongs to, so that an answer that arrives late is never shown under another question
  const [solutions, setSolutions] = useState<Readonly<Record<string, AuthoringSolutionForQuestion | null>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [needing, setNeeding] = useState<AuthoringItem | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const passwordId = useId();

  const load = (): void => {
    api.approved().then(
      (found) => {
        setList(found);
        setFailed(null);
      },
      (error: unknown) => setFailed(error instanceof Error ? error.message : 'The list could not be loaded.'),
    );
  };
  useEffect(load, [api]);

  const show = (item: AuthoringItem): void => {
    if (open === item.itemId) return setOpen(null);
    setOpen(item.itemId);
    const version = item.versions.at(-1);
    if (version !== undefined) api.solution(item.itemId, version.versionId).then((found) => setSolutions((was) => ({ ...was, [item.itemId]: found })), () => setSolutions((was) => ({ ...was, [item.itemId]: null })));
  };

  const publish = async (item: AuthoringItem): Promise<void> => {
    const version = item.versions.at(-1);
    if (version === undefined || busy) return;
    setBusy(true);
    setProblem(null);
    setDone(null);
    try {
      await api.publish(item.itemId, version.versionId);
      setNeeding(null);
      setOpen(null);
      setDone(`Published: ${startOf(item)}`);
      load();
    } catch (error) {
      if (error instanceof PasswordNeeded) setNeeding(item);
      else {
        setNeeding(null);
        setProblem(error instanceof Error ? error.message : 'That could not be published.');
      }
    }
    setBusy(false);
  };

  const sendBack = async (item: AuthoringItem): Promise<void> => {
    const version = item.versions.at(-1);
    if (version === undefined || busy) return;
    if (reason === '' || comment.trim().length === 0) return setProblem('Choose the reason and write a comment for the author.');
    setBusy(true);
    setProblem(null);
    setDone(null);
    try {
      await api.sendBack(item.itemId, version.versionId, reason, comment.trim());
      setSending(null);
      setOpen(null);
      setDone(`Sent back to the author: ${startOf(item)}`);
      load();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'That could not be done.');
    }
    setBusy(false);
  };

  const check = (event: FormEvent): void => {
    event.preventDefault();
    if (needing === null || busy) return;
    const item = needing;
    setBusy(true);
    stepUp(password).then(
      () => {
        setPassword('');
        setBusy(false);
        void publish(item);
      },
      (error: unknown) => {
        setBusy(false);
        setProblem(error instanceof Error ? error.message : 'That password could not be checked.');
      },
    );
  };

  return (
    <section aria-label="Publish" className="qb-studio-stack">
      {problem === null ? null : <p role="alert">{problem}</p>}
      {done === null ? null : <p role="status">{done}</p>}
      {needing === null ? null : (
        <form onSubmit={check} aria-label="Password check" className="qb-card">
          <p>To publish this question, type your password again.</p>
          <label htmlFor={passwordId} className="qb-field">
            Your password
            <input id={passwordId} type="password" autoComplete="current-password" required autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
          </label>
          <button type="submit" className="qb-button--main" disabled={busy}>
            Go on
          </button>
        </form>
      )}
      {failed !== null ? <p role="alert">{failed}</p> : null}
      {list === null && failed === null ? <p role="status">Loading the approved questions…</p> : null}
      {list !== null && list.length === 0 ? <p>Nothing is waiting to be published.</p> : null}
      {list === null || list.length === 0 ? null : (
        <>
          <h2>{`Waiting to be published (${list.length})`}</h2>
          <ul className="qb-list">
            {list.map((item, index) => {
              const version = item.versions.at(-1);
              const label = `${index + 1}. ${startOf(item)}`;
              return (
                <li key={item.itemId} className="qb-card">
                  <h3>{label}</h3>
                  <div className="qb-inline">
                    <button type="button" aria-expanded={open === item.itemId} aria-label={`${open === item.itemId ? 'Close' : 'Open'}: ${label}`} onClick={() => show(item)}>
                      {open === item.itemId ? 'Close' : 'Open'}
                    </button>
                    <button type="button" className="qb-button--main" disabled={busy} aria-label={`Publish: ${label}`} onClick={() => void publish(item)}>
                      Publish
                    </button>
                    <button
                      type="button"
                      aria-expanded={sending === item.itemId}
                      aria-label={`Send back to the author: ${label}`}
                      onClick={() => {
                        setSending(sending === item.itemId ? null : item.itemId);
                        setReason('');
                        setComment('');
                      }}
                    >
                      Send back to the author
                    </button>
                  </div>
                  {sending === item.itemId ? (
                    <form aria-label={`Send back: ${label}`} className="qb-write" onSubmit={(event) => event.preventDefault()}>
                      <div className="qb-field">
                        <label htmlFor={`why-${item.itemId}`}>Why?</label>
                        <select id={`why-${item.itemId}`} value={reason} onChange={(event) => setReason(event.target.value)}>
                          <option value="">Choose the reason</option>
                          {reasonsFor('request_changes').map((one) => (
                            <option key={one.code} value={one.code}>
                              {reasonWords(one.code)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="qb-field">
                        <label htmlFor={`say-${item.itemId}`}>Your comment for the author</label>
                        <textarea id={`say-${item.itemId}`} value={comment} onChange={(event) => setComment(event.target.value)} />
                      </div>
                      <button type="button" disabled={busy} onClick={() => void sendBack(item)}>
                        Send it back
                      </button>
                    </form>
                  ) : null}
                  {open === item.itemId && version !== undefined ? (
                    <div>
                      <About version={version} topics={topics} />
                      <AsAStudentSees version={version} label={`As a student sees it: ${label}`} />
                      <Answer version={version} solution={solutions[item.itemId]} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
