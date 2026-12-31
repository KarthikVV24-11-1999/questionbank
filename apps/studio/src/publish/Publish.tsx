import { Fragment, useEffect, useState, type JSX } from 'react';
import type { AuthoringItem, AuthoringSolutionForQuestion } from '@questionbank/contracts/content-schemas';
import { reasonsFor } from '@questionbank/contracts/review-taxonomy';
import { About, Answer, AsAStudentSees, useTopics } from '../questions/QuestionView.js';
import type { Topic } from '../write/write-api.js';
import { wordsOf } from '../questions/words-of.js';
import { reasonWords } from '../write/review-words.js';
import { PasswordNeeded } from '../session/staff-api.js';
import { PasswordCheck } from './PasswordCheck.js';
import { Published } from './Published.js';
import { QuestionLine } from '../questions/QuestionLine.js';
import { ago } from '../questions/when.js';
import type { Approval, PublishApi } from './publish-api.js';

/**
 * Publish: what is approved and waiting, oldest first, and, on its second tab, what is already live. A question opens as a student will see it, with its answer and solution beside it, and Publish makes it live for students. When
 * the password is needed it is asked for, and then the same question is published; nothing has to be found again.
 */
export interface PublishProps {
  readonly api: PublishApi;
  readonly stepUp: (password: string) => Promise<void>;
  /** Reads the topics by name, so that the question's topic can be shown beside it. */
  readonly topics?: () => Promise<readonly Topic[]>;
  /** Told how many wait, each time the list is read, so that the sidebar says the same number. */
  readonly onWaiting?: (total: number) => void;
}

/** The first words of a question, so a list of them can be told apart. */
function startOf(item: AuthoringItem): string {
  const words = wordsOf(item.versions.at(-1)?.stem);
  return words.length > 70 ? `${words.slice(0, 70)}…` : words.length > 0 ? words : 'A question';
}

