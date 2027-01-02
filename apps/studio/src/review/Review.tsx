import { useCallback, useEffect, useId, useRef, useState, type JSX } from 'react';
import { reasonsFor } from '@questionbank/contracts/review-taxonomy';
import { Checks } from '../generate/checks.js';
import { About, Answer, AsAStudentSees, useTopics } from '../questions/QuestionView.js';
import type { Topic } from '../write/write-api.js';
import { reasonWords } from '../write/review-words.js';
import { ClaimGone, type ReviewApi, type ToReview, type Waiting } from './review-api.js';

/**
 * Review: what is waiting is said before anything is pressed, one button takes the oldest across the reviewer's subjects, and after a decision the next one opens. Still one question
 * at a time, held for the reviewer on the server, so two people never judge the same one, nobody picks only the easy ones, and a closed tab and a return give the same question back.
 *
 * It is not built on the older review workspace: that one decides with keys and codes, can approve with edits (not allowed yet), shows findings by their identifiers and cannot show a
 * solution. What it knew of the claim and the decision is kept here, in `review-api.ts`; the reasons table is the one both read.
 */
export interface ReviewProps {
  readonly api: ReviewApi;
  readonly subjects: readonly string[];
  /** Reads the topics by name, so that the question's topic can be shown beside it. */
  readonly topics?: () => Promise<readonly Topic[]>;
  /** Told how many wait, each time it is read, so that the sidebar says the same number. */
  readonly onWaiting?: (total: number) => void;
  /** Present for a person who may publish: an approval then offers the way there. */
  readonly onPublish?: () => void;
}

const SUBJECTS: Readonly<Record<string, string>> = { physics: 'Physics', chemistry: 'Chemistry', mathematics: 'Mathematics', biology: 'Biology' };
const subjectName = (subject: string): string => SUBJECTS[subject] ?? subject;

type Outcome = 'approve' | 'request_changes' | 'reject';
const DONE: Readonly<Record<Outcome, string>> = {
  approve: 'Approved. It’s ready to publish.',
  request_changes: 'Sent back to the author with your reason and comment.',
  reject: 'Not accepted. The author has your reason and comment.',
};

/** The subjects to ask in turn: one already held, then the one whose question has waited longest. Without the counts, each in turn. */
function inOrder(among: readonly string[], counted: Waiting | null): readonly string[] {
  if (counted === null) return among;
  return counted.subjects
    .filter((one) => among.includes(one.subject) && one.waiting > 0)
    .sort((a, b) => Number(b.held) - Number(a.held) || (a.oldestSince ?? '').localeCompare(b.oldestSince ?? ''))
    .map((one) => one.subject);
}

