import type { JSX } from 'react';
import type { AssessmentApi } from '../api/assessment-api.js';
import type { AttemptDto } from '../api/schemas.js';
import type { ExamPins } from '../home/exam-pins.js';
import { NothingToGive, PRACTICE_RUN_SIZE, startPracticeOn } from '../practice/start-practice.js';
import { screenHref, type ScreenContext } from './screen-context.js';
import { useAsk } from './use-remote.js';

/** Another topic that can be practised now, offered when the one asked for has nothing new. */
interface Instead {
  readonly conceptIdentityId: string;
  readonly name: string;
}

type Told =
  | { readonly kind: 'opening' }
  | { readonly kind: 'short'; readonly ready: number }
  | { readonly kind: 'spent'; readonly published: number | null; readonly instead: Instead | null };

interface Asked {
  readonly topic: string;
  readonly again?: boolean;
  /** The learner has been told the run will be short, or what they are choosing needs no telling. */
  readonly agreed?: boolean;
}

/**
 * The one tap (M7-58): pressing it makes a practice run about the concept and starts it, and the host then opens the run. Without an exam profile there is
 * nothing a run can be made under, and the button says so instead of making a request that can only fail.
 *
 * **It never starts a run on another topic than the one asked for** (DEC-M8-50). Where there is nothing new on it, it says so and the learner chooses: the same questions again, another topic by
 * name, or back. Where there are fewer than a full run, it says how many before it starts.
 */
