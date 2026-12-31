import type { JSX } from 'react';
import type { AssessmentApi } from '../api/assessment-api.js';
import type { LearningApi, ProfileApi } from '../api/learning-api.js';
import type { LearnerProfileDto, StandingDto } from '../api/learning-schemas.js';
import { DIAGNOSTIC_LENGTH, PRACTICE_RUN_SIZE } from '../practice/start-practice.js';
import { pinsOf, type ExamPins } from '../home/exam-pins.js';
import { chooseNextAction, type NextAction } from '../home/next-action.js';
import { NO_NAMES, nameTopicsSoftly, topicName, topicPlace, type TopicNames } from '../names/topic-names.js';
import { DiagnosticButton } from './DiagnosticButton.js';
import { PractiseButton } from './PractiseButton.js';
import { screenHref, type ScreenContext } from './screen-context.js';
import { useRemote } from './use-remote.js';
import { Failed } from './Failed.js';

const WHY = {
  escalated: 'This topic keeps slipping, so more of the same will not fix it. Work on it directly.',
  due: 'This topic is due for review.',
} as const;

/**
 * Why the topic is the one to work on, said as what is known of it (M8-37, D117): the answers got wrong, or how few there are. It claims no more than that, so it can never be surer than the map,
 * which calls a topic by a state only when enough answers are behind it.
 */
function weakestBecause(topic: Known | null): string {
  if (topic === null || topic.evidenceCount === 0) return 'This is a topic to work on next.';
  const { evidenceCount, wrongCount, standing } = topic;
  const unsure = standing.kind === 'asserted' ? '' : ' That is not enough yet for us to be sure.';
  if (wrongCount > 0) return `You got ${wrongCount} of ${evidenceCount} wrong on this.${unsure}`;
  if (evidenceCount === 1) return 'We have only one answer from you on this.';
  return `You got all ${evidenceCount} right on this so far.${unsure}`;
}

type Known = { readonly standing: StandingDto; readonly evidenceCount: number; readonly wrongCount: number };

interface Home {
  /** `null` only where no profile was given to read. A read that was refused is a failure of the screen, never a learner with no exam. */
  readonly profile: LearnerProfileDto | null;
  readonly pins: ExamPins | null;
  readonly action: NextAction;
  /** What is known of the topic the action is about; `null` where the action is not about a topic, or the map could not be read. */
  readonly known: Known | null;
  readonly names: TopicNames;
  /** What the learner has done so far; `null` where it could not be read. */
  readonly summary: { readonly answeredThisWeek: number; readonly chaptersStarted: number; readonly chapters: number } | null;
}

/** The profile, then the one next action it makes possible (the taxonomy "weakest" is asked about is the profile's), then the name of the topic the action is about. */
async function loadHome(learning: LearningApi, availability: AssessmentApi['getPracticeAvailability'], profiles: Pick<ProfileApi, 'getProfile'> | undefined, lastAttemptId: string | null): Promise<Home> {
  const profile = profiles === undefined ? null : await profiles.getProfile();
  const pins = pinsOf(profile);
  const action = await chooseNextAction({ learning, availability, taxonomyVersionId: pins?.taxonomyVersionId ?? null, lastAttemptId });
  const asked = [...(action.kind === 'practise' ? [{ taxonomyVersionId: action.taxonomyVersionId, conceptIdentityId: action.conceptIdentityId }] : []), ...(action.waiting === undefined ? [] : [action.waiting])];
  const names = asked.length === 0 ? NO_NAMES : await nameTopicsSoftly(learning, asked);
  // the weakest topic is said as sure as the map is, so the map is asked how it stands; the invitation and every other action need no more than they have
  const map = await learning.getConceptMap().catch(() => null);
  const known = map?.concepts.find((topic) => action.kind === 'practise' && topic.conceptIdentityId === action.conceptIdentityId) ?? null;
  const answered = new Set(map?.concepts.map((topic) => topic.conceptIdentityId) ?? []);
  const chapters = map?.syllabus.flatMap((subject) => subject.chapters) ?? [];
  const summary = map === null ? null : { answeredThisWeek: map.answeredThisWeek, chaptersStarted: chapters.filter((chapter) => chapter.conceptIdentityIds.some((id) => answered.has(id))).length, chapters: chapters.length };
  return { profile, pins, action, known, names, summary };
}

