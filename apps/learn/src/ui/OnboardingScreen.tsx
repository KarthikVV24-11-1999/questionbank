import { ApiProblemError } from '@questionbank/contracts/client';
import type { FormEvent, JSX } from 'react';
import type { AssessmentApi } from '../api/assessment-api.js';
import type { ProfileApi } from '../api/learning-api.js';
import type { ExamChoicesDto, LearnerProfileDto, OnboardingStep, ProfileChange, ScopeOptionsDto } from '../api/learning-schemas.js';
import { mergeChange, sendDraft, withDraft, type DraftStore, type Standing } from '../onboarding/draft.js';
import { sentDraft, stepCompleted } from '../onboarding/onboarding-events.js';
import { pinsOf } from '../home/exam-pins.js';
import { DIAGNOSTIC_LENGTH } from '../practice/start-practice.js';
import { ChapterPicker } from './ChapterPicker.js';
import { DiagnosticButton } from './DiagnosticButton.js';
import { screenHref, type ScreenContext } from './screen-context.js';
import { useRemote, useSubmit } from './use-remote.js';
import { Failed } from './Failed.js';

/**
 * Who the learner is, and what they have studied (M8-22, FR-STU-01, FR-STU-02). One question at a time, in the order the server asks them, and **every one of them can be left**: the way out is
 * on the screen from the first question, it is a link to the product and not a refusal, and nothing the learner opens afterwards asks for any of this.
 *
 * **Offline.** An answer is written to the device first and sent second (`onboarding/draft.ts`). With no connection the learner has still answered, is told so in a sentence, and the answer is
 * sent when the connection returns. What the screen cannot do offline is offer a list it has not got: the exams and the chapters come from the server, so the first and the third
 * question say that plainly and offer the way out (D109 in docs/DEBT.md); the class is the learner's own word and needs nothing. A past score is not asked for.
 *
 * It holds no state of its own: the profile and the draft are read when it opens, the form is read when it is sent, and a step that is done reopens the screen at the next, as the other screens
 * are opened. Where the learner was is not remembered anywhere; it is worked out from what they have said.
 */
interface Loaded {
  readonly profile: LearnerProfileDto | null;
  readonly draft: ProfileChange | null;
  readonly standing: Standing;
  readonly choices: ExamChoicesDto | null;
  readonly options: ScopeOptionsDto | null;
  /** The chapters are being asked again, though the profile has some: by request, or because the syllabus has moved on. */
  readonly reopened: boolean;
  /** The exam is being asked again, though it is already known. */
  readonly editingExam: boolean;
  readonly openedAtMs: number;
}

const CLASSES: ReadonlyArray<readonly ['class_11' | 'class_12' | 'repeater', string]> = [
  ['class_11', 'Class 11'],
  ['class_12', 'Class 12'],
  ['repeater', 'Repeating a year'],
];

const SAVED_HERE = 'Saved on this device. It will be sent when you are back online.';