export function Publish({ api, stepUp, topics: loadTopics, onWaiting }: PublishProps): JSX.Element {
  const topics = useTopics(loadTopics);
  const [list, setList] = useState<readonly AuthoringItem[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // each solution is kept under the question it belongs to, so that an answer that arrives late is never shown under another question
  const [solutions, setSolutions] = useState<Readonly<Record<string, AuthoringSolutionForQuestion | null>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [needing, setNeeding] = useState<AuthoringItem | 'ticked' | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [tab, setTab] = useState<'waiting' | 'published'>('waiting');
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [approvals, setApprovals] = useState<ReadonlyMap<string, Approval>>(new Map());

  const [authors, setAuthors] = useState<ReadonlyMap<string, string>>(new Map());

  const load = (): void => {
    api.approved().then(
      ({ questions, approvals: decided, authors: wrote }) => {
        setAuthors(new Map((wrote ?? []).map((one) => [one.itemId, one.by])));
        setList(questions);
        setApprovals(new Map(decided.map((one) => [one.itemId, one])));
        onWaiting?.(questions.length);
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

  /** Publishes every question ticked, one after another, behind the one password: the first that needs it asks, and the rest go through on the same answer. */
  const publishTicked = async (): Promise<void> => {
    if (busy || list === null) return;
    const chosen = list.filter((item) => ticked.has(item.itemId));
    if (chosen.length === 0) return;
    setBusy(true);
    setProblem(null);
    setDone(null);
    const published: string[] = [];
    const notPublished: string[] = [];
    for (const item of chosen) {
      const version = item.versions.at(-1);
      if (version === undefined) continue;
      try {
        await api.publish(item.itemId, version.versionId);
        published.push(item.itemId);
      } catch (error) {
        if (error instanceof PasswordNeeded) {
          setNeeding('ticked');
          setTicked((was) => new Set([...was].filter((id) => !published.includes(id))));
          if (published.length > 0) setDone(`Published ${published.length}. Type your password again for the rest.`);
          setBusy(false);
          load();
          return;
        }
        notPublished.push(`${startOf(item)} — ${error instanceof Error ? error.message : 'it could not be published'}`);
      }
    }
    setNeeding(null);
    setTicked(new Set());
    setDone(`Published ${published.length}.${notPublished.length > 0 ? ` ${notPublished.length} not published: ${notPublished.join('; ')}` : ''}`);
    setBusy(false);
    load();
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

  return (
    <section aria-label="Publish" className="qb-studio-stack">
      <div role="group" aria-label="Which questions" className="qb-inline">
        <button type="button" aria-pressed={tab === 'waiting'} onClick={() => setTab('waiting')}>
          Waiting
        </button>
        <button type="button" aria-pressed={tab === 'published'} onClick={() => setTab('published')}>
          Published
        </button>
      </div>
      {tab === 'published' ? (
        <Published api={api} stepUp={stepUp} topics={topics} />
      ) : (
        <>
      {problem === null ? null : <p role="alert">{problem}</p>}
      {done === null ? null : <p role="status">{done}</p>}
      {needing === null ? null : (
        <PasswordCheck
          saying={needing === 'ticked' ? 'To publish these questions, type your password once.' : 'To publish this question, type your password again.'}
          stepUp={stepUp}
          onDone={() => void (needing === 'ticked' ? publishTicked() : publish(needing))}
          onCancel={() => setNeeding(null)}
        />
      )}
      {failed !== null ? <p role="alert">{failed}</p> : null}
      {list === null && failed === null ? <p role="status">Loading the approved questions…</p> : null}
      {list !== null && list.length === 0 ? <p>Nothing is waiting to be published.</p> : null}
      {list === null || list.length === 0 ? null : (
        <>
          <h2>{`Waiting to be published (${list.length})`}</h2>
          <div className="qb-inline">
            <button type="button" className="qb-button--main" disabled={busy || ticked.size === 0} onClick={() => void publishTicked()}>
              {`Publish the ${ticked.size} ticked`}
            </button>
            <button type="button" disabled={busy} onClick={() => setTicked(ticked.size === list.length ? new Set() : new Set(list.map((item) => item.itemId)))}>
              {ticked.size === list.length ? 'Untick all' : 'Tick all'}
            </button>
          </div>
          <table className="qb-table">
            <thead>
              <tr>
                <th scope="col">
                  <span className="qb-visually-hidden">Tick</span>
                </th>
                <th scope="col">Question</th>
                <th scope="col">Topic</th>
                <th scope="col">Approved by</th>
                <th scope="col">When</th>
                <th scope="col">What you can do</th>
              </tr>
            </thead>
            <tbody>
              {list.map((item, index) => {
                const version = item.versions.at(-1);
                const label = `${index + 1}. ${startOf(item)}`;
                const tag = version?.taxonomyTags.find((one) => one.isPrimary) ?? version?.taxonomyTags[0];
                const topic = topics.find((one) => one.conceptIdentityId === tag?.conceptIdentityId);
                const approval = approvals.get(item.itemId);
                return (
                  <Fragment key={item.itemId}>
                    <tr aria-label={label}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Tick: ${label}`}
                          checked={ticked.has(item.itemId)}
                          disabled={busy}
                          onChange={() => setTicked((was) => (was.has(item.itemId) ? new Set([...was].filter((id) => id !== item.itemId)) : new Set([...was, item.itemId])))}
                        />
                      </td>
                      <th scope="row">
                        <QuestionLine stem={version?.stem} />
                        {authors.has(item.itemId) ? <span className="qb-written-by">Written by {authors.get(item.itemId)}</span> : null}
                      </th>
                      <td>{topic === undefined ? '' : `${topic.exam}: ${topic.path}`}</td>
                      <td className="qb-address">{approval?.by ?? ''}</td>
                      <td>{approval === undefined ? '' : ago(approval.at)}</td>
                      <td>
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
                      </td>
                    </tr>
                    {sending === item.itemId || open === item.itemId ? (
                      <tr>
                        <td colSpan={6}>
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
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </>
      )}
        </>
      )}
    </section>
  );
}
