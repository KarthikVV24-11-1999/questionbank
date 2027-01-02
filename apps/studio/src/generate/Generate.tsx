import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type JSX } from 'react';
import { DIFFICULTY_BANDS, DIFFICULTY_WORDS } from '../questions/difficulty.js';
import { TopicField } from '../questions/TopicField.js';
import { useTopics } from '../questions/QuestionView.js';
import { dayAndTime } from '../questions/when.js';
import type { Topic } from '../write/write-api.js';
import type { Ask, GenerateApi, Overview, Run } from './generate-api.js';
import { RunPage } from './RunPage.js';

/**
 * Generate: a Publisher sets what may be spent this month, asks for questions on a topic, and reads what came back. Nothing here calls a model: asking leaves the work to the server,
 * and the page looks again while any run is still working.
 */
export interface GenerateProps {
  readonly api: GenerateApi;
  readonly topics: () => Promise<readonly Topic[]>;
  /** The run whose page is open, from the address; `null` for the front page. */
  readonly runId: string | null;
  readonly onOpenRun: (runId: string | null) => void;
  /** How often a page with work still going looks again. */
  readonly lookAgainMs?: number;
}

export const dollars = (amount: number): string => `$${amount > 0 && amount < 0.01 ? 0.01.toFixed(2) : amount.toFixed(2)}`;

export const STATUS_WORDS: Readonly<Record<Run['status'], string>> = { working: 'Working', ready: 'Ready', failed: 'Failed' };

export const kindWords = (itemType: string): string => (itemType === 'NUMERIC' ? 'Number answer' : 'Four options');

const said = (error: unknown): string => (error instanceof Error ? error.message : 'That could not be done.');

export function Generate({ api, topics, runId, onOpenRun, lookAgainMs = 4000 }: GenerateProps): JSX.Element {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [runs, setRuns] = useState<readonly Run[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      const found = await api.overview();
      setOverview(found);
      if (found.switchedOn) setRuns(await api.runs());
    } catch (error) {
      setProblem(said(error));
    }
  }, [api]);
  useEffect(() => {
    if (runId === null) void load();
  }, [load, runId]);

  const working = runs?.some((run) => run.status === 'working') === true;
  useEffect(() => {
    if (!working || runId !== null) return undefined;
    const timer = setInterval(() => void load(), lookAgainMs);
    return () => clearInterval(timer);
  }, [working, runId, load, lookAgainMs]);

  if (runId !== null) return <RunPage key={runId} api={api} runId={runId} onBack={() => onOpenRun(null)} lookAgainMs={lookAgainMs} />;
  if (overview === null) return problem === null ? <p role="status">Opening…</p> : <p role="alert">{problem}</p>;
  if (!overview.switchedOn) return <p role="note">AI questions are not switched on for this site.</p>;

  return (
    <section aria-label="Generate" className="qb-studio-stack">
      {problem === null ? null : <p role="alert">{problem}</p>}
      <Limit api={api} overview={overview} onSaved={load} />
      {overview.evaluated ? (
        <AskForm api={api} overview={overview} topics={topics} onAsked={load} />
      ) : (
        <p role="note">No questions can be generated yet: the checks have not been evaluated with this release’s model. The person who runs the site does that once, from the deployment guide.</p>
      )}
      <section aria-labelledby="qb-runs">
        <h2 id="qb-runs">What has been asked for</h2>
        {runs === null ? <p role="status">Opening the list…</p> : runs.length === 0 ? <p>Nothing yet.</p> : null}
        <ul className="qb-list">
          {(runs ?? []).map((run) => (
            <li key={run.runId} className="qb-card">
              <p>
                <strong>{run.topic}</strong>
              </p>
              <p className="qb-muted">{`${run.count} ${run.count === 1 ? 'question' : 'questions'}, ${kindWords(run.itemType).toLowerCase()}, ${DIFFICULTY_WORDS[run.difficulty as keyof typeof DIFFICULTY_WORDS] ?? run.difficulty}. Asked ${dayAndTime(run.requestedAt)}.`}</p>
              <p>
                {STATUS_WORDS[run.status]}
                {run.reason === undefined ? '' : `: ${run.reason}`}
                {run.waiting > 0 ? ` (${run.waiting} waiting for you)` : ''}
              </p>
              <button type="button" aria-label={`Open ${run.topic}, asked ${dayAndTime(run.requestedAt)}`} onClick={() => onOpenRun(run.runId)}>
                Open
              </button>
            </li>
          ))}
        </ul>
      </section>
    </section>
  );
}