/** `edit` opens a question again for a learner who has already answered it, from their account menu: the exam, after which the chapters are asked, or the chapters, after which home. A scope the syllabus has moved on from (`needs_review`) opens them without being asked. */
export function OnboardingScreen({ profiles, drafts, assessment, edit = null, mailSent = false, context, onOpen }: { readonly profiles: ProfileApi; readonly drafts: DraftStore; readonly assessment: Pick<AssessmentApi, 'createDiagnosticAttempt' | 'startAttempt'>; readonly edit?: 'exam' | 'coverage' | null; readonly mailSent?: boolean; readonly context: ScreenContext; readonly onOpen: (href: string) => void }): JSX.Element {
  const loaded = useRemote<Loaded>(async () => {
    const openedAtMs = context.analytics.nowMs();
    // Anything waiting is sent before the screen is drawn, so that what is shown is what the server holds.
    await sendDraft({ drafts, profiles }, sentDraft(context.analytics));
    const draft = await drafts.read().catch(() => null);
    // With no connection, what this device kept is enough to go on with. A refusal, or nothing kept, is a failure: it is not a learner who has answered nothing.
    const profile = await profiles.getProfile().catch((error: unknown) => {
      if (error instanceof ApiProblemError) throw error;
      if (draft === null) throw new Error('It cannot be loaded right now.');
      return null;
    });
    const standing = withDraft(profile, draft);
    const choices = standing.next === 'exam' || edit === 'exam' ? await profiles.examChoices().catch(() => null) : null;
    const reopened = standing.examCode !== null && (edit === 'coverage' || profile?.scope?.status === 'needs_review');
    const options = standing.next === 'coverage' || reopened ? await profiles.scopeOptions().catch(() => null) : null;
    return { profile, draft, standing, choices, options, reopened, editingExam: edit === 'exam', openedAtMs };
  });

  const home = screenHref({});
  const here = (): void => onOpen(edit === 'exam' ? screenHref({ onboarding: 'coverage' }) : edit === 'coverage' ? home : screenHref({ onboarding: true }));

  const save = useSubmit(
    async ({ step, form, read, opened }: { readonly step: OnboardingStep; readonly form: FormData; readonly read: (form: FormData) => ProfileChange; readonly opened: number }) => {
      const change = read(form);
      // writing replaces the key, so what is already waiting is folded in first
      const kept = await drafts.write(mergeChange(await drafts.read().catch(() => null), change)).then(() => true, () => false);
      if (kept) {
        const sent = await sendDraft({ drafts, profiles }, sentDraft(context.analytics));
        if (sent.outcome === 'refused') throw new Error(sent.message);
      } else {
        const profile = await profiles.updateProfile(change);
        sentDraft(context.analytics)(change, profile);
      }
      stepCompleted(context.analytics, step, opened);
    },
    here,
  );
  const skip = useSubmit(
    () => profiles.skipOnboarding().then(() => undefined, () => undefined),
    () => onOpen(home),
  );

  return (
    // the chapters are three long lists side by side, and use the width of the page; every other step is a line or two, read as text is
    <main aria-label="About you" className={loaded.status === 'loaded' && stepOf(loaded.value) === 3 && !loaded.value.editingExam ? 'qb-page qb-page--wide' : 'qb-page'}>
      <h1>About you</h1>
      <div className="qb-step">
        {loaded.status !== 'loaded' || edit !== null ? <span /> : <p>{`Step ${stepOf(loaded.value)} of 4`}</p>}
        {/* at the top, away from the button that goes on, so that it is not pressed by mistake */}
        {edit === null ? (
          <a href={home} onClick={(event) => (event.preventDefault(), skip.go(undefined))}>
            Skip for now
          </a>
        ) : (
          <a href={home}>Back without changing</a>
        )}
      </div>
      <p>A few questions so we can start you in the right place. You can skip all of them and use everything.</p>
      {mailSent ? <p role="note">We have sent a link to confirm your email address. It can wait; nothing here needs it.</p> : null}
      {loaded.status === 'loading' ? <p role="status">One moment…</p> : null}
      {loaded.status === 'failed' ? <Failed message={loaded.message} again={loaded.again} /> : null}
      {loaded.status === 'loaded' ? <Step loaded={loaded.value} coverageHref={screenHref({ onboarding: 'coverage' })} save={(step, form, read) => save.go({ step, form, read, opened: loaded.value.openedAtMs })} busy={save.busy} assessment={assessment} context={context} onOpen={onOpen} /> : null}
      {save.failure === null ? null : <p role="alert">{save.failure}</p>}
    </main>
  );
}

/** Which of the four steps is on the screen: the exam, the class, the chapters, and the check. */
function stepOf({ standing, reopened }: Loaded): number {
  if (standing.next === 'exam') return 1;
  if (standing.next === 'class') return 2;
  return standing.next === 'coverage' || reopened ? 3 : 4;
}