export function PractiseButton({
  conceptIdentityId,
  also = [],
  accessibleName,
  topicName,
  label,
  source,
  finding,
  main = false,
  others = [],
  nameOf,
  ready,
  exam,
  assessment,
  context,
  onOpen,
}: {
  readonly conceptIdentityId: string;
  /** The other topics of the run, where it is about a chapter and not one topic. */
  readonly also?: readonly string[];
  /** What the button is called where many on one screen read the same. */
  readonly accessibleName?: string;
  /** What the topic is called, for the sentences about it. */
  readonly topicName?: string;
  readonly label: string;
  /** Why the run is being made: the report's finding (`remediation`), the home screen's next action (`recommendation`), or the learner's own choice from the map (`self`). */
  readonly source: 'remediation' | 'recommendation' | 'self';
  /** Set where the tap is on a report's finding: its rank, and when the score it is a finding of was computed. */
  readonly finding?: { readonly rank: number; readonly resultAt: string | null };
  /** The one button of its screen that is filled: where this is what the screen is for. Other buttons are outlined. */
  readonly main?: boolean;
  /** Topics that may be offered by name in place of this one, in the order to offer them. */
  readonly others?: readonly string[];
  readonly nameOf?: (conceptIdentityId: string) => Promise<string | null>;
  /** How many questions are ready on the topic, where the screen has already asked and said so beside the button. */
  readonly ready?: number | null;
  /** The learner's exam, from their profile. Without one there is nothing a run can be made under. */
  readonly exam: ExamPins | null;
  readonly assessment: Pick<AssessmentApi, 'createPracticeAttempt' | 'startAttempt' | 'getPracticeAvailability'>;
  readonly context: ScreenContext;
  readonly onOpen: (href: string) => void;
}): JSX.Element {
  const called = topicName ?? 'this topic';

  /** What a run on this topic is about: a chapter is about all of its topics, and another topic offered in its place about itself. */
  const topicsOf = (topic: string): readonly string[] => (topic === conceptIdentityId ? [topic, ...also] : [topic]);

  const open = (run: AttemptDto, topic: string): Told => {
    context.analytics.emit(
      'practice.session_started',
      { selection_strategy: 'filtered', source, concept_ids: [...topicsOf(topic)], item_count: run.slotCount },
      { attempt_id: run.attemptId, concept_identity_id: topic },
    );
    onOpen(screenHref({ practice: run.attemptId }));
    return { kind: 'opening' };
  };

  const spent = async (topic: string, published: number | null): Promise<Told> => {
    const rest = others.filter((other) => other !== topic);
    const found = rest.length === 0 ? null : await assessment.getPracticeAvailability(rest.slice(0, 100)).catch(() => null);
    const next = rest.find((other) => (found?.topics.find((entry) => entry.conceptIdentityId === other)?.ready ?? 0) > 0);
    const name = next === undefined || nameOf === undefined ? null : await nameOf(next).catch(() => null);
    return { kind: 'spent', published, instead: next === undefined || name === null ? null : { conceptIdentityId: next, name } };
  };

  const action = useAsk(async ({ topic, again = false, agreed = false }: Asked): Promise<Told> => {
    // asked first, so that nothing is started on a topic with nothing to give; if it cannot be asked, the start itself says
    // the server takes a hundred topics in one question; a chapter larger than that is judged by its first hundred
    const here = agreed || again ? null : await assessment.getPracticeAvailability(topicsOf(topic).slice(0, 100)).catch(() => null);
    if (here !== null && here.ready === 0) return spent(topic, here.published);
    if (here !== null && here.ready < PRACTICE_RUN_SIZE && ready == null) return { kind: 'short', ready: here.ready };
    try {
      return open(await startPracticeOn(assessment, { examProfileVersionId: (exam as ExamPins).examProfileVersionId, conceptIdentityId: topic, also: topicsOf(topic).slice(1), idempotencyKey: `${context.pageKey}:${topic}`, again }), topic);
    } catch (error) {
      if (!(error instanceof NothingToGive)) throw error;
      return spent(topic, here?.published ?? null);
    }
  });

  const tap = (): void => {
    if (finding !== undefined) {
      const since = finding.resultAt === null ? Number.NaN : (context.analytics.nowMs() - Date.parse(finding.resultAt)) / 3_600_000;
      const hours = Number.isFinite(since) ? Math.max(0, Math.round(since * 100) / 100) : null;
      context.analytics.emit('mock.remediation_clicked', { finding_rank: finding.rank, hours_after_result: hours }, { concept_identity_id: conceptIdentityId });
    }
    action.go({ topic: conceptIdentityId });
  };

  if (exam === null) {
    return (
      <p role="note">
        Choose your exam to practise. <a href={screenHref({ onboarding: true })}>Choose it now</a>
      </p>
    );
  }
  const told = action.value;
  const opening = told?.kind === 'opening';
  return (
    <>
      {told?.kind === 'spent' || told?.kind === 'short' ? null : (
        <button type="button" {...(main ? { className: 'qb-button--main' } : {})} {...(accessibleName === undefined ? {} : { 'aria-label': accessibleName })} onClick={tap} disabled={action.busy || opening}>
          {action.busy || opening ? 'Starting…' : label}
        </button>
      )}
      {told?.kind === 'short' ? (
        <div role="group" aria-label={`Practise ${called}`} className="qb-choices">
          <p role="status">{`Only ${told.ready} ${told.ready === 1 ? 'question is' : 'questions are'} ready on ${called}, so this will be a short run.`}</p>
          <button type="button" className="qb-button--main" disabled={action.busy} onClick={() => action.go({ topic: conceptIdentityId, agreed: true })}>
            Start the short run
          </button>
          <button type="button" onClick={action.reset}>
            Back
          </button>
        </div>
      ) : null}
      {told?.kind === 'spent' ? (
        <div role="group" aria-label={`Practise ${called}`} className="qb-choices">
          <p role="status">
            {told.published === 0
              ? `We have no questions on ${called} yet.`
              : told.published === null
                ? `You’ve answered all the questions we have on ${called} so far.`
                : `You’ve answered all ${told.published} ${told.published === 1 ? 'question' : 'questions'} we have on ${called} so far.`}
          </p>
          {told.published === 0 ? null : (
            <button type="button" disabled={action.busy} onClick={() => action.go({ topic: conceptIdentityId, again: true })}>
              Try them again
            </button>
          )}
          {told.instead === null ? null : (
            <button type="button" disabled={action.busy} onClick={() => action.go({ topic: (told.instead as Instead).conceptIdentityId, agreed: true })}>
              {`Practise ${told.instead.name} instead`}
            </button>
          )}
          <button type="button" onClick={action.reset}>
            Back
          </button>
        </div>
      ) : null}
      {action.failure === null ? null : <p role="alert">{action.failure}</p>}
    </>
  );
}