export function Review({ api, subjects, topics: loadTopics, onWaiting, onPublish }: ReviewProps): JSX.Element {
  const topics = useTopics(loadTopics);
  const [counted, setCounted] = useState<Waiting | 'unread' | null>(null);
  const [only, setOnly] = useState<string | null>(null);
  const [item, setItem] = useState<ToReview | null>(null);
  const [skipped, setSkipped] = useState<readonly string[]>([]);
  const [said, setSaid] = useState<{ readonly words: string; readonly approved: boolean } | null>(null);
  const [allPassed, setAllPassed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const told = useRef(onWaiting);
  told.current = onWaiting;

  const count = useCallback(async (): Promise<Waiting | null> => {
    try {
      const found = await api.waiting();
      setCounted(found);
      told.current?.(found.total);
      return found;
    } catch {
      setCounted('unread');
      return null;
    }
  }, [api]);
  useEffect(() => {
    if (subjects.length > 0) void count();
  }, [count, subjects.length]);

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
      if (error instanceof ClaimGone) {
        setItem(null);
        setProblem(error.message);
        await count();
      } else setProblem(error instanceof Error ? error.message : 'That could not be done.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  /** Opens the next question, passing over those in `skip`; with none left, the front page says so. */
  const open = async (skip: readonly string[]): Promise<void> => {
    setAllPassed(false);
    const now = await count();
    const among = only === null ? subjects : [only];
    for (const subject of inOrder(among, now)) {
      const claim = await api.claim(subject, skip);
      if (claim !== null) return setItem(await api.read(claim));
    }
    setItem(null);
    const still = await count();
    if (skip.length > 0 && (still?.subjects ?? []).some((one) => among.includes(one.subject) && one.waiting > 0)) setAllPassed(true);
  };

  if (item !== null) {
    return (
      <section aria-label="Review" className="qb-studio-stack">
        {problem === null ? null : <p role="alert">{problem}</p>}
        <Said said={said} onPublish={onPublish} />
        <Deciding
          key={item.claim.assignmentId}
          item={item}
          topics={topics}
          busy={busy}
          onDecide={(decision) =>
            guarded(async () => {
              await api.decide(item, decision);
              setSaid({ words: DONE[decision.outcome], approved: decision.outcome === 'approve' });
              setItem(null);
              await open(skipped);
            })
          }
          onSkip={() =>
            guarded(async () => {
              await api.release(item.claim);
              const passed = [...skipped, item.claim.itemVersionId];
              setSkipped(passed);
              setSaid({ words: 'Skipped. Someone else can review it.', approved: false });
              setItem(null);
              await open(passed);
            })
          }
        />
      </section>
    );
  }

  const found = counted === null || counted === 'unread' ? null : counted;
  const withSome = (found?.subjects ?? []).filter((one) => one.waiting > 0);
  const nothing = found !== null && found.total === 0;
  const start = (skip: readonly string[]) => () => {
    setSaid(null);
    void guarded(() => open(skip));
  };

  return (
    <section aria-label="Review" className="qb-studio-stack">
      {problem === null ? null : <p role="alert">{problem}</p>}
      <Said said={said} onPublish={onPublish} />
      {counted === null ? <p role="status">Counting what is waiting…</p> : null}
      {nothing ? (
        <div className="qb-card">
          <p role="status">Nothing is waiting for you to review. New questions appear here when teachers send them.</p>
          <button type="button" disabled={busy} onClick={() => void count()}>
            Look again
          </button>
        </div>
      ) : counted === null ? null : (
        <div className="qb-card">
          {found === null ? (
            <p>How many are waiting could not be read.</p>
          ) : (
            <p role="status">
              {`${found.total} ${found.total === 1 ? 'question is' : 'questions are'} waiting for you`}
              {subjects.length > 1 ? `: ${withSome.map((one) => `${subjectName(one.subject)} ${one.waiting}`).join(', ')}` : ''}.
            </p>
          )}
          {subjects.length > 1 ? (
            <div role="group" aria-label="Which subjects" className="qb-inline">
              {[null, ...subjects].map((subject) => {
                const waiting = subject === null ? found?.total : (found?.subjects.find((one) => one.subject === subject)?.waiting ?? (found === null ? undefined : 0));
                return (
                  <button key={subject ?? 'all'} type="button" aria-pressed={only === subject} onClick={() => setOnly(subject)}>
                    {`${subject === null ? 'All my subjects' : subjectName(subject)}${waiting === undefined ? '' : ` (${waiting})`}`}
                  </button>
                );
              })}
            </div>
          ) : null}
          {allPassed ? (
            <>
              <p role="note">You have skipped everything waiting here.</p>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setSkipped([]);
                  start([])();
                }}
              >
                Look at them again
              </button>
            </>
          ) : null}
          <button type="button" className="qb-button--main" disabled={busy} onClick={start(skipped)}>
            Review the next question
          </button>
        </div>
      )}
    </section>
  );
}

function Said({ said, onPublish }: { readonly said: { readonly words: string; readonly approved: boolean } | null; readonly onPublish: (() => void) | undefined }): JSX.Element | null {
  if (said === null) return null;
  return (
    <div className="qb-inline">
      <p role="status">{said.words}</p>
      {said.approved && onPublish !== undefined ? (
        <button type="button" onClick={onPublish}>
          Go to Publish
        </button>
      ) : null}
    </div>
  );
}

