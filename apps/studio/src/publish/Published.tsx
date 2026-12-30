import { Fragment, useCallback, useEffect, useState, type FormEvent, type JSX } from 'react';
import type { AuthoringItem, AuthoringSolutionForQuestion } from '@questionbank/contracts/content-schemas';
import { About, Answer, AsAStudentSees } from '../questions/QuestionView.js';
import type { Topic } from '../write/write-api.js';
import { wordsOf } from '../questions/words-of.js';
import { PasswordNeeded } from '../session/staff-api.js';
import { PasswordCheck } from './PasswordCheck.js';
import { QuestionLine } from '../questions/QuestionLine.js';
import type { LiveQuestions, PublishApi } from './publish-api.js';

/**
 * Published: the questions students are given, and those that have been stopped. One can be stopped at once when it turns out to be wrong, shown again, or retired for good; each asks
 * why, and the password. Nothing here deletes anything.
 */
type Deed = 'stop' | 'showAgain' | 'retire';

const DEEDS: Readonly<Record<Deed, { readonly button: string; readonly why: string; readonly go: string; readonly done: string }>> = {
  stop: { button: 'Stop showing to students', why: 'Why should students stop seeing it?', go: 'Stop showing it', done: 'Students are no longer shown it' },
  showAgain: { button: 'Show to students again', why: 'Why can students see it again?', go: 'Show it again', done: 'Students are shown it again' },
  retire: { button: 'Retire', why: 'Why is it being retired? It will not be shown again.', go: 'Retire it', done: 'Retired' },
};

export interface PublishedProps {
  readonly api: PublishApi;
  readonly stepUp: (password: string) => Promise<void>;
  readonly topics: readonly Topic[];
}

function startOf(item: AuthoringItem): string {
  const words = wordsOf(item.versions.at(-1)?.stem);
  return words.length > 70 ? `${words.slice(0, 70)}…` : words.length > 0 ? words : 'A question';
}

