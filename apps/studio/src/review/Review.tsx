import { useId, useRef, useState, type JSX } from 'react';
import { reasonsFor } from '@questionbank/contracts/review-taxonomy';
import { About, Answer, AsAStudentSees, useTopics } from '../questions/QuestionView.js';
import type { Topic } from '../write/write-api.js';
import { reasonWords } from '../write/review-words.js';
import { ClaimGone, type Claim, type ReviewApi, type ToReview } from './review-api.js';

/**
 * Review: one button, and then one question at a time, the way a student sees it with everything a decision needs beside it. The question is held for the reviewer on the server, so a
 * closed tab and a return give the same question back. Three decisions, and the two that are not approval need a reason in plain words and a comment for the author.
 *
 * It is not built on the older review workspace: that one decides with keys and codes, can approve with edits (not allowed yet), shows findings by their identifiers and cannot show a
 * solution. What it knew of the claim and the decision is kept here, in `review-api.ts`; the reasons table is the one both read.
 */
export interface ReviewProps {
  readonly api: ReviewApi;
  readonly subjects: readonly string[];
  /** Reads the topics by name, so that the question's topic can be shown beside it. */
  readonly topics?: () => Promise<readonly Topic[]>;
}

const SUBJECTS: Readonly<Record<string, string>> = { physics: 'Physics', chemistry: 'Chemistry', mathematics: 'Mathematics', biology: 'Biology' };
const subjectName = (subject: string): string => SUBJECTS[subject] ?? subject;

type Stage =
  | { readonly kind: 'start' }
  | { readonly kind: 'asking' }
  | { readonly kind: 'nothing'; readonly subject: string }
  | { readonly kind: 'reviewing'; readonly item: ToReview }
  | { readonly kind: 'decided'; readonly said: string }
  | { readonly kind: 'gone'; readonly said: string };

type Outcome = 'approve' | 'request_changes' | 'reject';
const OUTCOMES: ReadonlyArray<readonly [Outcome, string]> = [
  ['approve', 'Approve it'],
  ['request_changes', 'Ask the author for changes'],
  ['reject', 'Do not accept it'],
];
const DONE: Readonly<Record<Outcome, string>> = {
  approve: 'Approved. Content operations can publish it now.',
  request_changes: 'Sent back to the author with your reason and comment.',
  reject: 'Not accepted. The author has your reason and comment.',
};

