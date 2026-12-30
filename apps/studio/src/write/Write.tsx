import { useCallback, useEffect, useId, useMemo, useRef, useState, type JSX } from 'react';
import { ContentRenderer, MINIMUM_DEVICE_PROFILE, type ContentBody } from '@questionbank/content-renderer';
import { parseQuestionText } from '@questionbank/question-text';
import { useAutosave } from '../authoring/use-autosave.js';
import { ActiveBox, WordsBox } from './WordsBox.js';
import { TopicField } from '../questions/TopicField.js';
import { DIFFICULTY_BANDS, DIFFICULTY_WORDS } from '../questions/difficulty.js';
import { STORAGE_PREFIX, copyHash, type Remembered } from './remembered.js';
import { reasonWords, stateWords, type Comment } from './review-words.js';
import { SolutionDisagrees, StaleSave, type Topic, type WriteApi } from './write-api.js';
import {
  DISAGREEMENT,
  FIELDS,
  OPTION_IDS,
  blankDraft,
  draftFromServer,
  nextStepId,
  optionField,
  solutionDisagrees,
  solutionSays,
  stepField,
  whatIsMissing,
  type Kind,
  type Missing,
  type OptionDraft,
  type Source,
  type StepDraft,
  type WriteDraft,
} from './write-model.js';

/**
 * Write: one page, in the order a teacher thinks: exam, topic (which says its subject), type and difficulty, the question, its options with the right one marked on it, why each wrong one is
 * tempting, the worked solution, and where it came from.
 *
 * **It keeps itself, in two places.** Whatever is typed is kept on this computer at once, so a closed tab loses nothing. Once the question has what the server needs to hold it (a topic, a
 * question, its options and answer, a solution and a source) it is kept in the account too, and mended in place from then on: a question that was sent back is the same question, never a new
 * one, so the reviewer's comment stays with it. If keeping it fails the page says so, and says that what was written is still here.
 *
 * Equations are previewed at the width of a phone, by the same renderer the student's page uses.
 */
export interface WriteProps {
  readonly api: WriteApi;
  readonly userId: string;
  /** The subjects this person writes in. Empty for a person with none, who may choose any: Content operations. */
  readonly subjects: readonly string[];
  /** The question to open, or `null` for a new one. */
  readonly itemId: string | null;
  readonly onOpenMine: () => void;
  /** Said once the account holds the question, so that the address can name it and a reload finds it. */
  readonly onKept?: (itemId: string) => void;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  readonly autosaveDelayMs?: number;
}

const ALL_SUBJECTS: ReadonlyArray<readonly [string, string]> = [
  ['physics', 'Physics'],
  ['chemistry', 'Chemistry'],
  ['mathematics', 'Mathematics'],
  ['biology', 'Biology'],
];
/** What a teacher is told above the question box: the whole of what is special about it. */
const HOW_TO_WRITE = 'Write the question as you would say it. Put an equation between dollar signs, like $v = at$; put it between double dollar signs to give it a line of its own. Write \\ce{H2O} inside them for a chemical formula, and \\$ for a dollar sign.';
const previewOf = (words: string, descriptions: WriteDraft['descriptions']) => parseQuestionText(words, descriptions) as ContentBody;

const subjectName = (subject: string): string => ALL_SUBJECTS.find(([id]) => id === subject)?.[1] ?? subject;

export { STORAGE_PREFIX };
const EDITABLE = ['draft', 'changes_requested', 'rejected'];

/** A labelled control, with the label a sibling and not a parent, so that its name is the words and not the words and its choices. */
function Field({ id, label, hint, children }: { readonly id: string; readonly label: string; readonly hint?: string; readonly children: JSX.Element | readonly (JSX.Element | null)[] }): JSX.Element {
  return (
    <div className="qb-field">
      <label htmlFor={id}>{label}</label>
      {hint === undefined ? null : <span className="qb-hint">{hint}</span>}
      {children}
    </div>
  );
}

type Stage =
  | { readonly kind: 'opening' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'locked'; readonly state: string }
  | { readonly kind: 'writing' }
  | { readonly kind: 'conflict'; readonly mine: WriteDraft; readonly theirs: WriteDraft }
  | { readonly kind: 'no-subject' }
  | { readonly kind: 'sent' };