/** How much longer the question is held, as a person would say it. */
function heldFor(leaseExpiresAt: string): string {
  const minutes = Math.ceil((new Date(leaseExpiresAt).getTime() - Date.now()) / 60_000);
  if (Number.isNaN(minutes)) return 'Held for you for a while.';
  if (minutes <= 0) return 'Your time on this question has run out.';
  if (minutes < 90) return `Held for you for the next ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `Held for you for the next ${hours} hours.` : `Held for you for the next ${Math.round(hours / 24)} days.`;
}

function Deciding({ item, topics, busy, onDecide, onSkip }: { readonly item: ToReview; readonly topics: readonly Topic[]; readonly busy: boolean; readonly onDecide: (decision: Parameters<ReviewApi['decide']>[1]) => Promise<void>; readonly onSkip: () => Promise<void> }): JSX.Element {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [copyOf, setCopyOf] = useState('');
  const [attempted, setAttempted] = useState(false);
  const name = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  // a question that opens by itself after a decision is where the keyboard is put, so that it is read from its start
  useEffect(() => heading.current?.focus(), []);
  const reasonId = useId();
  const commentId = useId();
  const reasons = outcome === null || outcome === 'approve' ? [] : reasonsFor(outcome).filter((one) => one.code !== 'DUPLICATE' || item.similar.length > 0);

  const missing: string[] = [];
  if (outcome !== null) {
    if (reason === '') missing.push('Choose the reason.');
    if (reason === 'DUPLICATE' && copyOf === '') missing.push('Say which question it is a copy of.');
    if (comment.trim().length === 0) missing.push('Write a comment for the author.');
  }

  const submit = (): void => {
    setAttempted(true);
    if (missing.length > 0 || outcome === null || outcome === 'approve') return;
    void onDecide({ outcome, reasonCode: reason, justification: comment.trim(), ...(reason === 'DUPLICATE' ? { duplicateOfItemId: copyOf } : {}) });
  };

  const choose = (value: 'request_changes' | 'reject') => () => {
    setOutcome(value);
    setReason('');
    setCopyOf('');
    setAttempted(false);
  };
  return (
    <div className="qb-review">
      <p className="qb-muted">{heldFor(item.claim.leaseExpiresAt)}</p>
      <h2 ref={heading} tabIndex={-1}>
        The question, with the right answer marked
      </h2>
      {item.writtenBy === undefined ? null : (
        <section aria-labelledby="qb-written-with" className="qb-card">
          <h3 id="qb-written-with">Written with AI</h3>
          <p className="qb-muted">A model wrote this and a Publisher chose to send it. The checks below are a machine’s, and can be wrong.</p>
          <Checks checks={item.writtenBy.checks} label="What the checks said" />
        </section>
      )}
      <About version={item.version} topics={topics} />
      <AsAStudentSees version={item.version} label="The question as a student sees it" marked={{ solution: item.solution }} />
      <Answer version={item.version} solution={item.solution} marked />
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
        <div role="group" aria-label="What do you decide?" className="qb-inline">
          <button type="button" className="qb-button--main" disabled={busy} onClick={() => void onDecide({ outcome: 'approve' })}>
            Approve
          </button>
          <button type="button" aria-pressed={outcome === 'request_changes'} onClick={choose('request_changes')}>
            Ask for changes
          </button>
          <button type="button" aria-pressed={outcome === 'reject'} onClick={choose('reject')}>
            Do not accept
          </button>
          <button type="button" disabled={busy} onClick={() => void onSkip()}>
            Skip this one
          </button>
        </div>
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
        {outcome === null || outcome === 'approve' ? null : (
          <div className="qb-actionbar">
            <button type="button" className="qb-button--main" disabled={busy} onClick={submit}>
              {outcome === 'request_changes' ? 'Send it back to the author' : 'Turn it down'}
            </button>
          </div>
        )}
      </form>
    </div>
  );
}