export function Published({ api, stepUp, topics }: PublishedProps): JSX.Element {
  const [typed, setTyped] = useState('');
  const [sought, setSought] = useState({ text: '', offset: 0 });
  const [page, setPage] = useState<LiveQuestions | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [solutions, setSolutions] = useState<Readonly<Record<string, AuthoringSolutionForQuestion | null>>>({});
  const [asked, setAsked] = useState<{ readonly item: AuthoringItem; readonly deed: Deed } | null>(null);
  const [reason, setReason] = useState('');
  const [needing, setNeeding] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback((): void => {
    api.live(sought.text, sought.offset).then(setPage, (error: unknown) => setProblem(error instanceof Error ? error.message : 'The list could not be loaded.'));
  }, [api, sought]);
  useEffect(load, [load]);

  const show = (item: AuthoringItem): void => {
    if (open === item.itemId) return setOpen(null);
    setOpen(item.itemId);
    const version = item.versions.at(-1);
    if (version !== undefined) api.solution(item.itemId, version.versionId).then((found) => setSolutions((was) => ({ ...was, [item.itemId]: found })), () => setSolutions((was) => ({ ...was, [item.itemId]: null })));
  };

  const ask = (item: AuthoringItem, deed: Deed): void => {
    setAsked({ item, deed });
    setReason('');
    setNeeding(false);
    setProblem(null);
    setDone(null);
  };

  const carryOut = async (): Promise<void> => {
    if (asked === null || busy) return;
    if (reason.trim() === '') return setProblem('Write the reason first.');
    setBusy(true);
    setProblem(null);
    try {
      await api[asked.deed](asked.item.itemId, reason.trim());
      setDone(`${DEEDS[asked.deed].done}: ${startOf(asked.item)}`);
      setAsked(null);
      setNeeding(false);
      load();
    } catch (error) {
      if (error instanceof PasswordNeeded) setNeeding(true);
      else {
        setNeeding(false);
        setProblem(error instanceof Error ? error.message : 'That could not be done.');
      }
    }
    setBusy(false);
  };

  const find = (event: FormEvent): void => {
    event.preventDefault();
    setDone(null);
    setProblem(null);
    setSought({ text: typed.trim(), offset: 0 });
  };

  return (
    <div className="qb-studio-stack">
      <form role="search" onSubmit={find} className="qb-inline">
        <label className="qb-field">
          Find by words in the question
          <input type="search" value={typed} onChange={(event) => setTyped(event.target.value)} />
        </label>
        <button type="submit">Find</button>
      </form>
      {problem === null ? null : <p role="alert">{problem}</p>}
      {done === null ? null : <p role="status">{done}</p>}
      {needing ? <PasswordCheck saying="To do this, type your password again." stepUp={stepUp} onDone={() => void carryOut()} onProblem={setProblem} /> : null}
      {page === null ? (
        problem === null ? <p role="status">Loading the published questions…</p> : null
      ) : page.total === 0 ? (
        <p>{sought.text === '' ? 'Nothing is published yet.' : 'No published question holds those words.'}</p>
      ) : (
        <>
          <p role="status">{`${page.total} ${page.total === 1 ? 'question' : 'questions'}${page.total > page.questions.length ? `, ${page.offset + 1} to ${page.offset + page.questions.length} shown` : ''}`}</p>
          <table className="qb-table">
            <thead>
              <tr>
                <th scope="col">Question</th>
                <th scope="col">Topic</th>
                <th scope="col">For students</th>
                <th scope="col">What you can do</th>
              </tr>
            </thead>
            <tbody>
            {page.questions.map((item) => {
              const version = item.versions.at(-1);
              const label = startOf(item);
              const stopped = item.lifecycleState === 'suspended';
              const offered: readonly Deed[] = stopped ? ['showAgain', 'retire'] : ['stop', 'retire'];
              const tag = version?.taxonomyTags.find((one) => one.isPrimary) ?? version?.taxonomyTags[0];
              const topic = topics.find((one) => one.conceptIdentityId === tag?.conceptIdentityId);
              return (
                <Fragment key={item.itemId}>
                  <tr aria-label={label}>
                    <th scope="row">
                      <QuestionLine stem={version?.stem} />
                    </th>
                    <td>{topic === undefined ? '' : `${topic.exam}: ${topic.path}`}</td>
                    <td>{stopped ? 'Stopped: students are not shown it' : 'Live for students'}</td>
                    <td>
                      <div className="qb-inline">
                        <button type="button" aria-expanded={open === item.itemId} aria-label={`${open === item.itemId ? 'Close' : 'Open'}: ${label}`} onClick={() => show(item)}>
                          {open === item.itemId ? 'Close' : 'Open'}
                        </button>
                        {offered.map((deed) => (
                          <button key={deed} type="button" aria-label={`${DEEDS[deed].button}: ${label}`} onClick={() => ask(item, deed)}>
                            {DEEDS[deed].button}
                          </button>
                        ))}
                      </div>
                    </td>
                  </tr>
                  {asked?.item.itemId === item.itemId || open === item.itemId ? (
                    <tr>
                      <td colSpan={4}>
                        {asked?.item.itemId === item.itemId ? (
                          <form
                            aria-label={`${DEEDS[asked.deed].button}: ${label}`}
                            className="qb-write"
                            onSubmit={(event) => {
                              event.preventDefault();
                              void carryOut();
                            }}
                          >
                            <label className="qb-field">
                              {DEEDS[asked.deed].why}
                              <textarea autoFocus value={reason} onChange={(event) => setReason(event.target.value)} />
                            </label>
                            <div className="qb-inline">
                              <button type="submit" className="qb-button--main" disabled={busy}>
                                {DEEDS[asked.deed].go}
                              </button>
                              <button type="button" onClick={() => (setAsked(null), setNeeding(false))}>
                                Leave it as it is
                              </button>
                            </div>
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
          {page.total > page.questions.length ? (
            <nav aria-label="Pages of published questions" className="qb-inline">
              <button type="button" disabled={page.offset === 0} onClick={() => setSought((was) => ({ ...was, offset: Math.max(0, was.offset - 20) }))}>
                Earlier ones
              </button>
              <button type="button" disabled={page.offset + page.questions.length >= page.total} onClick={() => setSought((was) => ({ ...was, offset: was.offset + 20 }))}>
                Later ones
              </button>
            </nav>
          ) : null}
        </>
      )}
    </div>
  );
}
