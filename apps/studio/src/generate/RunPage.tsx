import { useCallback, useEffect, useId, useState, type JSX } from 'react';
import type { AuthoringSolutionForQuestion } from '@questionbank/contracts/content-schemas';
import { Answer, AsAStudentSees, type Version } from '../questions/QuestionView.js';
import { dayAndTime } from '../questions/when.js';
import { checkWords, Checks } from './checks.js';
import type { GenerateApi, GeneratedQuestion, RunDetail } from './generate-api.js';

const STATUS: Readonly<Record<RunDetail['status'], string>> = { working: 'Working', ready: 'Ready', failed: 'Failed' };

const REASONS: readonly string[] = [
  'The answer marked right is wrong',
  'It can be read two ways',
  'It is not about the topic',
  'It is much easier or harder than asked',
  'It is too like a question we have',
  'The solution is wrong or too thin',
];
const OTHER = 'Something else';

/** A proposed question in the shape the reading screens take. */
const asQuestion = (question: GeneratedQuestion): { readonly version: Version; readonly solution: AuthoringSolutionForQuestion | null } => {
  const body = question.body as { stem?: unknown; responseSpec?: object; solution?: unknown };
  return {
    version: { itemType: question.itemType, stem: body.stem, responseSpec: body.responseSpec ?? {} } as unknown as Version,
    solution: body.solution === undefined ? null : ({ content: body.solution } as unknown as AuthoringSolutionForQuestion),
  };
};

export function RunPage({ api, runId, onBack, lookAgainMs }: { readonly api: GenerateApi; readonly runId: string; readonly onBack: () => void; readonly lookAgainMs: number }): JSX.Element {
  const [run, setRun] = useState<RunDetail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      setRun(await api.run(runId));
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'That could not be opened.');
    }
  }, [api, runId]);
  useEffect(() => void load(), [load]);

  const working = run?.status === 'working';
  useEffect(() => {
    if (!working) return undefined;
    const timer = setInterval(() => void load(), lookAgainMs);
    return () => clearInterval(timer);
  }, [working, load, lookAgainMs]);

  const back = (
    <button type="button" onClick={onBack}>
      Back to Generate
    </button>
  );
  if (run === null) {
    return (
      <section aria-label="Run" className="qb-studio-stack">
        {back}
        {problem === null ? <p role="status">Opening…</p> : <p role="alert">{problem}</p>}
      </section>
    );
  }

  const stopped = run.questions.filter((question) => question.standing === 'stopped');
  const shown = run.questions.filter((question) => question.standing !== 'stopped' && question.standing !== 'checking');
  const checking = run.questions.length - stopped.length - shown.length;

  return (
    <section aria-label="Run" className="qb-studio-stack">
      {back}
      {problem === null ? null : <p role="alert">{problem}</p>}
      <h2>{run.topic}</h2>
      <p role="status">
        {`${STATUS[run.status]}. ${run.count} asked for, ${dayAndTime(run.requestedAt)}.`}
        {run.reason === undefined ? '' : ` ${run.reason}`}
        {working ? ` Questions appear here as they pass the checks${checking > 0 ? `; ${checking} being checked` : ''}.` : ''}
      </p>
      {shown.map((question, index) => (
        <Proposed key={question.candidateId} api={api} question={question} number={index + 1} onDecided={load} />
      ))}
      {stopped.length === 0 ? null : (
        <details className="qb-card">
          <summary>{`Stopped by the checks (${stopped.length})`}</summary>
          <ul className="qb-list">
            {stopped.map((question, index) => {
              const failed = question.checks.filter((check) => check.outcome === 'fail' && check.blocking);
              const { version } = asQuestion(question);
              return (
                <li key={question.candidateId} className="qb-card">
                  <p>
                    <strong>{failed.length === 0 ? 'It could not be checked.' : `Failed: ${failed.map((check) => checkWords(check.check).toLowerCase()).join('; ')}.`}</strong>
                  </p>
                  {failed.map((check) => (check.detail === undefined ? null : <p key={check.check} className="qb-muted">{check.detail}</p>))}
                  {version.stem === undefined ? null : <AsAStudentSees version={version} label={`Stopped question ${index + 1}`} />}
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </section>
  );
}

function Proposed({ api, question, number, onDecided }: { readonly api: GenerateApi; readonly question: GeneratedQuestion; readonly number: number; readonly onDecided: () => Promise<void> }): JSX.Element {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ids = { reason: useId(), words: useId(), heading: useId() };
  const { version, solution } = asQuestion(question);

  const decide = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      await onDecided();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'That could not be done.');
    } finally {
      setBusy(false);
    }
  };

  const reject = (): void => {
    const own = words.trim();
    if (reason === '') return setProblem('Choose the reason.');
    if (reason === OTHER && own === '') return setProblem('Say what is wrong.');
    void decide(() => api.reject(question.candidateId, (reason === OTHER ? own : own === '' ? reason : `${reason}: ${own}`).slice(0, 1000)));
  };

  return (
    <article className="qb-card qb-studio-stack" aria-labelledby={ids.heading}>
      <h3 id={ids.heading}>{`Question ${number}`}</h3>
      <AsAStudentSees version={version} label={`Question ${number}, as a student sees it`} marked={{ solution }} />
      <Answer version={version} solution={solution} marked solutionOnly />
      <section>
        <h4>What the checks said</h4>
        <Checks checks={question.checks} label={`Checks of question ${number}`} />
      </section>
      {question.standing === 'accepted' ? <p role="status">Sent to review, with you as its author.</p> : null}
      {question.standing === 'rejected' ? <p role="status">{`Rejected. ${question.rejectionReason ?? ''}`}</p> : null}
      {problem === null ? null : <p role="alert">{problem}</p>}
      {question.standing !== 'waiting' ? null : (
        <>
          <div className="qb-inline">
            <button type="button" className="qb-button--main" aria-label={`Accept question ${number}`} disabled={busy} onClick={() => void decide(() => api.accept(question.candidateId))}>
              Accept
            </button>
            <button type="button" aria-label={`Reject question ${number}`} aria-expanded={rejecting} onClick={() => setRejecting(!rejecting)}>
              Reject
            </button>
          </div>
          {!rejecting ? null : (
            <>
              <div className="qb-field">
                <label htmlFor={ids.reason}>Why?</label>
                <select id={ids.reason} value={reason} onChange={(event) => setReason(event.target.value)}>
                  <option value="">Choose the reason</option>
                  {[...REASONS, OTHER].map((one) => (
                    <option key={one} value={one}>
                      {one}
                    </option>
                  ))}
                </select>
              </div>
              <div className="qb-field">
                <label htmlFor={ids.words}>In your own words (the next questions on this topic are told)</label>
                <textarea id={ids.words} value={words} maxLength={900} onChange={(event) => setWords(event.target.value)} />
              </div>
              <button type="button" disabled={busy} onClick={reject}>
                Reject this question
              </button>
            </>
          )}
        </>
      )}
    </article>
  );
}