export function Review({ api, subjects, topics: loadTopics }: ReviewProps): JSX.Element {
  const topics = useTopics(loadTopics);
  const [stage, setStage] = useState<Stage>({ kind: 'start' });
  const [subject, setSubject] = useState(subjects.length === 1 ? (subjects[0] as string) : '');
  const [chosen, setChosen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const subjectId = useId();

  if (subjects.length === 0) return <p role="note">You have no subject yet. Ask an administrator to give you one, and then you can review questions.</p>;

  const guarded = async (work: () => Promise<void>): Promise<void> => {
    // a second press while the first is still being answered would ask the server twice
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      if (error instanceof ClaimGone) setStage({ kind: 'gone', said: error.message });
      else setProblem(error instanceof Error ? error.message : 'That could not be done.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const next = async (): Promise<void> => {
    if (subject === '') {
      setChosen(true);
      return;
    }
    setStage({ kind: 'asking' });
    await guarded(async () => {
      const claim: Claim | null = await api.claim(subject);
      if (claim === null) return setStage({ kind: 'nothing', subject });
      setStage({ kind: 'reviewing', item: await api.read(claim) });
    });
    setStage((now) => (now.kind === 'asking' ? { kind: 'start' } : now));
  };

  const start = (
    <div className="qb-card">
      {subjects.length > 1 ? (
        <div className="qb-field">
          <label htmlFor={subjectId}>Which subject?</label>
          <select id={subjectId} value={subject} aria-describedby={chosen && subject === '' ? `${subjectId}-note` : undefined} onChange={(event) => setSubject(event.target.value)}>
            <option value="">Choose a subject</option>
            {subjects.map((one) => (
              <option key={one} value={one}>
                {subjectName(one)}
              </option>
            ))}
          </select>
          {chosen && subject === '' ? (
            <p id={`${subjectId}-note`} className="qb-note" role="note">
              Choose the subject first.
            </p>
          ) : null}
        </div>
      ) : null}
      <button type="button" className="qb-button--main" disabled={busy} onClick={() => void next()}>
        Review the next question
      </button>
    </div>
  );

  return (
    <section aria-label="Review" className="qb-studio-stack">
      {problem === null ? null : <p role="alert">{problem}</p>}
      {stage.kind === 'start' || stage.kind === 'asking' ? start : null}
      {stage.kind === 'asking' ? <p role="status">Looking for a question…</p> : null}
      {stage.kind === 'nothing' ? (
        <>
          <p role="status">{`Nothing is waiting for review in ${subjectName(stage.subject).toLowerCase()} right now.`}</p>
          {start}
        </>
      ) : null}
      {stage.kind === 'gone' ? (
        <>
          <p role="alert">{stage.said}</p>
          {start}
        </>
      ) : null}
      {stage.kind === 'decided' ? (
        <>
          <p role="status">{stage.said}</p>
          {start}
        </>
      ) : null}
      {stage.kind === 'reviewing' ? (
        <Deciding
          key={stage.item.claim.assignmentId}
          item={stage.item}
          topics={topics}
          busy={busy}
          onDecide={(decision) =>
            guarded(async () => {
              await api.decide(stage.item, decision);
              setStage({ kind: 'decided', said: DONE[decision.outcome] });
            })
          }
          onGiveBack={() =>
            guarded(async () => {
              await api.release(stage.item.claim);
              setStage({ kind: 'decided', said: 'Given back. Someone else can review it now.' });
            })
          }
        />
      ) : null}
    </section>
  );
}

function Deciding({ item, topics, busy, onDecide, onGiveBack }: { readonly item: ToReview; readonly topics: readonly Topic[]; readonly busy: boolean; readonly onDecide: (decision: Parameters<ReviewApi['decide']>[1]) => Promise<void>; readonly onGiveBack: () => Promise<void> }): JSX.Element {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [copyOf, setCopyOf] = useState('');
  const [attempted, setAttempted] = useState(false);
  const name = useId();
  const reasonId = useId();
  const commentId = useId();
  const reasons = outcome === null || outcome === 'approve' ? [] : reasonsFor(outcome).filter((one) => one.code !== 'DUPLICATE' || item.similar.length > 0);

  const missing: string[] = [];
  if (outcome === null) missing.push('Choose what to do with the question.');
  else if (outcome !== 'approve') {
    if (reason === '') missing.push('Choose the reason.');
    if (reason === 'DUPLICATE' && copyOf === '') missing.push('Say which question it is a copy of.');
    if (comment.trim().length === 0) missing.push('Write a comment for the author.');
  }

  const submit = (): void => {
    setAttempted(true);
    if (missing.length > 0 || outcome === null) return;
    void onDecide(outcome === 'approve' ? { outcome } : { outcome, reasonCode: reason, justification: comment.trim(), ...(reason === 'DUPLICATE' ? { duplicateOfItemId: copyOf } : {}) });
  };

  const leaseEnds = new Date(item.claim.leaseExpiresAt);
  return (
    <div className="qb-review">
      <p className="qb-muted">{`This question is yours to decide until ${Number.isNaN(leaseEnds.getTime()) ? 'your time runs out' : leaseEnds.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.`}</p>
      <h2>The question, as a student sees it</h2>
      <About version={item.version} topics={topics} />
      <AsAStudentSees version={item.version} label="The question as a student sees it" />
      <Answer version={item.version} solution={item.solution} />
      <section aria-labelledby="qb-similar">
        <h3 id="qb-similar">Questions that may be the same</h3>
        {item.similar.length === 0 ? (
          <p>None found.</p>
        ) : (
          <ul className="qb-list">
            {item.similar.map((one, index) => (
              <li key={one.itemId} className="qb-card">
                <p>
                  <strong>{`Possible copy ${index + 1}`}</strong>
                </p>
                {one.version === null ? <p>You cannot read this one, but the checker thinks it is very like the question above.</p> : <AsAStudentSees version={one.version} label={`Possible copy ${index + 1}, as a student sees it`} />}
              </li>
            ))}
          </ul>
        )}
      </section>

      <form className="qb-card qb-write" aria-label="Your decision" onSubmit={(event) => event.preventDefault()} noValidate>
        <fieldset>
          <legend>What do you decide?</legend>
          {OUTCOMES.map(([value, label]) => (
            <label key={value} className="qb-choice">
              <input
                type="radio"
                name={name}
                checked={outcome === value}
                onChange={() => {
                  setOutcome(value);
                  setReason('');
                  setCopyOf('');
                }}
              />
              {label}
            </label>
          ))}
        </fieldset>
        {outcome === null || outcome === 'approve' ? null : (
          <>
            <div className="qb-field">
              <label htmlFor={reasonId}>Why?</label>
              <select id={reasonId} value={reason} onChange={(event) => setReason(event.target.value)}>
                <option value="">Choose the reason</option>
                {reasons.map((one) => (
                  <option key={one.code} value={one.code}>
                    {reasonWords(one.code)}
                  </option>
                ))}
              </select>
            </div>
            {reason !== 'DUPLICATE' ? null : (
              <fieldset>
                <legend>Which question is it a copy of?</legend>
                {item.similar.map((one, index) => (
                  <label key={one.itemId} className="qb-choice">
                    <input type="radio" name={`${name}-copy`} checked={copyOf === one.itemId} onChange={() => setCopyOf(one.itemId)} />
                    {`Possible copy ${index + 1}`}
                  </label>
                ))}
              </fieldset>
            )}
            <div className="qb-field">
              <label htmlFor={commentId}>Your comment for the author</label>
              <textarea id={commentId} value={comment} onChange={(event) => setComment(event.target.value)} />
            </div>
          </>
        )}
        {attempted && missing.length > 0 ? (
          <div role="alert" className="qb-note">
            <ul>
              {missing.map((one) => (
                <li key={one}>{one}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="qb-actionbar">
          <button type="button" className="qb-button--main" disabled={busy} onClick={submit}>
            {outcome === 'approve' ? 'Approve' : outcome === 'request_changes' ? 'Send back to the author' : outcome === 'reject' ? 'Do not accept' : 'Decide'}
          </button>
          <button type="button" disabled={busy} onClick={() => void onGiveBack()}>
            Give it back
          </button>
        </div>
      </form>
    </div>
  );
}
