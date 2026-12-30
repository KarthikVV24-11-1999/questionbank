import type { AuthoringSolutionForQuestion } from '@questionbank/contracts/content-schemas';
import { useEffect, useId, useMemo, useRef, useState, type JSX } from 'react';
import { Answer, AsAStudentSees, answerWords, type Version } from '../questions/QuestionView.js';
import { wordsOf } from '../questions/words-of.js';
import type { Topic } from '../write/write-api.js';
import { TopicField } from '../questions/TopicField.js';
import { toItemContent, toSolutionContent, type Source } from '../write/write-model.js';
import { checkFile, headingRowOf, topicKey, type CheckedRow, type Declaration } from './check.js';
import { mendFile, templateFile } from './files.js';
import { bytesOfFile, readUpload, UnreadableFile } from './read-file.js';
import { batchIdOf, CHUNK, InterruptedUpload, keepInChunks, type Batch, type KeepProgress, type UploadApi, type Verdict } from './upload-api.js';

/**
 * Upload: a teacher's own questions, from a spreadsheet, as drafts (DEC-M8-47). The order is the order the work goes in: say whose the questions are, choose the file, read what was
 * made of every row **before anything is kept**, and then keep the good ones. A row that cannot be kept is said so in the words Write uses, beside the name of its column; the rows that
 * cannot be kept can be taken away as a spreadsheet to mend and upload again. Nothing here skips review: what is kept is a draft, and goes through the same review as one written by hand.
 *
 * The steps are numbered in that order, and the rows are one table, so that two hundred of them are read by scrolling a list and not a column of cards.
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
  const [onlyBad, setOnlyBad] = useState(false);
  const progress = useRef<HTMLDivElement>(null);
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
  const mine = topics.filter((topic) => topic.exam === exam && (topic.subject === null || subjects.includes(topic.subject)));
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

  const open = async (chosen: File | undefined): Promise<void> => {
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
      setOnlyBad(false);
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
  const counted = `${goodRows.length} can be added${toMend.length > 0 ? `, ${toMend.length} ${toMend.length === 1 ? 'needs' : 'need'} mending` : ''}.`;
  const addWords = goodRows.length === 1 ? 'Add the 1 good one' : `Add the ${goodRows.length} good ones`;
  const shownRows = (file?.rows ?? []).filter((row) => !onlyBad || standing(row).state === 'bad');
  const add = phase.kind === 'checked' && goodRows.length > 0 ? (
    <button type="button" className="qb-button--main" disabled={!declared} onClick={() => void keep()}>
      {addWords}
    </button>
  ) : null;

  // whichever button was pressed, what happens next is said in one place, and the reader is taken to it
  useEffect(() => {
    if (phase.kind === 'kept' || phase.kind === 'interrupted') progress.current?.focus();
  }, [phase.kind]);
  return (
    <section aria-label="Upload questions" className="qb-studio-stack">
      <p>One question on each row. Every one you add is a draft of yours, and goes through review like one you wrote here.</p>
      {topicsFailed ? <p role="alert">The topics could not be loaded, so a file cannot be checked yet. Reload the page.</p> : null}

      <section aria-labelledby={`${sourceName}-one`}>
        <h2 id={`${sourceName}-one`}>1. Choose the exam</h2>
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
        ) : (
          <p>{exam === '' ? 'Loading the exams…' : `These questions are for ${exam}.`}</p>
        )}
      </section>

      <section aria-labelledby={`${sourceName}-two`}>
        <h2 id={`${sourceName}-two`}>2. Get the template</h2>
        <p className="qb-muted">It has an example for each of your subjects, and a list of the topics. Delete the examples, or leave them: a row still marked as an example is not added.</p>
        <button type="button" disabled={exam === '' || topics.length === 0} aria-describedby={exam === '' ? `${sourceName}-template` : undefined} onClick={() => void templateFile(topics, subjects, exam).then((blob) => saveAs(blob, 'question-template.xlsx'))}>
          Download the template
        </button>
        {exam === '' ? (
          <span id={`${sourceName}-template`} className="qb-hint">
            {' '}
            Choose the exam first: the template's examples are in its syllabus.
          </span>
        ) : null}
      </section>

      <section aria-labelledby={`${sourceName}-three`} className="qb-studio-stack">
        <h2 id={`${sourceName}-three`}>3. Upload your file</h2>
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

        {/* the input is still there for the keyboard and a screen reader; what is seen is its label, which is also where a file is dropped */}
        <div>
          <input
            id={fileId}
            className="qb-visually-hidden qb-drop-input"
            type="file"
            accept=".xlsx,.csv,.tsv,.txt"
            disabled={wait}
            onClick={(event) => {
              if (!declared) {
                event.preventDefault();
                setAttempted(true);
              }
            }}
            onChange={(event) => void open(event.target.files?.[0])}
          />
          <label
            htmlFor={fileId}
            className="qb-drop"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              if (wait) return;
              if (!declared) return setAttempted(true);
              void open(event.dataTransfer.files[0]);
            }}
          >
            <span>Drop your spreadsheet here, or choose a file</span>
            <span className="qb-hint">An .xlsx or .csv file</span>
          </label>
        </div>
        {opened === null ? null : <p>{`Chosen: ${opened.name}`}</p>}
        {problem === null ? null : <p role="alert">{problem}</p>}
        {phase.kind === 'reading' ? <p role="status">Reading the file…</p> : null}
        {file !== null && file.problem !== null ? <p role="alert">{file.problem}</p> : null}
      </section>

      {file !== null && file.problem === null && opened !== null ? (
        <section aria-label="What was made of each row" className="qb-studio-stack">
          <h2>{`${file.rows.length} ${file.rows.length === 1 ? 'row' : 'rows'} in ${opened.name}`}</h2>
          <p role="status">{counted}</p>
          {file.examples > 0 ? <p>{file.examples === 1 ? '1 example row from the template was left out.' : `${file.examples} example rows from the template were left out.`}</p> : null}

          {phase.kind === 'keeping' ? (
            <p role="status">{`Adding… ${phase.progress.done} of ${phase.progress.total}`}</p>
          ) : phase.kind === 'interrupted' ? (
            <div ref={progress} tabIndex={-1} role="alert" className="qb-card">
              <p>{`The connection was lost after ${phase.sofar.kept.length} were added. Nothing is lost: what was added stays, and the rest can be added now.`}</p>
              <button type="button" className="qb-button--main" onClick={() => void keep()}>
                {`Add the rest (${Math.max(0, goodRows.length - phase.sofar.kept.length)})`}
              </button>
            </div>
          ) : phase.kind === 'kept' ? (
            <div ref={progress} tabIndex={-1} role="status" className="qb-card">
              <p>{`Added ${phase.verdict.kept.length}.${phase.verdict.refused.length > 0 ? ` ${phase.verdict.refused.length} could not be added.` : ''}`}</p>
              <button type="button" className="qb-button--main" onClick={() => onOpenMine(phase.batchId)}>
                See them in My questions
              </button>
            </div>
          ) : null}

          <div className="qb-actionbar">
            {add}
            {toMend.length > 0 ? (
              <button type="button" onClick={() => void mendFile(opened.headings, toMend).then((blob) => saveAs(blob, `rows-to-mend-${opened.name.replace(/\.[^.]+$/u, '')}.xlsx`))}>
                Download the rows to mend
              </button>
            ) : null}
            <div role="group" aria-label="Which rows to show">
              <button type="button" aria-pressed={!onlyBad} onClick={() => setOnlyBad(false)}>{`All rows (${file.rows.length})`}</button>
              <button type="button" aria-pressed={onlyBad} onClick={() => setOnlyBad(true)}>{`Needs mending (${toMend.length})`}</button>
            </div>
          </div>

          <table className="qb-table">
            <thead>
              <tr>
                <th scope="col">Row</th>
                <th scope="col">Question, with the right answer marked</th>
                <th scope="col">What happens to it</th>
              </tr>
            </thead>
            <tbody>
              {shownRows.map((row) => {
                const now = standing(row);
                const kept = keptRows.has(row.rowNumber);
                const content = row.draft === null ? null : toItemContent(row.draft);
                const version = content === null ? null : ({ stem: content.stem, responseSpec: content.responseSpec, itemType: content.responseSpec['itemType'] } as unknown as Version);
                // the solution is drawn only for a row that reads well: a broken one is named by its problem instead
                const solution = now.state === 'bad' || row.draft === null ? null : ({ content: toSolutionContent(row.draft) } as unknown as AuthoringSolutionForQuestion);
                return (
                  <tr key={row.rowNumber} aria-label={`Row ${row.rowNumber}`}>
                    <th scope="row">{row.rowNumber}</th>
                    <td>
                      {now.state === 'bad' || version === null ? (
                        <p>{wordsOf(content === null ? undefined : (content.stem as never)) || 'No question written'}</p>
                      ) : (
                        <>
                          <AsAStudentSees version={version} label={`Row ${row.rowNumber} as a student will see it`} marked={{ solution }} />
                          {row.draft?.kind === 'NUMERIC' ? <p>{`Right answer: ${answerWords(version)}`}</p> : null}
                          <details>
                            <summary>{`Solution of row ${row.rowNumber}`}</summary>
                            <Answer version={version} solution={solution} marked solutionOnly />
                          </details>
                        </>
                      )}
                    </td>
                    <td>
                      <p>
                        <strong>{kept ? 'Added' : now.state === 'good' ? 'Ready to add' : now.state === 'bad' ? 'Needs mending' : 'Left out'}</strong>
                      </p>
                      {now.state === 'bad' ? (
                        <>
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
                          {row.problems.some((one) => one.column === 'Topic') ? (
                            <TopicField label={`Another topic for row ${row.rowNumber}`} topics={mine} chosen={undefined} disabled={wait} onChoose={(topic) => topic !== null && chooseTopic(row, topic)} />
                          ) : null}
                        </>
                      ) : (
                        <>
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
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {onlyBad && shownRows.length === 0 ? <p>No row needs mending.</p> : null}
          {add === null ? null : <div className="qb-actionbar">{add}</div>}
        </section>
      ) : null}
    </section>
  );
}

