import { useCallback, useEffect, useId, useMemo, useRef, useState, type JSX } from 'react';
import { ContentRenderer, MINIMUM_DEVICE_PROFILE } from '@questionbank/content-renderer';
import { BodyEditor, NotationModeToggle } from '../authoring/BodyEditor.js';
import { useAutosave } from '../authoring/use-autosave.js';
import { emptyBody, toContentBody, type BodyDraft, type NotationMode } from '../authoring/body-draft.js';
import { STORAGE_PREFIX } from './remembered.js';
import { reasonWords, stateWords, type Comment } from './review-words.js';
import { SolutionDisagrees, type Topic, type WriteApi } from './write-api.js';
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
 * Write: one page, in the order a teacher thinks: subject, topic, the question, its options, the right one, why each wrong one is tempting, the worked solution, and where it came from.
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
  readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  readonly autosaveDelayMs?: number;
}

const ALL_SUBJECTS: ReadonlyArray<readonly [string, string]> = [
  ['physics', 'Physics'],
  ['chemistry', 'Chemistry'],
  ['mathematics', 'Mathematics'],
  ['biology', 'Biology'],
];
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
  | { readonly kind: 'sent' };

type Kept = 'nothing' | 'computer' | 'account';

export function Write(props: WriteProps): JSX.Element {
  const { api, userId, subjects, itemId, onOpenMine } = props;
  const storage = props.storage ?? window.localStorage;
  const offered = useMemo(() => (subjects.length === 0 ? ALL_SUBJECTS.map(([id]) => id) : subjects), [subjects]);
  const initial = useMemo(() => blankDraft(offered.length === 1 ? (offered[0] as string) : ''), [offered]);

  const [stage, setStage] = useState<Stage>({ kind: 'opening' });
  const [draft, setDraft] = useState<WriteDraft>(initial);
  const [topics, setTopics] = useState<readonly Topic[]>([]);
  const [topicsFailed, setTopicsFailed] = useState(false);
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState<NotationMode>('latex');
  const [attempted, setAttempted] = useState(false);
  const [kept, setKept] = useState<Kept>('nothing');
  const [problem, setProblem] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [comment, setComment] = useState<Comment | null>(null);
  const [busy, setBusy] = useState(false);
  const [disagreed, setDisagreed] = useState(false);
  const draftRef = useRef(draft);
  const idsRef = useRef<{ itemId: string | null; solutionId: string | null }>({ itemId: null, solutionId: null });
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const summaryRef = useRef<HTMLDivElement>(null);
  const searchId = useId();
  const typeName = useId();
  const sourceName = useId();

  const keyOf = (id: string | null): string => `${STORAGE_PREFIX}${userId}:${id ?? 'new'}`;
  const remember = (next: WriteDraft): void => {
    try {
      storage.setItem(keyOf(next.itemId), JSON.stringify(next));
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
          setDraft((current) => {
            const next = { ...current, itemId: result.itemId, solutionId: result.solutionId };
            draftRef.current = next;
            return next;
          });
          if (hadNoId) storage.removeItem(keyOf(null));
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
    [api, offered.length, storage, userId],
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
      let base: WriteDraft = initial;
      if (itemId !== null) {
        try {
          const opened = await api.open(itemId);
          if (!current) return;
          const lastState = opened.item.lifecycleState;
          const made = draftFromServer(opened.item, opened.solution);
          if (made.kind === 'unsupported') return setStage({ kind: 'unsupported' });
          base = { ...made.draft, subject: made.draft.subject || (offered.length === 1 ? (offered[0] as string) : '') };
          idsRef.current = { itemId: base.itemId, solutionId: base.solutionId };
          if (!EDITABLE.includes(lastState)) return setStage({ kind: 'locked', state: lastState });
          const mine = await api.mine(userId).catch(() => []);
          const entry = mine.find((one) => one.question.itemId === itemId);
          if (entry?.latestComment !== undefined && lastState === 'changes_requested') setComment(entry.latestComment);
        } catch (error) {
          if (current) setStage({ kind: 'failed', message: error instanceof Error ? error.message : 'The question could not be opened.' });
          return;
        }
      }
      // what was being typed and has not reached the account is newer than what the account holds
      const stored = storage.getItem(keyOf(itemId));
      if (stored !== null) {
        try {
          base = { ...(JSON.parse(stored) as WriteDraft), itemId: base.itemId, solutionId: base.solutionId };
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
  const describe = (fieldId: string): string | undefined => noteFor(fieldId);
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

  const topicChoices = topics.filter((topic) => (draft.subject === '' ? true : topic.subject === null || topic.subject === draft.subject)).filter((topic) => topic.path.toLowerCase().includes(search.trim().toLowerCase()));
  const picked = topics.find((topic) => topic.conceptIdentityId === draft.topicId);
  const locked = draft.itemId !== null;
  const setOption = (optionId: string, change: (option: OptionDraft) => OptionDraft): void => edit((current) => ({ ...current, options: current.options.map((option) => (option.optionId === optionId ? change(option) : option)) }));
  const setStep = (stepId: string, body: BodyDraft): void => edit((current) => ({ ...current, steps: current.steps.map((step) => (step.stepId === stepId ? { ...step, body } : step)) }));

  const note = (field: string): JSX.Element | null => {
    const text = noteFor(field);
    return text === undefined ? null : (
      <p id={`${field}-note`} className="qb-note" role="note">
        {text}
      </p>
    );
  };
  const noted = (field: string): { 'aria-describedby'?: string } => (noteFor(field) === undefined ? {} : { 'aria-describedby': `${field}-note` });

  const status =
    kept === 'account' ? 'Saved to your account.' : kept === 'computer' ? 'Kept on this computer. It is saved to your account once the question has a topic, options, a solution and a source.' : 'Nothing written yet.';

  return (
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

      {offered.length > 1 ? (
        <Field id={FIELDS.subject} label="Subject">
          <select id={FIELDS.subject} value={draft.subject} disabled={locked} {...noted(FIELDS.subject)} onChange={(event) => edit((current) => ({ ...current, subject: event.target.value, topicId: '' }))}>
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

      <section aria-labelledby="topic-heading">
        <h2 id="topic-heading">Topic</h2>
        <Field id={searchId} label="Search for the topic by name">
          <input id={searchId} type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
        </Field>
        <Field id={FIELDS.topic} label="Topic">
          <select id={FIELDS.topic} value={draft.topicId} {...noted(FIELDS.topic)} onChange={(event) => {
            const chosen = topics.find((topic) => topic.conceptIdentityId === event.target.value);
            edit((current) => ({ ...current, topicId: event.target.value, taxonomyVersionId: chosen?.taxonomyVersionId ?? '' }));
          }}>
            <option value="">{topicChoices.length === 0 ? 'No topic matches' : 'Choose a topic'}</option>
            {picked !== undefined && !topicChoices.includes(picked) ? <option value={picked.conceptIdentityId}>{picked.path}</option> : null}
            {topicChoices.map((topic) => (
              <option key={topic.conceptIdentityId} value={topic.conceptIdentityId}>
                {topic.path}
              </option>
            ))}
          </select>
          {note(FIELDS.topic)}
        </Field>
        <Field id="difficulty" label="How hard is it?">
          <select id="difficulty" value={draft.difficulty} onChange={(event) => edit((current) => ({ ...current, difficulty: event.target.value as WriteDraft['difficulty'] }))}>
            <option value="foundational">Foundational</option>
            <option value="moderate">Moderate</option>
            <option value="challenging">Challenging</option>
            <option value="advanced">Advanced</option>
          </select>
        </Field>
      </section>

      <section aria-labelledby="question-heading">
        <h2 id="question-heading">The question</h2>
        <NotationModeToggle mode={mode} onChange={setMode} name="write-notation" />
        <BodyEditor body={draft.stem} onChange={(stem) => edit((current) => ({ ...current, stem }))} idPrefix="stem" label="Question" notationMode={mode} describeError={describe} />
      </section>

      {draft.kind === 'SINGLE_CORRECT_MCQ' ? (
        <section aria-labelledby="options-heading">
          <h2 id="options-heading">The options</h2>
          <p className="qb-muted">Mark the right one, then say why each of the others would tempt a student.</p>
          <fieldset id={FIELDS.answer} {...noted(FIELDS.answer)}>
            <legend>Which option is right?</legend>
            {draft.options.map((option, index) => (
              <label key={option.optionId} className="qb-choice">
                <input type="radio" name="right-option" checked={draft.correctOptionId === option.optionId} onChange={() => edit((current) => ({ ...current, correctOptionId: option.optionId }))} />
                {`Option ${index + 1} is the right one`}
              </label>
            ))}
            {note(FIELDS.answer)}
          </fieldset>
          {draft.options.map((option, index) => (
            <div key={option.optionId} className="qb-card">
              <h3>{`Option ${index + 1}`}</h3>
              <BodyEditor body={option.body} onChange={(body) => setOption(option.optionId, (existing) => ({ ...existing, body }))} idPrefix={optionField(option.optionId)} label={`Option ${index + 1}`} notationMode={mode} describeError={describe} />
              {draft.correctOptionId === option.optionId ? null : (
                <Field id={`why-${option.optionId}`} label={`Why might a student choose option ${index + 1}?`}>
                  <textarea id={`why-${option.optionId}`} value={option.misconception} onChange={(event) => setOption(option.optionId, (existing) => ({ ...existing, misconception: event.target.value }))} />
                </Field>
              )}
            </div>
          ))}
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
            <BodyEditor body={step.body} onChange={(body) => setStep(step.stepId, body)} idPrefix={stepField(step.stepId)} label={`Step ${index + 1}`} notationMode={mode} describeError={describe} />
            {draft.steps.length > 1 ? (
              <button type="button" onClick={() => edit((current) => ({ ...current, steps: current.steps.filter((one) => one.stepId !== step.stepId) }))}>
                {`Remove step ${index + 1}`}
              </button>
            ) : null}
          </div>
        ))}
        <button type="button" onClick={() => edit((current) => ({ ...current, steps: [...current.steps, { stepId: nextStepId(), body: emptyBody() }] }))}>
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

      <section aria-labelledby="preview-heading">
        <h2 id="preview-heading">How a student will see it, on a phone</h2>
        <div className="qb-phone" role="region" aria-label="Preview at phone width">
          <ContentRenderer body={toContentBody(draft.stem)} surface={MINIMUM_DEVICE_PROFILE} />
          {draft.kind === 'SINGLE_CORRECT_MCQ' ? (
            <ol>
              {draft.options.map((option) => (
                <li key={option.optionId}>
                  <ContentRenderer body={toContentBody(option.body)} surface={MINIMUM_DEVICE_PROFILE} />
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      </section>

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
        {autosave.failed ? <p role="alert">The last change could not be saved to your account. It is kept on this computer; do not clear this browser’s data.</p> : null}
      </div>
    </form>
  );
}
