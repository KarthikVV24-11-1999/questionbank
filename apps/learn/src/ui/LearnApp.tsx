import { useEffect, useState, type JSX } from 'react';
import type { SlotCheckDto } from '../api/schemas.js';
import type { AttemptSession } from '../session/attempt-session.js';
import type { Paper, SittableSlot } from '../package/types.js';
import { Palette } from './Palette.js';
import type { PracticeLinks } from './practice-links.js';
import { QuestionPane } from './QuestionPane.js';
import { PracticeResult } from './PracticeResult.js';
import { ResultPane } from './ResultPane.js';
import { SyncIndicator } from './SyncIndicator.js';
import { TimerBadge } from './TimerBadge.js';
import { PRACTICE_RUN_SIZE } from '../practice/start-practice.js';
import { useSession } from './use-session.js';
import { AfterCheck } from './AfterCheck.js';
import { useAction, useRemote } from './use-remote.js';
import type { RunKind } from '../bootstrap.js';

/**
 * The sitting (ASSESSMENT-ENGINE §7): chrome-less. There is no site navigation and no link out — the only way off this screen is to submit.
 *
 * **It holds no attempt state.** Everything it shows comes from `useSession`'s snapshot, which is derived from the engine's values; every
 * choice goes to the session, which gives it to the engine. Local state in this tree is limited to things that are not the attempt (the
 * confirmation dialog), and a rule fails the build on a component that keeps an answer, a log, a timer or a sync flag of its own.
 */
export interface LearnAppProps {
  readonly session: AttemptSession;
  readonly form: Paper;
  /** Where a practice run is put down: given, the screen offers the way off it and back (a paper has none, and the only way off it is to submit). */
  readonly leaveHref?: string;
  /** Given for a practice run, whose questions are checked one at a time and which can be added to; a paper has none of it, and its screen is the same with or without this file's practice parts. */
  readonly practice?: PracticeLinks;
  /** What the practice run was asked to be. The starting check (`breadth`) tells nothing until it ends. */
  readonly run?: RunKind;
  /** Called on a timer by the host to say time has passed; the app only asks for it. */
  readonly onPump?: () => void;
}