function Limit({ api, overview, onSaved }: { readonly api: GenerateApi; readonly overview: Overview; readonly onSaved: () => Promise<void> }): JSX.Element {
  const [changing, setChanging] = useState(false);
  const [amount, setAmount] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const field = useId();
  const { limitDollars, usedDollars, heldDollars } = overview;
  const open = limitDollars === undefined || changing;

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const dollarsEntered = Number(amount);
    if (!Number.isFinite(dollarsEntered) || dollarsEntered < 1 || dollarsEntered > 100_000) return setProblem('Enter a limit from 1 to 100000 dollars.');
    setProblem(null);
    try {
      await api.setLimit(dollarsEntered);
      setChanging(false);
      setAmount('');
      await onSaved();
    } catch (error) {
      setProblem(said(error));
    }
  };

  return (
    <section aria-labelledby="qb-limit" className="qb-card">
      <h2 id="qb-limit">This month’s limit</h2>
      {limitDollars === undefined ? (
        <p>No limit is set for this month, so nothing can be generated.</p>
      ) : (
        <>
          <p>
            <strong>{`${dollars(usedDollars)} used of ${dollars(limitDollars)}.`}</strong>
            {` ${dollars(Math.max(0, limitDollars - usedDollars - heldDollars))} left.`}
            {heldDollars > 0 ? ` ${dollars(heldDollars)} is held for runs still working.` : ''}
          </p>
          <p className="qb-muted">{`Counted at the dearest price, so the bill cannot be more than this. Prices as of ${overview.pricesTakenOn}.`}</p>
        </>
      )}
      {open ? (
        <form onSubmit={(event) => void save(event)} noValidate className="qb-inline">
          <label htmlFor={field}>Limit in dollars</label>
          <input id={field} type="number" inputMode="decimal" min={1} value={amount} onChange={(event) => setAmount(event.target.value)} />
          <button type="submit">Set the limit</button>
          {changing ? (
            <button type="button" onClick={() => setChanging(false)}>
              Cancel
            </button>
          ) : null}
        </form>
      ) : (
        <button type="button" onClick={() => setChanging(true)}>
          Change the limit
        </button>
      )}
      {problem === null ? null : <p role="alert">{problem}</p>}
    </section>
  );
}

function AskForm({ api, overview, topics: loadTopics, onAsked }: { readonly api: GenerateApi; readonly overview: Overview; readonly topics: () => Promise<readonly Topic[]>; readonly onAsked: () => Promise<void> }): JSX.Element {
  const topics = useTopics(loadTopics);
  const [chosenExam, setChosenExam] = useState('');
  const [picked, setPicked] = useState<Topic | null>(null);
  const [itemType, setItemType] = useState<Ask['itemType']>('SINGLE_CORRECT_MCQ');
  const [difficulty, setDifficulty] = useState('moderate');
  const [count, setCount] = useState(5);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const busy = useRef(false);
  const ids = { exam: useId(), difficulty: useId(), count: useId(), kind: useId() };

  const exams = [...new Set(topics.map((topic) => topic.exam))].sort();
  const exam = exams.length === 1 ? (exams[0] as string) : chosenExam;
  const cost = count * overview.dollarsPerQuestion;
  const left = overview.limitDollars === undefined ? 0 : overview.limitDollars - overview.usedDollars - overview.heldDollars;
  // the server holds some room beyond the questions while a run is open, so the same is allowed for here
  const over = overview.limitDollars !== undefined && cost + overview.headroomDollars > left;

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setDone(false);
    if (picked === null) return setProblem('Choose the topic.');
    if (busy.current) return;
    busy.current = true;
    setProblem(null);
    try {
      await api.request({ taxonomyVersionId: picked.taxonomyVersionId, conceptIdentityId: picked.conceptIdentityId, itemType, difficulty, count });
      setDone(true);
      await onAsked();
    } catch (error) {
      setProblem(said(error));
    } finally {
      busy.current = false;
    }
  };

  return (
    <form aria-label="Ask for questions" className="qb-card qb-write" onSubmit={(event) => void submit(event)} noValidate>
      <h2>Ask for questions</h2>
      {exams.length > 1 ? (
        <div className="qb-field">
          <label htmlFor={ids.exam}>Which exam is it for?</label>
          <select id={ids.exam} value={exam} onChange={(event) => (setChosenExam(event.target.value), setPicked(null))}>
            <option value="">Choose the exam</option>
            {exams.map((one) => (
              <option key={one} value={one}>
                {one}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <TopicField label="Topic" topics={topics.filter((topic) => topic.exam === exam)} chosen={picked ?? undefined} disabled={exam === ''} placeholder={exam === '' ? 'Choose the exam first' : 'Type part of a topic’s name'} onChoose={setPicked} />
      <fieldset>
        <legend>What kind of question?</legend>
        {(
          [
            ['SINGLE_CORRECT_MCQ', 'Four options, one of them right'],
            ['NUMERIC', 'The answer is a number'],
          ] as const
        ).map(([kind, label]) => (
          <label key={kind} className="qb-choice">
            <input type="radio" name={ids.kind} checked={itemType === kind} onChange={() => setItemType(kind)} />
            {label}
          </label>
        ))}
      </fieldset>
      <div className="qb-field">
        <label htmlFor={ids.difficulty}>How hard?</label>
        <select id={ids.difficulty} value={difficulty} onChange={(event) => setDifficulty(event.target.value)}>
          {DIFFICULTY_BANDS.map((band) => (
            <option key={band} value={band}>
              {DIFFICULTY_WORDS[band]}
            </option>
          ))}
        </select>
      </div>
      <div className="qb-field">
        <label htmlFor={ids.count}>How many?</label>
        <select id={ids.count} value={count} onChange={(event) => setCount(Number(event.target.value))}>
          {Array.from({ length: 10 }, (_, index) => index + 1).map((number) => (
            <option key={number} value={number}>
              {number}
            </option>
          ))}
        </select>
      </div>
      <p role="status">{`Estimated cost: about ${dollars(cost)}.`}</p>
      {over ? <p role="alert">{`This would pass this month’s limit: ${dollars(Math.max(0, left))} is left, and a run holds up to ${dollars(cost + overview.headroomDollars)} while it works.`}</p> : null}
      {problem === null ? null : <p role="alert">{problem}</p>}
      {done ? <p role="status">Asked for. The questions are being written; you can leave this page.</p> : null}
      <button type="submit" className="qb-button--main" disabled={over || overview.limitDollars === undefined}>
        Generate
      </button>
    </form>
  );
}