function Step({ loaded, coverageHref, save, busy, assessment, context, onOpen }: { readonly loaded: Loaded; readonly coverageHref: string; readonly save: (step: OnboardingStep, form: FormData, read: (form: FormData) => ProfileChange) => void; readonly busy: boolean; readonly assessment: Pick<AssessmentApi, 'createDiagnosticAttempt' | 'startAttempt'>; readonly context: ScreenContext; readonly onOpen: (href: string) => void }): JSX.Element {
  const { standing } = loaded;
  const waiting = loaded.draft !== null && Object.keys(loaded.draft).length > 0;
  const submit = (step: OnboardingStep, read: (form: FormData) => ProfileChange) => (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    save(step, new FormData(event.currentTarget), read);
  };
  const offlineNote = loaded.profile === null ? <p role="note">You appear to be offline. What you answer is kept on this device and sent when you are back.</p> : null;
  const waitingNote = waiting ? <p role="note">{SAVED_HERE}</p> : null;

  if (standing.next === 'exam' || loaded.editingExam) {
    const exams = loaded.choices?.exams ?? [];
    return (
      <form aria-label="Your exam" onSubmit={submit('exam', (form) => {
        const [examCode = '', targetYear = ''] = String(form.get('exam') ?? '').split('|');
        if (examCode === '' || targetYear === '') throw new Error('Choose an exam and a year.');
        return { examCode, targetYear };
      })}>
        {offlineNote}
        {waitingNote}
        {exams.length === 0 ? (
          <p role="note">The list of exams cannot be loaded right now. You can skip this and come back to it.</p>
        ) : (
          <>
            <label className="qb-field">
              Which exam are you preparing for?{' '}
              <select name="exam" defaultValue={standing.examCode === null || loaded.profile?.exam == null ? '' : `${standing.examCode}|${loaded.profile.exam.targetYear}`}>
                <option value="" disabled>
                  Choose one
                </option>
                {exams.flatMap((exam) => exam.years.map((year) => (
                  <option key={`${exam.examCode}|${year}`} value={`${exam.examCode}|${year}`}>
                    {exam.displayName} — {year}
                  </option>
                )))}
              </select>
            </label>
            <button type="submit" className="qb-button--main" disabled={busy}>
              Continue
            </button>
          </>
        )}
      </form>
    );
  }

  if (standing.next === 'class') {
    return (
      <form aria-label="Your class" onSubmit={submit('class', (form) => {
        const chosen = CLASSES.find(([value]) => value === form.get('class'));
        if (chosen === undefined) throw new Error('Choose one.');
        return { currentClass: chosen[0] };
      })}>
        {offlineNote}
        {waitingNote}
        <fieldset>
          <legend>Where are you in school?</legend>
          {CLASSES.map(([value, label]) => (
            <label key={value} className="qb-choice">
              <input type="radio" name="class" value={value} /> {label}
            </label>
          ))}
        </fieldset>
        <button type="submit" className="qb-button--main" disabled={busy}>
          Continue
        </button>
      </form>
    );
  }

  if (standing.next === 'coverage' || loaded.reopened) {
    const options = loaded.options;
    const stale = loaded.profile?.scope?.status === 'needs_review';
    return (
      <form aria-label="What you have studied" onSubmit={submit('coverage', (form) => {
        const picked = form.getAll('chapter').map(String);
        if (picked.length === 0) throw new Error('Pick at least one chapter, or skip for now.');
        return { scopeNodeIds: picked };
      })}>
        {offlineNote}
        {waitingNote}
        {stale ? <p role="note">The syllabus has been updated since you chose what you have studied. Choose again.</p> : null}
        {options === null ? (
          <p role="note">The syllabus cannot be loaded right now. You can skip this and come back to it.</p>
        ) : (
          <>
            <fieldset>
              <legend>Which of these have you already studied?</legend>
              <ChapterPicker options={options} />
            </fieldset>
            <p role="note">Practice and what we suggest next are drawn from these.</p>
            <button type="submit" className="qb-button--main" disabled={busy}>
              Continue
            </button>
          </>
        )}
      </form>
    );
  }

  return (
    <section aria-label="Start with a check" className="qb-card">
      <h2>Let's see where you stand</h2>
      <p role="status">
        This is a check of {DIAGNOSTIC_LENGTH} questions across the chapters you have studied. There is no timer, and nothing in it counts against you: it only shows us, and then you, which topics need work.
      </p>
      {waitingNote}
      <DiagnosticButton exam={pinsOf(loaded.profile)} assessment={assessment} context={context} onOpen={onOpen} />
      <p className="qb-quiet">
        <a href={coverageHref}>Change what you have studied</a>
      </p>
    </section>
  );
}
