import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type JSX } from 'react';
import { AsAStudentSees, type Version } from '../questions/QuestionView.js';
import { wordsOf } from '../questions/words-of.js';
import type { Topic } from '../write/write-api.js';
import { toItemContent, type Source } from '../write/write-model.js';
import { checkFile, headingRowOf, topicKey, type CheckedRow, type Declaration } from './check.js';
import { mendFile, templateFile } from './files.js';
import { bytesOfFile, readUpload, UnreadableFile } from './read-file.js';
import { batchIdOf, CHUNK, InterruptedUpload, keepInChunks, type Batch, type KeepProgress, type UploadApi, type Verdict } from './upload-api.js';

/**
 * Upload: a teacher's own questions, from a spreadsheet, as drafts (DEC-M8-47). The order is the order the work goes in: say whose the questions are, choose the file, read what was
 * made of every row **before anything is kept**, and then keep the good ones. A row that cannot be kept is said so in the words Write uses, beside the name of its column; the rows that
 * cannot be kept can be taken away as a spreadsheet to mend and upload again. Nothing here skips review: what is kept is a draft, and goes through the same review as one written by hand.
 */
export interface UploadProps {
  readonly api: UploadApi;
  readonly topics: () => Promise<readonly Topic[]>;
  readonly userId: string;
  readonly subjects: readonly string[];
  readonly onOpenMine: (batchId: string) => void;
  /** What to call the file the template is handed over as. */
  readonly saveAs?: (blob: Blob, name: string) => void;
}

interface Opened {
  readonly name: string;
  readonly bytes: ArrayBuffer;
  readonly headings: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly dates: ReadonlySet<string>;
}

type Phase = { readonly kind: 'choose' } | { readonly kind: 'reading' } | { readonly kind: 'checked' } | { readonly kind: 'keeping'; readonly progress: KeepProgress } | { readonly kind: 'interrupted'; readonly message: string; readonly sofar: Verdict } | { readonly kind: 'kept'; readonly verdict: Verdict; readonly batchId: string };

/** What the server said of the rows, by their number: it is the judge, and what it says is shown. */
interface Said {
  readonly refused: ReadonlyMap<number, string>;
  readonly held: ReadonlyMap<number, { readonly inThisBatch: boolean }>;
}

const download = (blob: Blob, name: string): void => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

const groupBySubject = (rows: readonly CheckedRow[]): Map<string, CheckedRow[]> => {
  const groups = new Map<string, CheckedRow[]>();
  for (const row of rows) groups.set(row.draft?.subject ?? '', [...(groups.get(row.draft?.subject ?? '') ?? []), row]);
  return groups;
};