function Action({ home, learning, assessment, context, onOpen }: { readonly home: Home; readonly learning: LearningApi; readonly assessment: Pick<AssessmentApi, 'createPracticeAttempt' | 'createDiagnosticAttempt' | 'startAttempt' | 'getPracticeAvailability'>; readonly context: ScreenContext; readonly onOpen: (href: string) => void }): JSX.Element {
  const { action, names } = home;
  if (action.kind === 'practise') {
    const place = topicPlace(names, action.conceptIdentityId);
    return (
      <>
        <h2>{topicName(names, action.conceptIdentityId)}</h2>
        {place === '' ? null : <p aria-label="Where it sits in the syllabus">{place}</p>}
        <p>{action.waiting !== undefined ? 'This is the next topic that needs work and has questions for you.' : action.why === 'weakest' ? weakestBecause(home.known) : WHY[action.why]}</p>
        {action.ready !== null && action.ready < PRACTICE_RUN_SIZE ? <p>{`Only ${action.ready} ${action.ready === 1 ? 'question is' : 'questions are'} ready on it, so it will be a short run.`}</p> : null}
        <PractiseButton
          main
          conceptIdentityId={action.conceptIdentityId}
          {...(names.has(action.conceptIdentityId) ? { topicName: topicName(names, action.conceptIdentityId) } : {})}
          others={action.then}
          nameOf={async (other) => {
            const found = await nameTopicsSoftly(learning, [{ taxonomyVersionId: action.taxonomyVersionId, conceptIdentityId: other }]);
            return found.has(other) ? topicName(found, other) : null;
          }}
          ready={action.ready}
          label="Practise this"
          source="recommendation"
          exam={home.pins}
          assessment={assessment}
          context={context}
          onOpen={onOpen}
        />
      </>
    );
  }
  if (action.kind === 'diagnostic') {
    return (
      <>
        <h2>See where you stand</h2>
        <p>{`Answer ${DIAGNOSTIC_LENGTH} short questions across ${home.profile?.scope == null ? 'the whole syllabus' : 'the chapters you have studied'}, and we will show you which topics need work.`}</p>
        {home.profile?.scope == null ? (
          <p>
            Or <a href={screenHref({ onboarding: 'coverage' })}>choose the chapters you have studied</a> first, and it will keep to those.
          </p>
        ) : null}
        <DiagnosticButton exam={home.pins} assessment={assessment} context={context} onOpen={onOpen} />
      </>
    );
  }
  if (action.kind === 'read-report') {
    return (
      <>
        <h2>Your last paper</h2>
        <p>Your report is ready.</p>
        <a className="qb-button qb-button--main" href={screenHref({ report: action.attemptId })}>
          Read your report
        </a>
      </>
    );
  }
  if (home.profile !== null && home.pins === null) {
    return (
      <>
        <h2>Choose your exam</h2>
        <p>Tell us which exam you are preparing for, and you can start straight away.</p>
        <a className="qb-button qb-button--main" href={screenHref({ onboarding: true })}>
          Choose your exam
        </a>
      </>
    );
  }
  return (
    <>
      <p>{action.waiting === undefined ? 'Nothing is due just now. Practise any chapter you like.' : 'There is nothing new to recommend just now; more questions are on the way. Practise any chapter you like.'}</p>
      <a className="qb-button qb-button--main" href={screenHref({ map: true })}>
        Choose a chapter
      </a>
    </>
  );
}

/** The screen a learner opens (M7-57): one next action, chosen by the server's answers, and not a list of everything available. */
export function HomeScreen({
  learning,
  assessment,
  profiles,
  context,
  onOpen,
}: {
  readonly learning: LearningApi;
  readonly assessment: Pick<AssessmentApi, 'createPracticeAttempt' | 'createDiagnosticAttempt' | 'startAttempt' | 'getPracticeAvailability'>;
  /** Where the learner's exam and the invitation to say who you are come from. Absent, and nothing about an exam is said. */
  readonly profiles?: Pick<ProfileApi, 'getProfile'>;
  readonly context: ScreenContext;
  readonly onOpen: (href: string) => void;
}): JSX.Element {
  const home = useRemote(() => loadHome(learning, (ids) => assessment.getPracticeAvailability(ids), profiles, context.lastAttemptId));
  return (
    <main aria-label="Home" className="qb-page">
      <h1>What to do next</h1>
      {home.status === 'loaded' && home.value.summary !== null && home.value.summary.chaptersStarted + home.value.summary.answeredThisWeek > 0 ? (
        <dl className="qb-facts">
          <div>
            <dt>Questions answered this week</dt>
            <dd>{home.value.summary.answeredThisWeek}</dd>
          </div>
          <div>
            <dt>Chapters started</dt>
            <dd>{`${home.value.summary.chaptersStarted} of ${home.value.summary.chapters}`}</dd>
          </div>
        </dl>
      ) : null}
      {home.status === 'loading' ? <p role="status">Looking at where you are…</p> : null}
      {home.status === 'failed' ? <Failed message={home.message} again={home.again} /> : null}
      {home.status === 'loaded' ? (
        <div className="qb-card">
          {home.value.action.waiting === undefined ? null : <p>{`${topicName(home.value.names, home.value.action.waiting.conceptIdentityId)} needs work too, and is waiting for more questions.`}</p>}
          <Action home={home.value} learning={learning} assessment={assessment} context={context} onOpen={onOpen} />
        </div>
      ) : null}
      {home.status === 'loaded' && home.value.profile !== null && home.value.profile.onboarding.next !== null && home.value.profile.onboarding.next !== 'prior_score' && !home.value.profile.onboarding.skipped && home.value.pins !== null ? (
        <p className="qb-quiet">
          <a href={screenHref({ onboarding: true })}>Tell us about your exam</a> (optional) so we can start you in the right place.
        </p>
      ) : null}
      <p className="qb-alone">
        <a href={screenHref({ map: 'chapters' })}>Practise any chapter</a>
      </p>
    </main>
  );
}