export function LearnApp({ session, form, leaveHref, practice, run }: LearnAppProps): JSX.Element {
  const snapshot = useSession(session);
  const [atEnd, setAtEnd] = useState(() => practice?.endChecking.read() ?? false);
  const [notKnown, setNotKnown] = useState<string | null>(null);
  const slots: SittableSlot[] = form.sections.flatMap((section) => section.slots);
  const stimuli = new Map(form.stimuli.map((entry) => [entry.stimulusVersionId, entry.view.body]));
  const answers = new Map(snapshot.projection.slots.map((entry) => [entry.slot, entry]));

  // A first question is shown by visiting it, which is an event in the log like any other.
  const first = slots[0]?.slotId;
  useEffect(() => {
    if (snapshot.phase === 'in_progress' && snapshot.currentSlot === null && first !== undefined && snapshot.projection.slots.length === 0) session.goTo(first);
    // only when nothing has happened yet
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (snapshot.phase === 'submitted') {
    const back =
      leaveHref === undefined ? null : (
        <p className="qb-alone">
          <a href={leaveHref}>Back to what to do next</a>
        </p>
      );
    // a practice run's scored result is its own screen (P-3); a paper's result, and any result still on its way, is the one a paper has always had
    if (practice !== undefined && snapshot.result?.status === 'scored') {
      return (
        <>
          {practice.header}
          <main aria-label="Your run" className="qb-page">
            <PracticeResult result={snapshot.result} slots={slots} practice={practice} times={new Map(snapshot.projection.slots.map((entry) => [entry.slot, entry.timeOnItemMs]))} gaveUp={new Set(snapshot.projection.slots.filter((entry) => entry.skipped).map((entry) => entry.slot))} stimuli={stimuli} />
            {back}
          </main>
        </>
      );
    }
    return (
      <div className="qb-page">
        <ResultPane result={snapshot.result} stopped={snapshot.resultStopped} onRefresh={() => void session.refreshResult()} />
        {back}
      </div>
    );
  }

  const current = slots.find((slot) => slot.slotId === snapshot.currentSlot) ?? null;
  const checked = current === null ? undefined : snapshot.checks[current.slotId];
  const next = current === null ? null : (slots[slots.findIndex((slot) => slot.slotId === current.slotId) + 1] ?? null);
  const submitting = snapshot.phase === 'submitting';
  const at = current === null ? -1 : slots.findIndex((slot) => slot.slotId === current.slotId);
  const previous = at > 0 ? (slots[at - 1] ?? null) : null;
  const measuring = run?.strategy === 'breadth';
  const nothingChecked = Object.keys(snapshot.checks).length === 0 && snapshot.locked.length === 0;
  // nothing is judged while the run is open: the starting check always, and a run the learner chose to check at the end
  const held = practice !== undefined && (measuring || (atEnd && nothingChecked));
  const finalHere = current !== null && (checked !== undefined || snapshot.locked.includes(current.slotId));
  // what was marked as not known is counted apart from what was passed over: it was answered, with "I don't know"
  const gaveUp = slots.filter((slot) => answers.get(slot.slotId)?.answer == null && answers.get(slot.slotId)?.skipped === true && snapshot.checks[slot.slotId] === undefined).length;
  const unansweredAll = slots.filter((slot) => answers.get(slot.slotId)?.answer == null && snapshot.checks[slot.slotId] === undefined).length - gaveUp;

  return (
    <div className="qb-sitting">
      <header className="qb-topbar">
        {snapshot.remainingMs === null ? (
          leaveHref === undefined ? null : <a href={leaveHref}>Save and exit</a>
        ) : (
          <TimerBadge remainingMs={snapshot.remainingMs} />
        )}
        <SyncIndicator status={snapshot.sync} pending={snapshot.pending} unsaved={snapshot.unsaved} storageError={snapshot.storageError} onRetry={() => void session.syncNow()} />
      </header>

      {submitting ? (
        <p role="status" className="qb-page">
          Submitting your paper… {snapshot.submissionNote ?? 'Your answers are being sent first.'}
        </p>
      ) : (
        <main>
          {practice === undefined ? null : <RunHeading practice={practice} run={run} count={slots.length} />}
          {practice === undefined || measuring || !nothingChecked || at !== 0 ? null : (
            <fieldset className="qb-when">
              <legend>When should answers be checked?</legend>
              {[
                [false, 'Check each answer as I go'],
                [true, 'Check them all at the end'],
              ].map(([end, label]) => (
                <label key={String(end)} className="qb-choice">
                  <input
                    type="radio"
                    name="when-to-check"
                    checked={atEnd === end}
                    onChange={() => {
                      practice.endChecking.write(end as boolean);
                      setAtEnd(end as boolean);
                    }}
                  />
                  {label as string}
                </label>
              ))}
            </fieldset>
          )}
          {practice === undefined || current === null ? null : <p className="qb-quiet">{`Question ${current.ordinal} of ${slots.length}`}</p>}
          {current === null ? (
            <p>Choose a question.</p>
          ) : (
            <QuestionPane
              slot={current}
              stimulus={current.stimulusVersionId === undefined ? undefined : stimuli.get(current.stimulusVersionId)}
              answer={answers.get(current.slotId)?.answer ?? null}
              onAnswer={(answer) => session.select(current.slotId, answer)}
              onClear={() => session.clear(current.slotId)}
              {...(practice === undefined ? {} : { withoutClear: true })}
              {...(practice !== undefined && finalHere ? { locked: true } : {})}
              {...(practice !== undefined && checked !== undefined ? { correct: checked.correct } : {})}
            />
          )}
          {practice === undefined || current === null ? null : (
            <div className="qb-actions">
              {held ? (
                <>
                  {next === null ? (
                    <SubmitControl label="Finish" onSubmit={() => void session.submit('manual')} unanswered={unansweredAll} notKnown={gaveUp} main />
                  ) : (
                    <button type="button" className="qb-button--main" disabled={answers.get(current.slotId)?.answer == null} onClick={() => session.goTo(next.slotId)}>
                      Next question
                    </button>
                  )}
                  {answers.get(current.slotId)?.answer != null ? null : (
                    <button
                      type="button"
                      className="qb-button--quiet"
                      onClick={() => {
                        session.skip(current.slotId);
                        if (next === null) setNotKnown(current.slotId);
                        else session.goTo(next.slotId);
                      }}
                    >
                      I don’t know this one
                    </button>
                  )}
                  {notKnown !== current.slotId ? null : <p role="status">Noted. Finish when you are ready.</p>}
                </>
              ) : checked === undefined ? (
                snapshot.locked.includes(current.slotId) ? (
                  <p role="note">This question was checked on another device. Its answer is final, and the rest loads when you are back online.</p>
                ) : (
                  <CheckControl
                    key={current.slotId}
                    answered={answers.get(current.slotId)?.answer != null}
                    check={() => session.check(current.slotId)}
                    onTold={(told) => {
                      const answered = answers.get(current.slotId);
                      practice.told(current.slotId, JSON.stringify(answered?.answer ?? null), told.outcome, { timeOnItemMs: answered?.timeOnItemMs ?? 0, answerChanges: answered?.answerChanges ?? 0, flagged: answered?.flagged ?? false });
                    }}
                  />
                )
              ) : (
                <NextControl last={next === null} unanswered={unansweredAll} onNext={() => (next === null ? void session.submit('manual') : session.goTo(next.slotId))} />
              )}
              {previous === null && (held || checked !== undefined || next === null) ? null : (
                <div className="qb-pair">
                  {previous === null ? null : (
                    <button type="button" className="qb-button--quiet" onClick={() => session.goTo(previous.slotId)}>
                      Previous
                    </button>
                  )}
                  {held || checked !== undefined || next === null ? null : (
                    <button type="button" className="qb-button--quiet" onClick={() => session.goTo(next.slotId)}>
                      Next
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          {practice === undefined || current === null || checked === undefined ? null : <AfterCheck key={current.slotId} slot={current} check={checked} practice={practice} />}
          <div className="qb-tools qb-tools--pair">
            {current === null || practice === undefined || finalHere ? null : (
              <button type="button" onClick={() => session.clear(current.slotId)} disabled={(answers.get(current.slotId)?.answer ?? null) === null}>
                Clear my answer
              </button>
            )}
            {current === null ? null : (
              <button type="button" onClick={() => session.flag(current.slotId, !session.isFlagged(current.slotId))}>
                {session.isFlagged(current.slotId) ? 'Remove flag' : 'Flag for review'}
              </button>
            )}
          </div>
          <Palette
            legend={practice !== undefined}
            entries={slots.map((slot) => ({
              slot,
              answered: answers.get(slot.slotId)?.answer != null,
              flagged: answers.get(slot.slotId)?.flagged ?? false,
              current: slot.slotId === snapshot.currentSlot,
              ...(snapshot.checks[slot.slotId] === undefined ? {} : { outcome: snapshot.checks[slot.slotId]!.outcome }),
            }))}
            onGo={(slotId) => session.goTo(slotId)}
          />
          {practice?.grow === undefined ? null : <GrowControl grow={practice.grow} />}
          {practice !== undefined && (checked !== undefined || (held && next === null)) ? null : (
            <SubmitControl label={snapshot.remainingMs === null ? 'Finish' : 'Submit paper'} onSubmit={() => void session.submit('manual')} unanswered={slots.filter((slot) => answers.get(slot.slotId)?.answer == null).length - gaveUp} notKnown={gaveUp} main={practice === undefined} />
          )}
        </main>
      )}
    </div>
  );
}

/** What the run is about and how long it is, said before anything is answered. A run of one topic that could not be filled says it is short. */
function RunHeading({ practice, run, count }: { readonly practice: PracticeLinks; readonly run: RunKind | undefined; readonly count: number }): JSX.Element {
  const about = useRemote(() => (run === undefined ? Promise.resolve(null) : practice.about(run.conceptIdentityIds)));
  const topic = about.status === 'loaded' ? about.value : null;
  const measuring = run?.strategy === 'breadth';
  const questions = `${count} ${count === 1 ? 'question' : 'questions'}`;
  return (
    <>
      <h1 className="qb-run">{measuring ? `Starting check · ${questions}` : topic === null ? `Practising · ${questions}` : `Practising: ${topic} · ${questions}`}</h1>
      {measuring ? <p className="qb-quiet">Nothing is marked until you finish. If you do not know one, say so.</p> : null}
      {run?.strategy === 'filtered' && run.conceptIdentityIds.length > 0 && count < PRACTICE_RUN_SIZE ? <p className="qb-quiet">{`We have only ${questions} ready ${run.conceptIdentityIds.length === 1 ? 'on this topic' : 'in this chapter'}, so this is a short run.`}</p> : null}
    </>
  );
}

/** The one thing here that is the shell's own: whether the confirmation is open. It is not about the attempt. */
function SubmitControl({ label, onSubmit, unanswered, notKnown = 0, main = false }: { readonly label: string; readonly onSubmit: () => void; readonly unanswered: number; readonly notKnown?: number; readonly main?: boolean }): JSX.Element {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <button type="button" {...(main ? { className: 'qb-button--main' } : {})} onClick={() => setConfirming(true)}>
        {label}
      </button>
    );
  }
  return (
    <div role="alertdialog" aria-label="Confirm submission" className="qb-confirm">
      <p>
        Submit now?{unanswered > 0 ? ` ${unanswered} question${unanswered === 1 ? ' is' : 's are'} not answered.` : ''}{notKnown > 0 ? ` ${notKnown} you marked as not known.` : ''} You cannot change your answers afterwards.
      </p>
      <div>
        <button type="button" {...(main ? { className: 'qb-button--main' } : {})} onClick={onSubmit}>
          Yes, submit
        </button>
        <button type="button" onClick={() => setConfirming(false)}>
          Keep working
        </button>
      </div>
    </div>
  );
}

/**
 * The one button that commits an answer in a practice run. Choosing an answer says nothing; this does. An answered question is "Check answer"; one with nothing answered is the
 * explicit skip FRS 277 asks for, "Show me the answer". It sends every answer first, and with no connection says the answer is saved and can be checked when the connection is back.
 * Whether it is working, and what went wrong, are the request's; whether the question is checked is the session's. It sits directly under the question, in the page and over nothing.
 */
function CheckControl({ answered, check, onTold }: { readonly answered: boolean; readonly check: () => Promise<SlotCheckDto>; readonly onTold: (told: SlotCheckDto) => void }): JSX.Element {
  const action = useAction(check, onTold);
  return (
    <>
      {action.failure === null ? null : <p role="note">{action.failure}</p>}
      {/* The one filled button is the one that asks to be judged, and it waits for an answer: the way to give up is there, and is quiet. */}
      <button type="button" className="qb-button--main" onClick={action.go} disabled={action.busy || !answered}>
        {action.busy ? 'Checking…' : 'Check answer'}
      </button>
      {answered ? null : (
        <button type="button" className="qb-button--quiet" onClick={action.go} disabled={action.busy}>
          Show me the answer
        </button>
      )}
    </>
  );
}

/** The main button once a question is checked: the next question, or on the last one the end of the run, which asks first if some questions were left unanswered. */
function NextControl({ last, unanswered, onNext }: { readonly last: boolean; readonly unanswered: number; readonly onNext: () => void }): JSX.Element {
  if (last && unanswered > 0) return <SubmitControl label="Finish" onSubmit={onNext} unanswered={unanswered} main />;
  return (
    <button type="button" className="qb-button--main" onClick={onNext}>
      {last ? 'Finish' : 'Next question'}
    </button>
  );
}

/** One action that adds questions to the run. It succeeds by bringing the run up again with the questions it now has; it fails in words, and the run goes on as it was. */
function GrowControl({ grow }: { readonly grow: () => Promise<void> }): JSX.Element {
  const action = useAction(grow, () => undefined);
  return (
    <div className="qb-tools">
      <button type="button" onClick={action.go} disabled={action.busy}>
        {action.busy ? 'Adding questions…' : 'Add more questions'}
      </button>
      {action.failure === null ? null : <p role="alert">{action.failure}</p>}
    </div>
  );
}