export function Upload({ api, topics: loadTopics, userId, subjects, onOpenMine, saveAs = download }: UploadProps): JSX.Element {
  const [topics, setTopics] = useState<readonly Topic[]>([]);
  const [topicsFailed, setTopicsFailed] = useState(false);
  const [source, setSource] = useState<Source | null>(null);
  const [licenceReference, setLicenceReference] = useState('');
  const [credit, setCredit] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [chosenExam, setChosenExam] = useState('');
  const [opened, setOpened] = useState<Opened | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'choose' });
  const [problem, setProblem] = useState<string | null>(null);
  const [chosenTopics, setChosenTopics] = useState<ReadonlyMap<string, Topic>>(new Map());
  const [addAnyway, setAddAnyway] = useState<ReadonlySet<number>>(new Set());
  const [said, setSaid] = useState<Said>({ refused: new Map(), held: new Map() });
  const batch = useRef<string>('');
  const sourceName = useId();
  const fileId = useId();

  useEffect(() => {
    let current = true;
    loadTopics().then(
      (found) => current && setTopics(found),
      () => current && setTopicsFailed(true),
    );
    return () => {
      current = false;
    };
  }, [loadTopics]);

  // the exam is chosen once for the whole file, as the syllabi share names; it is not guessed unless there is only one
  const exams = [...new Set(topics.map((topic) => topic.exam))].sort();
  const exam = exams.length === 1 ? (exams[0] as string) : chosenExam;
  const declaration: Declaration | null = source === null ? null : { source, licenceReference, credit };
  const declared = source !== null && (source === 'own' || licenceReference.trim().length > 0) && exam !== '';

  const file = useMemo(() => (opened === null ? null : checkFile(opened.rows, opened.dates, topics, declaration, subjects, chosenTopics, exam)), [opened, topics, exam, source, licenceReference, credit, subjects, chosenTopics]); // eslint-disable-line react-hooks/exhaustive-deps

  /** How each row stands: good, or what is wrong, or left out because it is a copy of one already held. */
  const standing = (row: CheckedRow): { readonly state: 'good' | 'bad' | 'left-out'; readonly why: readonly { readonly column: string; readonly text: string }[]; readonly note: string | null } => {
    const refused = said.refused.get(row.rowNumber);
    if (row.problems.length > 0) return { state: 'bad', why: row.problems, note: null };
    if (refused !== undefined) return { state: 'bad', why: [{ column: 'Question', text: refused }], note: null };
    if (addAnyway.has(row.rowNumber)) return { state: 'good', why: [], note: null };
    if (row.repeatsRow !== null) return { state: 'left-out', why: [], note: `Row ${row.repeatsRow} of this file is the same question.` };
    const held = said.held.get(row.rowNumber);
    if (held !== undefined) return { state: 'left-out', why: [], note: held.inThisBatch ? 'This file has already been added: this one is among them.' : 'The bank already has this question.' };
    return { state: 'good', why: [], note: null };
  };

  const open = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const chosen = event.target.files?.[0];
    if (chosen === undefined) return;
    setProblem(null);
    setPhase({ kind: 'reading' });
    setChosenTopics(new Map());
    setAddAnyway(new Set());
    setSaid({ refused: new Map(), held: new Map() });
    try {
      const bytes = await bytesOfFile(chosen);
      const read = await readUpload(chosen.name, bytes);
      const headingRow = read.rows[headingRowOf(read.rows)] ?? [];
      setOpened({ name: chosen.name, bytes, headings: headingRow, rows: read.rows, dates: read.dates });
      setPhase({ kind: 'checked' });
    } catch (error) {
      setOpened(null);
      setPhase({ kind: 'choose' });
      setProblem(error instanceof UnreadableFile ? error.message : 'This file could not be read.');
    }
  };

  const goodRows = (file?.rows ?? []).filter((row) => standing(row).state === 'good');

  // the server is asked about the rows that read well, once the file is read: what it says of them is shown beside them before anything is kept
  const asking = useRef(0);
  useEffect(() => {
    if (opened === null || file === null || !declared || phase.kind !== 'checked') return;
    const turn = (asking.current += 1);
    const rows = file.rows.filter((row) => row.problems.length === 0 && row.draft !== null);
    void (async () => {
      const refused = new Map<number, string>();
      const held = new Map<number, { inThisBatch: boolean }>();
      try {
        for (const [subject, group] of groupBySubject(rows)) {
          const id = await batchIdOf(userId, subject, opened.bytes);
          // a piece at a time, as the rows are kept: the whole file in one request is more than the server takes
          for (let at = 0; at < group.length; at += CHUNK) {
            const verdict = await api.check({ batchId: id, source: opened.name, subject, rows: group.slice(at, at + CHUNK).map((row) => ({ rowNumber: row.rowNumber, draft: row.draft as NonNullable<CheckedRow['draft']>, addAnyway: false })) });
            for (const one of verdict.refused) refused.set(one.rowNumber, one.text);
            for (const one of verdict.alreadyInBank) held.set(one.rowNumber, { inThisBatch: one.inThisBatch });
          }
        }
      } catch (error) {
        if (turn === asking.current) setProblem(`${error instanceof Error ? error.message : 'The questions could not be checked.'} The rows below are checked on this page only until that works.`);
        return;
      }
      if (turn === asking.current) setSaid({ refused, held });
    })();
  }, [opened, file, declared, phase.kind, api, userId]);

  const keep = async (): Promise<void> => {
    if (opened === null || file === null) return;
    setProblem(null);
    const pending = goodRows;
    const groups = groupBySubject(pending);
    const total = { kept: [] as number[], refused: [] as Verdict['refused'][number][], alreadyInBank: [] as Verdict['alreadyInBank'][number][] };
    setPhase({ kind: 'keeping', progress: { done: 0, total: pending.length } });
    let finished = 0;
    for (const [subject, group] of groups) {
      const id = await batchIdOf(userId, subject, opened.bytes);
      batch.current = id;
      try {
        const verdict = await keepInChunks(api, { batchId: id, source: opened.name, subject, rows: group.map((row) => ({ rowNumber: row.rowNumber, draft: row.draft as NonNullable<CheckedRow['draft']>, addAnyway: addAnyway.has(row.rowNumber) })) }, (progress) => setPhase({ kind: 'keeping', progress: { done: finished + progress.done, total: pending.length } }));
        total.kept.push(...verdict.kept);
        total.refused.push(...verdict.refused);
        total.alreadyInBank.push(...verdict.alreadyInBank);
        finished += group.length;
      } catch (error) {
        const interrupted = error instanceof InterruptedUpload ? error : null;
        setPhase({ kind: 'interrupted', message: error instanceof Error ? error.message : 'The connection was lost.', sofar: { kept: [...total.kept, ...(interrupted?.sofar.kept ?? [])], refused: [...total.refused, ...(interrupted?.sofar.refused ?? [])], alreadyInBank: total.alreadyInBank } });
        return;
      }
    }
    setSaid((was) => ({ ...was, refused: new Map([...was.refused, ...total.refused.map((one) => [one.rowNumber, one.text] as const)]) }));
    setPhase({ kind: 'kept', verdict: total, batchId: batch.current });
  };

  const keptRows = phase.kind === 'kept' ? new Set(phase.verdict.kept) : phase.kind === 'interrupted' ? new Set(phase.sofar.kept) : new Set<number>();
  const toMend = (file?.rows ?? []).flatMap((row) => {
    const now = standing(row);
    if (now.state !== 'bad') return [];
    return [{ cells: row.cells, reason: now.why.map((one) => `${one.column}: ${one.text}`).join(' ') }];
  });

  const chooseTopic = (row: CheckedRow, topic: Topic): void => setChosenTopics((was) => new Map(was).set(topicKey(row.topicTyped), topic));
  const toggleAnyway = (row: CheckedRow): void =>
    setAddAnyway((was) => {
      const next = new Set(was);
      if (!next.delete(row.rowNumber)) next.add(row.rowNumber);
      return next;
    });

  const wait = phase.kind === 'keeping';
  return (
    <section aria-label="Upload questions" className="qb-studio-stack">
      <h2>Upload questions from a spreadsheet</h2>
      <p>One question on each row. Every one you add is a draft of yours, and goes through review like one you wrote here.</p>
      <p>
        <button type="button" disabled={exam === '' || topics.length === 0} aria-describedby={exam === '' ? `${sourceName}-template` : undefined} onClick={() => void templateFile(topics, subjects, exam).then((blob) => saveAs(blob, 'question-template.xlsx'))}>
          Download the template
        </button>
        {exam === '' ? (
          <span id={`${sourceName}-template`} className="qb-hint">
            {' '}
            Choose the exam first: the template's examples are in its syllabus.
          </span>
        ) : null}
      </p>
      {topicsFailed ? <p role="alert">The topics could not be loaded, so a file cannot be checked yet. Reload the page.</p> : null}

      {exams.length > 1 ? (
        <fieldset>
          <legend>Which exam are these questions for?</legend>
          {exams.map((one) => (
            <label key={one} className="qb-choice">
              <input type="radio" name={`${sourceName}-exam`} checked={exam === one} disabled={wait} onChange={() => (setChosenExam(one), setChosenTopics(new Map()))} />
              {one}
            </label>
          ))}
        </fieldset>
      ) : null}

      <fieldset aria-describedby={attempted && (source === null || exam === '') ? `${sourceName}-note` : undefined}>
        <legend>Whose are these questions?</legend>
        {(
          [
            ['own', 'My own work'],
            ['licensed', 'Licensed from someone else'],
          ] as const
        ).map(([value, label]) => (
          <label key={value} className="qb-choice">
            <input type="radio" name={sourceName} checked={source === value} disabled={wait} onChange={() => setSource(value)} />
            {label}
          </label>
        ))}
        {attempted && (source === null || exam === '') ? (
          <p id={`${sourceName}-note`} className="qb-note" role="note">
            {exam === '' ? 'Choose the exam and say whose these questions are before you choose the file.' : 'Say whose these questions are before you choose the file.'}
          </p>
        ) : null}
        {source === 'licensed' ? (
          <>
            <div className="qb-field">
              <label htmlFor={`${sourceName}-licence`}>The licence or permission that covers them</label>
              <input id={`${sourceName}-licence`} value={licenceReference} onChange={(event) => setLicenceReference(event.target.value)} />
            </div>
            <div className="qb-field">
              <label htmlFor={`${sourceName}-credit`}>Who to credit, if they ask to be</label>
              <input id={`${sourceName}-credit`} value={credit} onChange={(event) => setCredit(event.target.value)} />
            </div>
          </>
        ) : null}
      </fieldset>

      <div className="qb-field">
        <label htmlFor={fileId}>The spreadsheet (.xlsx or .csv)</label>
        <input
          id={fileId}
          type="file"
          accept=".xlsx,.csv,.tsv,.txt"
          disabled={wait}
          onClick={(event) => {
            if (!declared) {
              event.preventDefault();
              setAttempted(true);
            }
          }}
          onChange={(event) => void open(event)}
        />
      </div>
      {problem === null ? null : <p role="alert">{problem}</p>}
      {phase.kind === 'reading' ? <p role="status">Reading the file…</p> : null}

      {file !== null && file.problem !== null ? <p role="alert">{file.problem}</p> : null}

      {file !== null && file.problem === null && opened !== null ? (
        <section aria-label="What was made of each row" className="qb-studio-stack">
          <h3>{`${file.rows.length} rows in ${opened.name}`}</h3>
          <p role="status">{`${goodRows.length} can be added${toMend.length > 0 ? `, ${toMend.length} need mending` : ''}.`}</p>
          <ol className="qb-list">
            {file.rows.map((row) => {
              const now = standing(row);
              const kept = keptRows.has(row.rowNumber);
              const content = row.draft === null ? null : toItemContent(row.draft);
              return (
                <li key={row.rowNumber} className="qb-card" aria-label={`Row ${row.rowNumber}`}>
                  <h4>{`Row ${row.rowNumber}: ${kept ? 'added' : now.state === 'good' ? 'ready to add' : now.state === 'bad' ? 'needs mending' : 'left out'}`}</h4>
                  {now.state === 'bad' ? (
                    <>
                      <p className="qb-muted">{wordsOf(content === null ? undefined : (content.stem as never)) || 'No question written'}</p>
                      <ul>
                        {now.why.map((one) => (
                          <li key={`${one.column}-${one.text}`}>
                            <strong>{one.column}:</strong> {one.text}
                          </li>
                        ))}
                      </ul>
                      {row.suggestions.length > 0 ? (
                        <p>
                          {row.suggestions.length > 1 && row.problems.some((one) => /places in/u.test(one.text)) ? 'The places: ' : 'The nearest topics: '}
                          {row.suggestions.map((topic) => (
                            <button key={topic.conceptIdentityId} type="button" disabled={wait} onClick={() => chooseTopic(row, topic)}>
                              {`Use “${topic.path}” for every “${row.topicTyped}”`}
                            </button>
                          ))}
                        </p>
                      ) : null}
                    </>
                  ) : content === null ? null : (
                    <>
                      <AsAStudentSees version={{ stem: content.stem, responseSpec: content.responseSpec } as unknown as Version} label={`Row ${row.rowNumber} as a student will see it`} />
                      {now.note === null ? null : <p>{now.note}</p>}
                      {row.notes.length === 0 ? null : (
                        <ul>
                          {row.notes.map((one) => (
                            <li key={`${one.column}-${one.text}`}>
                              <strong>{one.column}:</strong> {one.text}
                            </li>
                          ))}
                        </ul>
                      )}
                      {now.state === 'left-out' || addAnyway.has(row.rowNumber) ? (
                        <label className="qb-choice">
                          <input type="checkbox" checked={addAnyway.has(row.rowNumber)} disabled={wait} onChange={() => toggleAnyway(row)} />
                          {`Add row ${row.rowNumber} anyway`}
                        </label>
                      ) : null}
                    </>
                  )}
                </li>
              );
            })}
          </ol>

          {phase.kind === 'keeping' ? (
            <p role="status">{`Adding… ${phase.progress.done} of ${phase.progress.total}`}</p>
          ) : phase.kind === 'interrupted' ? (
            <div role="alert" className="qb-card">
              <p>{`The connection was lost after ${phase.sofar.kept.length} were added. Nothing is lost: what was added stays, and the rest can be added now.`}</p>
              <button type="button" className="qb-button--main" onClick={() => void keep()}>
                {`Add the rest (${Math.max(0, goodRows.length - phase.sofar.kept.length)})`}
              </button>
            </div>
          ) : phase.kind === 'kept' ? (
            <div role="status" className="qb-card">
              <p>{`Added ${phase.verdict.kept.length}.${phase.verdict.refused.length > 0 ? ` ${phase.verdict.refused.length} could not be added.` : ''}`}</p>
              <button type="button" className="qb-button--main" onClick={() => onOpenMine(phase.batchId)}>
                See them in My questions
              </button>
            </div>
          ) : (
            <button type="button" className="qb-button--main" disabled={goodRows.length === 0 || !declared} onClick={() => void keep()}>
              {`Add the ${goodRows.length} good ones`}
            </button>
          )}
          {toMend.length > 0 ? (
            <button type="button" onClick={() => void mendFile(opened.headings, toMend).then((blob) => saveAs(blob, `rows-to-mend-${opened.name.replace(/\.[^.]+$/u, '')}.xlsx`))}>
              Download the rows to mend
            </button>
          ) : null}
        </section>
      ) : null}
    </section>
  );
}