type Kept = 'nothing' | 'computer' | 'account';

export function Write(props: WriteProps): JSX.Element {
  const { api, userId, subjects, itemId, onOpenMine, onKept } = props;
  const storage = props.storage ?? window.localStorage;
  const offered = subjects;
  const initial = useMemo(() => blankDraft(offered.length === 1 ? (offered[0] as string) : ''), [offered]);

  const [stage, setStage] = useState<Stage>({ kind: 'opening' });
  const [draft, setDraft] = useState<WriteDraft>(initial);
  const [topics, setTopics] = useState<readonly Topic[]>([]);
  const [topicsFailed, setTopicsFailed] = useState(false);
  const [activeBox, setActiveBox] = useState<string | null>(null);
  const boxes = useMemo(() => ({ active: activeBox, setActive: setActiveBox }), [activeBox]);
  const [chosenExam, setChosenExam] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [kept, setKept] = useState<Kept>('nothing');
  const [problem, setProblem] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [comment, setComment] = useState<Comment | null>(null);
  const [busy, setBusy] = useState(false);
  const [disagreed, setDisagreed] = useState(false);
  const draftRef = useRef(draft);
  const idsRef = useRef<{ itemId: string | null; solutionId: string | null }>({ itemId: null, solutionId: null });
  /** What the account held when this page last agreed with it. */
  const baseRef = useRef<string | null>(null);
  /** The question this page has itself put in the address, so that it does not mistake its own move for being sent somewhere else. */
  const ownAddress = useRef<string | null>(null);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const summaryRef = useRef<HTMLDivElement>(null);
  const typeName = useId();
  const sourceName = useId();

  const keyOf = (id: string | null): string => `${STORAGE_PREFIX}${userId}:${id ?? 'new'}`;
  const remember = (next: WriteDraft): void => {
    try {
      const entry: Remembered = { draft: next, base: baseRef.current };
      storage.setItem(keyOf(next.itemId), JSON.stringify(entry));
    } catch {
      // a full or blocked store loses only the copy on this computer; the account's copy is the one that counts
    }
  };

  /** Keeps what is on the page in the account, when it is whole enough to be held there, one save at a time so that the question is never written twice. */
  const persist = useCallback(
    (snapshot: WriteDraft): Promise<boolean> => {
      const run = async (): Promise<boolean> => {
        const withIds: WriteDraft = { ...snapshot, itemId: idsRef.current.itemId ?? snapshot.itemId, solutionId: idsRef.current.solutionId ?? snapshot.solutionId };
        if (whatIsMissing(withIds, offered.length).length > 0) {
          setKept('computer');
          return true;
        }
        try {
          const result = await api.keep(withIds);
          const hadNoId = idsRef.current.itemId === null && withIds.itemId === null;
          idsRef.current = { itemId: result.itemId, solutionId: result.solutionId };
          // The ids are put in the page's own copy now, not inside the state update: that runs when React next draws, and a key typed before then would be remembered under the name a new question has
          // and never taken away (the copy that came back as "picked up where you left off" on a blank page).
          draftRef.current = { ...draftRef.current, itemId: result.itemId, solutionId: result.solutionId };
          setDraft((current) => ({ ...current, itemId: result.itemId, solutionId: result.solutionId }));
          if (result.problem === null) baseRef.current = copyHash(withIds);
          if (hadNoId) {
            storage.removeItem(keyOf(null));
            ownAddress.current = result.itemId;
            onKept?.(result.itemId);
          }
          if (result.problem !== null) {
            setKept('computer');
            if (result.problem === DISAGREEMENT) setDisagreed(true);
            setProblem(`${result.problem} What you wrote is still kept on this computer.`);
            return false;
          }
          setDisagreed(false);
          setProblem(null);
          setKept('account');
          if (JSON.stringify(draftRef.current.stem) === JSON.stringify(snapshot.stem) && JSON.stringify({ ...draftRef.current, itemId: 0, solutionId: 0 }) === JSON.stringify({ ...snapshot, itemId: 0, solutionId: 0 })) storage.removeItem(keyOf(result.itemId));
          return true;
        } catch (error) {
          setKept('computer');
          if (error instanceof StaleSave && withIds.itemId !== null) {
            // saved somewhere else since this page read it: the account's copy is read again and the choice already offered at opening is offered now
            try {
              const opened = await api.open(withIds.itemId);
              const theirs = draftFromServer(opened.item, opened.solution);
              if (theirs.kind === 'editable') {
                remember(withIds);
                setStage({ kind: 'conflict', mine: withIds, theirs: { ...theirs.draft, subject: theirs.draft.subject || withIds.subject } });
                return false;
              }
            } catch {
              // fall through to the plain sentence
            }
          }
          setProblem(`${error instanceof Error ? error.message : 'The question could not be kept.'}`);
          return false;
        }
      };
      const next = chain.current.then(run, run);
      chain.current = next;
      return next;
    },
    // keyOf and remember close over stable props only
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api, offered.length, storage, userId, onKept],
  );

  const autosave = useAutosave<WriteDraft>({ delayMs: props.autosaveDelayMs ?? 800, initial, save: persist });

  const edit = (change: (current: WriteDraft) => WriteDraft): void => {
    const next = change(draftRef.current);
    draftRef.current = next;
    setDraft(next);
    remember(next);
    setKept((was) => (was === 'nothing' ? 'computer' : was));
    autosave.record(next);
  };

  // opening: the topics, and then either the question asked for, a copy that was being typed, or a blank page
  useEffect(() => {
    let current = true;
    api.topics().then(
      (found) => current && setTopics(found),
      () => current && setTopicsFailed(true),
    );
    const begin = async (): Promise<void> => {
      // the page's own move of the address to the question it has just kept is not a request to open it
      if (itemId !== null && itemId === ownAddress.current) return;
      ownAddress.current = null;
      if (subjects.length === 0) return setStage({ kind: 'no-subject' });
      idsRef.current = { itemId: null, solutionId: null };
      baseRef.current = null;
      setComment(null);
      setRestored(false);
      setAttempted(false);
      setProblem(null);
      setDisagreed(false);
      let base: WriteDraft = initial;
      let accountHash: string | null = null;
      if (itemId !== null) {
        try {
          const opened = await api.open(itemId);
          if (!current) return;
          const lastState = opened.item.lifecycleState;
          const made = draftFromServer(opened.item, opened.solution);
          if (made.kind === 'unsupported') return setStage({ kind: 'unsupported' });
          base = { ...made.draft, subject: made.draft.subject || (offered.length === 1 ? (offered[0] as string) : '') };
          idsRef.current = { itemId: base.itemId, solutionId: base.solutionId };
          accountHash = copyHash(base);
          baseRef.current = accountHash;
          if (!EDITABLE.includes(lastState)) return setStage({ kind: 'locked', state: lastState });
          const mine = await api.mine(userId).catch(() => []);
          const entry = mine.find((one) => one.question.itemId === itemId);
          if (entry?.latestComment !== undefined && (lastState === 'changes_requested' || lastState === 'rejected')) setComment(entry.latestComment);
        } catch (error) {
          if (current) setStage({ kind: 'failed', message: error instanceof Error ? error.message : 'The question could not be opened.' });
          return;
        }
      }
      // what was being typed and has not reached the account is newer than what the account holds, unless the account has moved on since
      const stored = storage.getItem(keyOf(itemId));
      if (stored !== null) {
        try {
          const copy = JSON.parse(stored) as Remembered;
          const mine: WriteDraft = { ...copy.draft, itemId: base.itemId, solutionId: base.solutionId };
          if (accountHash !== null && copyHash(mine) !== accountHash && copy.base !== accountHash) {
            if (current) setStage({ kind: 'conflict', mine, theirs: base });
            return;
          }
          base = mine;
          setRestored(true);
        } catch {
          storage.removeItem(keyOf(itemId));
        }
      }
      if (!current) return;
      draftRef.current = base;
      setDraft(base);
      setKept(base.itemId === null ? 'nothing' : 'account');
      setStage({ kind: 'writing' });
    };
    void begin();
    return () => {
      current = false;
    };
    // the page opens once for the question it was given
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, itemId]);

  const missing = useMemo(() => whatIsMissing(draft, offered.length), [draft, offered.length]);
  const noteFor = (field: string): string | undefined => (attempted ? missing.find((one) => one.field === field)?.text : undefined);
  const disagrees = solutionDisagrees(draft) || disagreed;

  const save = async (): Promise<void> => {
    setAttempted(true);
    setBusy(true);
    const ok = await persist(draftRef.current);
    setBusy(false);
    if (ok && missing.length > 0) summaryRef.current?.focus();
  };

  const send = async (): Promise<void> => {
    setAttempted(true);
    if (missing.length > 0) {
      summaryRef.current?.focus();
      return;
    }
    if (disagrees) {
      setDisagreed(true);
      return;
    }
    setBusy(true);
    setProblem(null);
    const kept = await persist(draftRef.current);
    const id = idsRef.current.itemId;
    if (!kept || id === null) {
      setBusy(false);
      return;
    }
    try {
      await api.send(id);
      storage.removeItem(keyOf(id));
      storage.removeItem(keyOf(null));
      setStage({ kind: 'sent' });
    } catch (error) {
      if (error instanceof SolutionDisagrees) setDisagreed(true);
      else setProblem(error instanceof Error ? error.message : 'The question could not be sent.');
    }
    setBusy(false);
  };

  useEffect(() => {
    if (attempted && missing.length > 0) summaryRef.current?.focus();
    // only when the first attempt is made
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempted]);

  if (stage.kind === 'opening') return <p role="status">Opening the question…</p>;
  if (stage.kind === 'failed') return <p role="alert">{stage.message}</p>;
  if (stage.kind === 'no-subject') return <p role="note">You have no subject yet. Ask an administrator to give you one, and then you can write questions.</p>;
  if (stage.kind === 'conflict') {
    const { mine, theirs } = stage;
    const choose = (chosen: WriteDraft, keepMine: boolean): void => {
      draftRef.current = chosen;
      setDraft(chosen);
      if (keepMine) {
        remember(chosen);
        autosave.record(chosen);
        setRestored(true);
      } else storage.removeItem(keyOf(chosen.itemId));
      setKept('account');
      setStage({ kind: 'writing' });
    };
    return (
      <div className="qb-card" role="alert">
        <h2>This question has changed since you last wrote here</h2>
        <p>It was saved to your account from somewhere else after the copy on this computer was made. Choose which one to carry on with. The other is thrown away.</p>
        <button type="button" onClick={() => choose(theirs, false)}>
          Use the one in my account
        </button>
        <button type="button" onClick={() => choose(mine, true)}>
          Use the copy on this computer
        </button>
      </div>
    );
  }
  if (stage.kind === 'unsupported') return <p role="note">This question has pictures, lists or tables that this page cannot edit yet. It can still be reviewed as it is.</p>;
  if (stage.kind === 'locked') {
    return (
      <div className="qb-card">
        <p>{`This question is “${stateWords(stage.state).toLowerCase()}” and cannot be changed now.`}</p>
        <button type="button" onClick={onOpenMine}>
          Back to my questions
        </button>
      </div>
    );
  }
  if (stage.kind === 'sent') {
    return (
      <div className="qb-card" role="status">
        <p>Sent. Your question is waiting for a reviewer. You can take it back from My questions until someone starts on it.</p>
        <button type="button" onClick={onOpenMine}>
          See my questions
        </button>
      </div>
    );
  }

  const picked = topics.find((topic) => topic.conceptIdentityId === draft.topicId);
  // the exam is the person's to choose, as the two syllabi share names; it is not guessed unless there is only one, and a question already given a topic is in that topic's exam
  const exams = [...new Set(topics.map((topic) => topic.exam))].sort();
  const exam = exams.length === 1 ? (exams[0] as string) : (picked?.exam ?? chosenExam);
  const locked = draft.itemId !== null;
  // the subject is the topic's, so every topic of the person's subjects is offered; a question the account already holds keeps its subject
  const topicChoices = topics
    .filter((topic) => topic.exam === exam)
    .filter((topic) => topic.subject === null || (locked && draft.subject !== '' ? topic.subject === draft.subject : offered.includes(topic.subject)));
  const chooseTopic = (topic: Topic | null): void =>
    edit((current) => ({
      ...current,
      topicId: topic?.conceptIdentityId ?? '',
      taxonomyVersionId: topic?.taxonomyVersionId ?? '',
      subject: locked ? current.subject : (topic?.subject ?? (offered.length === 1 ? (offered[0] as string) : '')),
    }));
  const setOption = (optionId: string, change: (option: OptionDraft) => OptionDraft): void => edit((current) => ({ ...current, options: current.options.map((option) => (option.optionId === optionId ? change(option) : option)) }));
  const setStep = (stepId: string, body: string): void => edit((current) => ({ ...current, steps: current.steps.map((step) => (step.stepId === stepId ? { ...step, body } : step)) }));

  const note = (field: string): JSX.Element | null => {
    const text = noteFor(field);
    return text === undefined ? null : (
      <p id={`${field}-note`} className="qb-note" role="note">
        {text}
      </p>
    );
  };
  const noted = (field: string): { 'aria-describedby'?: string } => (noteFor(field) === undefined ? {} : { 'aria-describedby': `${field}-note` });

  const describeEquation = (equationId: string, words: string): void => edit((current) => ({ ...current, descriptions: { ...current.descriptions, [equationId]: words } }));
  const status =
    autosave.failed
      ? 'Kept on this computer. It could not be saved to your account just now.'
      : kept === 'account'
        ? 'Saved to your account.'
        : kept === 'computer'
          ? missing.length === 0
            ? 'Kept on this computer. It is saved to your account in a moment.'
            : 'Kept on this computer. It is saved to your account once the question is complete.'
          : 'Nothing written yet.';

  return (
    <ActiveBox.Provider value={boxes}>
    <form className="qb-write qb-studio-stack" aria-label="Write a question" onSubmit={(event) => event.preventDefault()} noValidate>
      {comment === null ? null : (
        <section className="qb-card" aria-label="What the reviewer said">
          <h2>What the reviewer said</h2>
          {reasonWords(comment.reasonCode) === null ? null : <p>{reasonWords(comment.reasonCode)}</p>}
          {comment.justification === undefined ? null : <p>{comment.justification}</p>}
        </section>
      )}
      {restored ? <p role="note">Picked up where you left off: this is what you had typed.</p> : null}
      {problem === null ? null : <p role="alert">{problem}</p>}
      {topicsFailed ? <p role="alert">The topics could not be loaded, so a topic cannot be chosen yet. Reload the page to try again.</p> : null}

      {attempted && missing.length > 0 ? (
        <div ref={summaryRef} tabIndex={-1} role="alert" aria-labelledby="still-to-do" className="qb-card">
          <h2 id="still-to-do">Still to do</h2>
          <ul>
            {missing.map((one: Missing, index) => (
              <li key={`${one.field}-${index}`}>
                <a href={`#${one.field}`}>{one.text}</a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <section aria-labelledby="topic-heading">
        <h2 id="topic-heading">Topic</h2>
        {exams.length > 1 ? (
          <Field id="exam" label="Which exam is it for?">
            <select id="exam" value={exam} disabled={locked} onChange={(event) => (setChosenExam(event.target.value), edit((current) => ({ ...current, topicId: '', taxonomyVersionId: '' })))}>
              <option value="">Choose the exam</option>
              {exams.map((one) => (
                <option key={one} value={one}>
                  {one}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <TopicField
          id={FIELDS.topic}
          label="Topic"
          topics={topicChoices}
          chosen={picked}
          disabled={exam === ''}
          placeholder={exam === '' ? 'Choose the exam first' : 'Type part of a topic’s name'}
          describedBy={noteFor(FIELDS.topic) === undefined ? undefined : `${FIELDS.topic}-note`}
          onChoose={chooseTopic}
        />
        {note(FIELDS.topic)}
        {offered.length > 1 && picked !== undefined && picked.subject === null ? (
          <Field id={FIELDS.subject} label="Subject">
            <select id={FIELDS.subject} value={draft.subject} disabled={locked} {...noted(FIELDS.subject)} onChange={(event) => edit((current) => ({ ...current, subject: event.target.value }))}>
              <option value="">Choose a subject</option>
              {offered.map((subject) => (
                <option key={subject} value={subject}>
                  {subjectName(subject)}
                </option>
              ))}
            </select>
            {note(FIELDS.subject)}
          </Field>
        ) : null}
      </section>

      <fieldset>
        <legend>What kind of question is it?</legend>
        {(
          [
            ['SINGLE_CORRECT_MCQ', 'Four options, one of them right'],
            ['NUMERIC', 'The answer is a number'],
          ] as const
        ).map(([kind, label]) => (
          <label key={kind} className="qb-choice">
            <input type="radio" name={typeName} checked={draft.kind === kind} disabled={locked} onChange={() => edit((current) => ({ ...current, kind: kind as Kind }))} />
            {label}
          </label>
        ))}
      </fieldset>

      <Field id="difficulty" label="How hard is it?">
        <select id="difficulty" value={draft.difficulty} onChange={(event) => edit((current) => ({ ...current, difficulty: event.target.value as WriteDraft['difficulty'] }))}>
          {DIFFICULTY_BANDS.map((band) => (
            <option key={band} value={band}>
              {DIFFICULTY_WORDS[band]}
            </option>
          ))}
        </select>
      </Field>

      <section aria-labelledby="question-heading">
        <h2 id="question-heading">The question</h2>
        <p className="qb-muted">{HOW_TO_WRITE}</p>
        <WordsBox id={FIELDS.stem} label="Question" value={draft.stem} onChange={(stem) => edit((current) => ({ ...current, stem }))} descriptions={draft.descriptions} onDescribe={describeEquation} note={noteFor(FIELDS.stem)} rows={6} />
      </section>

      {draft.kind === 'SINGLE_CORRECT_MCQ' ? (
        <section aria-labelledby="options-heading">
          <h2 id="options-heading">The options</h2>
          <p className="qb-muted">Mark the right one, then say why each of the others would tempt a student.</p>
          <fieldset id={FIELDS.answer} {...noted(FIELDS.answer)}>
            <legend className="qb-visually-hidden">Which option is right?</legend>
            {note(FIELDS.answer)}
            {draft.options.map((option, index) => (
              <div key={option.optionId} className="qb-card">
                <div className="qb-option-head">
                  <h3>{`Option ${index + 1}`}</h3>
                  <label className="qb-choice">
                    <input type="radio" name="right-option" checked={draft.correctOptionId === option.optionId} onChange={() => edit((current) => ({ ...current, correctOptionId: option.optionId }))} />
                    Right answer<span className="qb-visually-hidden">{`: option ${index + 1}`}</span>
                  </label>
                </div>
                <WordsBox id={optionField(option.optionId)} label={`Option ${index + 1}`} value={option.body} onChange={(body) => setOption(option.optionId, (existing) => ({ ...existing, body }))} descriptions={draft.descriptions} onDescribe={describeEquation} note={noteFor(optionField(option.optionId))} rows={2} />
                {draft.correctOptionId === option.optionId ? null : (
                  <WordsBox id={`why-${option.optionId}`} label={`Why might a student choose option ${index + 1}?`} value={option.misconception} onChange={(misconception) => setOption(option.optionId, (existing) => ({ ...existing, misconception }))} descriptions={draft.descriptions} onDescribe={describeEquation} rows={2} />
                )}
              </div>
            ))}
          </fieldset>
        </section>
      ) : (
        <section aria-labelledby="number-heading">
          <h2 id="number-heading">The answer</h2>
          <Field id={FIELDS.numeric} label="The right answer, as a number">
            <input id={FIELDS.numeric} inputMode="decimal" value={draft.expectedValue} {...noted(FIELDS.numeric)} onChange={(event) => edit((current) => ({ ...current, expectedValue: event.target.value }))} />
            {note(FIELDS.numeric)}
          </Field>
          <Field id="tolerance" label="How far off may a student be?" hint="Leave empty to accept only that number.">
            <input id="tolerance" inputMode="decimal" value={draft.tolerance} {...noted('tolerance')} onChange={(event) => edit((current) => ({ ...current, tolerance: event.target.value }))} />
            {note('tolerance')}
          </Field>
          <Field id="unit" label="Unit, if there is one">
            <input id="unit" value={draft.unit} onChange={(event) => edit((current) => ({ ...current, unit: event.target.value }))} />
          </Field>
        </section>
      )}

      <section aria-labelledby="solution-heading">
        <h2 id="solution-heading">The worked solution</h2>
        {draft.steps.map((step: StepDraft, index) => (
          <div key={step.stepId} className="qb-card">
            <h3>{`Step ${index + 1}`}</h3>
            <WordsBox id={stepField(step.stepId)} label={`Step ${index + 1}`} value={step.body} onChange={(body) => setStep(step.stepId, body)} descriptions={draft.descriptions} onDescribe={describeEquation} note={noteFor(stepField(step.stepId))} rows={3} />
            {draft.steps.length > 1 ? (
              <button type="button" onClick={() => edit((current) => ({ ...current, steps: current.steps.filter((one) => one.stepId !== step.stepId) }))}>
                {`Remove step ${index + 1}`}
              </button>
            ) : null}
          </div>
        ))}
        <button type="button" onClick={() => edit((current) => ({ ...current, steps: [...current.steps, { stepId: nextStepId(), body: '' }] }))}>
          Add a step
        </button>
        {draft.kind === 'SINGLE_CORRECT_MCQ' ? (
          <Field id="solution-answer" label="The solution says the answer is">
            <select id="solution-answer" value={solutionSays(draft)} {...(disagrees ? { 'aria-describedby': 'solution-disagrees' } : {})} onChange={(event) => edit((current) => ({ ...current, solutionAnswer: event.target.value === (current.correctOptionId ?? '') ? null : event.target.value }))}>
              <option value="">Choose an option</option>
              {OPTION_IDS.map((optionId, index) => (
                <option key={optionId} value={optionId}>{`Option ${index + 1}`}</option>
              ))}
            </select>
          </Field>
        ) : (
          <Field id="solution-answer" label="The solution says the answer is">
            <input id="solution-answer" inputMode="decimal" value={solutionSays(draft)} {...(disagrees ? { 'aria-describedby': 'solution-disagrees' } : {})} onChange={(event) => edit((current) => ({ ...current, solutionAnswer: event.target.value.trim() === current.expectedValue.trim() ? null : event.target.value }))} />
          </Field>
        )}
        {disagrees ? (
          <p id="solution-disagrees" role="alert" className="qb-note">
            {DISAGREEMENT}
          </p>
        ) : null}
      </section>

      <fieldset id={FIELDS.source} {...noted(FIELDS.source)}>
        <legend>Where did the question come from?</legend>
        {(
          [
            ['own', 'My own work'],
            ['licensed', 'Licensed from someone else'],
          ] as const
        ).map(([source, label]) => (
          <label key={source} className="qb-choice">
            <input type="radio" name={sourceName} checked={draft.source === source} onChange={() => edit((current) => ({ ...current, source: source as Source }))} />
            {label}
          </label>
        ))}
        {note(FIELDS.source)}
        {draft.source === 'licensed' ? (
          <>
            <Field id={FIELDS.licence} label="The licence or permission that covers it">
              <input id={FIELDS.licence} value={draft.licenceReference} {...noted(FIELDS.licence)} onChange={(event) => edit((current) => ({ ...current, licenceReference: event.target.value }))} />
              {note(FIELDS.licence)}
            </Field>
            <Field id="credit" label="Who to credit, if they ask to be">
              <input id="credit" value={draft.credit} onChange={(event) => edit((current) => ({ ...current, credit: event.target.value }))} />
            </Field>
          </>
        ) : null}
      </fieldset>

      <aside aria-labelledby="preview-heading" className="qb-write-aside">
        <h2 id="preview-heading">How a student will see it</h2>
        <div className="qb-phone" role="region" aria-label="Preview at phone width">
          <ContentRenderer body={previewOf(draft.stem, draft.descriptions)} surface={MINIMUM_DEVICE_PROFILE} />
          {draft.kind === 'SINGLE_CORRECT_MCQ' ? (
            <ol>
              {draft.options.map((option) => (
                <li key={option.optionId}>
                  <ContentRenderer body={previewOf(option.body, draft.descriptions)} surface={MINIMUM_DEVICE_PROFILE} />
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      </aside>

      <div className="qb-actionbar">
        <button type="button" disabled={busy} onClick={() => void save()}>
          Save
        </button>
        <button type="button" className="qb-button--main" disabled={busy} onClick={() => void send()}>
          Send for review
        </button>
        <p role="status" className="qb-muted">
          {status}
        </p>
      </div>
    </form>
    </ActiveBox.Provider>
  );
}
