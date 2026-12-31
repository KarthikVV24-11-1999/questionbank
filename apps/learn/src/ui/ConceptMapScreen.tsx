import { useEffect, type JSX } from 'react';
import type { AssessmentApi } from '../api/assessment-api.js';
import type { LearningApi, ProfileApi } from '../api/learning-api.js';
import type { ConceptMapDto, MappedConceptDto } from '../api/learning-schemas.js';
import { pinsOf, type ExamPins } from '../home/exam-pins.js';
import { PractiseButton } from './PractiseButton.js';
import { screenHref, type ScreenContext } from './screen-context.js';
import { STATE_WORDS, standingKind, standingLine } from './standing-words.js';
import { inPaperOrder } from './subjects.js';
import { useRemote } from './use-remote.js';
import { Failed } from './Failed.js';

/**
 * Where the learner stands (M8-29, FR-STU-04), and the chapters they may practise. **Where you stand** answers how they are doing and what to do next: for each subject, how much of it they have started and
 * how many topics need work, are getting there or are strong; then the topics themselves, the ones that need work first. **Practice** is every chapter of the syllabus, each with a button.
 *
 * **A standing that rests on too few answers is not said as a fact.** The server sends it as `tentative`, which has no state in it; here it is folded away as not enough answers yet, apart from the ones that
 * are stated, and it is not counted as weak or as strong anywhere on the screen or in the event this screen emits. The topics are the learner's whole history, not only the chapters they said they have
 * studied (ADR-0062): one outside those chapters says so, and is still here.
 */
/** What the buttons of these screens need to make a run. */
interface Practising {
  readonly exam: ExamPins | null;
  readonly assessment: Pick<AssessmentApi, 'createPracticeAttempt' | 'startAttempt' | 'getPracticeAvailability'>;
  readonly context: ScreenContext;
  readonly onOpen: (href: string) => void;
}

type Chapter = ConceptMapDto['syllabus'][number]['chapters'][number];

interface Subject {
  readonly id: string;
  readonly name: string;
  readonly chapters: readonly Chapter[];
  readonly answered: readonly MappedConceptDto[];
}

/** The topics of a chapter that are under it; a chapter with none is itself the one topic. The server lists the chapter's own first. */
const topicsOf = (chapter: Chapter): readonly string[] => (chapter.conceptIdentityIds.length > 1 ? chapter.conceptIdentityIds.slice(1) : chapter.conceptIdentityIds);

/** The syllabus's subjects with what has been answered in each, and any subject the answers name that the syllabus no longer does. */
function subjectsOf(map: ConceptMapDto): readonly Subject[] {
  const subjects = map.syllabus.map((subject) => ({ id: subject.nodeId, name: subject.name, chapters: subject.chapters, answered: map.concepts.filter((topic) => topic.path[0] === subject.name) }));
  const known = new Set(subjects.map((subject) => subject.name));
  const others = [...new Set(map.concepts.map((topic) => topic.path[0] ?? 'Other'))].filter((name) => !known.has(name));
  return inPaperOrder([...subjects, ...others.map((name) => ({ id: name, name, chapters: [] as readonly Chapter[], answered: map.concepts.filter((topic) => (topic.path[0] ?? 'Other') === name) }))], (subject) => subject.name);
}

const inState = (topics: readonly MappedConceptDto[], state: 'weak' | 'developing' | 'strong'): readonly MappedConceptDto[] => topics.filter((topic) => topic.standing.kind === 'asserted' && topic.standing.state === state);

const MARKER = { weak: '●○○', developing: '●●○', strong: '●●●', early: '○○○', none: '○○○' } as const;

function Topic({ topic, practising }: { readonly topic: MappedConceptDto; readonly practising: Practising }): JSX.Element {
  const kind = standingKind(topic.standing);
  const chapter = topic.path.length > 1 ? topic.path[topic.path.length - 1] : undefined;
  return (
    <li className="qb-topic">
      <div>
        <a href={screenHref({ topic: topic.conceptIdentityId })}>{topic.name}</a>
        {chapter === undefined ? null : <span className="qb-topic__chapter">{chapter}</span>}
        <p className="qb-standing" data-state={kind}>
          <span aria-hidden="true" className="qb-steps">
            {MARKER[kind]}
          </span>
          {standingLine(topic.standing, topic.evidenceCount, topic.wrongCount)}
        </p>
        {topic.inDeclaredScope === false ? <p className="qb-quiet">Not in the chapters you told us you have studied.</p> : null}
      </div>
      <PractiseButton conceptIdentityId={topic.conceptIdentityId} topicName={topic.name} label="Practise" accessibleName={`Practise ${topic.name}`} source="self" {...practising} />
    </li>
  );
}

function Chapters({ chapters, answered, practising }: { readonly chapters: readonly Chapter[]; readonly answered: ReadonlySet<string>; readonly practising: Practising }): JSX.Element {
  return (
    <ul className="qb-topics">
      {chapters.map((chapter) => {
        const [first, ...also] = chapter.conceptIdentityIds;
        const started = chapter.conceptIdentityIds.some((id) => answered.has(id));
        return first === undefined ? null : (
          <li key={chapter.nodeId} className="qb-topic">
            <span>{chapter.name}</span>
            <PractiseButton conceptIdentityId={first} also={also} topicName={chapter.name} label={started ? 'Practise' : 'Start'} accessibleName={`${started ? 'Practise' : 'Start'} ${chapter.name}`} source="self" {...practising} />
          </li>
        );
      })}
    </ul>
  );
}

/** One line of the top of the page: the subject, how many of its topics have been started, and how they stand. */
function SubjectLine({ subject }: { readonly subject: Subject }): JSX.Element {
  const answered = new Set(subject.answered.map((topic) => topic.conceptIdentityId));
  const topics = subject.chapters.flatMap(topicsOf);
  const started = topics.filter((id) => answered.has(id)).length;
  return (
    <li>
      <strong>{subject.name}</strong>
      {topics.length === 0 ? null : (
        <>
          <progress max={topics.length} value={started} aria-label={`${subject.name} topics started`} />
          <span>{`${started} of ${topics.length} topics started`}</span>
        </>
      )}
      <span className="qb-quiet">
        {STATE_WORDS.weak} {inState(subject.answered, 'weak').length} · {STATE_WORDS.developing} {inState(subject.answered, 'developing').length} · {STATE_WORDS.strong} {inState(subject.answered, 'strong').length}
      </span>
    </li>
  );
}

function SubjectStanding({ subject, current, practising }: { readonly subject: Subject; readonly current: boolean; readonly practising: Practising }): JSX.Element {
  const answered = new Set(subject.answered.map((topic) => topic.conceptIdentityId));
  // with too few answers to say how a topic stands, the ones that have gone worst so far are still the ones to look at first
  const shareWrong = (topic: MappedConceptDto): number => (topic.evidenceCount === 0 ? 0 : topic.wrongCount / topic.evidenceCount);
  const early = subject.answered.filter((topic) => topic.standing.kind !== 'asserted').sort((a, b) => shareWrong(b) - shareWrong(a) || b.wrongCount - a.wrongCount);
  const untouched = subject.chapters.filter((chapter) => !chapter.conceptIdentityIds.some((id) => answered.has(id)));
  const rows = (topics: readonly MappedConceptDto[]): JSX.Element => (
    <ul className="qb-topics">
      {topics.map((topic) => (
        <Topic key={topic.conceptIdentityId} topic={topic} practising={practising} />
      ))}
    </ul>
  );
  return (
    <section aria-label={subject.name} className="qb-standing-subject" {...(current ? { 'data-current': '' } : {})}>
      <h2>{subject.name}</h2>
      {(['weak', 'developing', 'strong'] as const).map((state) => {
        const topics = inState(subject.answered, state);
        return topics.length === 0 ? null : (
          <div key={state}>
            <h3>{STATE_WORDS[state]}</h3>
            {rows(topics)}
          </div>
        );
      })}
      {/* open where it is all there is to show */}
      {early.length === 0 ? null : (
        <details className="qb-subject" open={early.length === subject.answered.length}>
          <summary>{`Not enough answers yet (${early.length})`}</summary>
          {rows(early)}
        </details>
      )}
      {untouched.length === 0 ? null : (
        <details className="qb-subject">
          <summary>{`Chapters not started (${untouched.length})`}</summary>
          <Chapters chapters={untouched} answered={answered} practising={practising} />
        </details>
      )}
    </section>
  );
}

function Standing({ map, chosen, practising }: { readonly map: ConceptMapDto; readonly chosen: string | null; readonly practising: Practising }): JSX.Element {
  const subjects = subjectsOf(map);
  const current = subjects.find((subject) => subject.id === chosen) ?? subjects.find((subject) => subject.answered.length > 0) ?? subjects[0];
  return (
    <>
      {map.concepts.length === 0 ? <p>You have not answered anything yet. Start with any chapter below, and how you are doing shows here.</p> : null}
      <ul className="qb-summary" aria-label="Your subjects">
        {subjects.map((subject) => (
          <SubjectLine key={subject.id} subject={subject} />
        ))}
      </ul>
      {/* on a narrow screen one subject is shown at a time, and these choose it */}
      <nav aria-label="Subject" className="qb-tabs">
        {subjects.map((subject) => (
          <a key={subject.id} href={screenHref({ map: true, subject: subject.id })} {...(subject === current ? { 'aria-current': 'page' as const } : {})}>
            {subject.name}
          </a>
        ))}
      </nav>
      {subjects.map((subject) => (
        <SubjectStanding key={subject.id} subject={subject} current={subject === current} practising={practising} />
      ))}
    </>
  );
}

function AllChapters({ map, practising }: { readonly map: ConceptMapDto; readonly practising: Practising }): JSX.Element {
  const answered = new Set(map.concepts.map((topic) => topic.conceptIdentityId));
  return (
    <>
      <p>Choose any chapter, for instance the one you did in class today.</p>
      {inPaperOrder(map.syllabus, (subject) => subject.name).map((subject, index) => (
        <details key={subject.nodeId} className="qb-subject" open={index === 0}>
          <summary>
            <h2>{subject.name}</h2>
          </summary>
          <Chapters chapters={subject.chapters} answered={answered} practising={practising} />
        </details>
      ))}
    </>
  );
}

export function ConceptMapScreen({
  learning,
  assessment,
  profiles,
  context,
  onOpen,
  view = 'standing',
  subject = null,
}: {
  readonly learning: LearningApi;
  readonly assessment: Practising['assessment'];
  readonly profiles: Pick<ProfileApi, 'getProfile'>;
  readonly context: ScreenContext;
  readonly onOpen: (href: string) => void;
  readonly view?: 'standing' | 'chapters';
  /** Which subject a narrow screen shows. */
  readonly subject?: string | null;
}): JSX.Element {
  const loaded = useRemote(async () => {
    const [map, profile] = await Promise.all([learning.getConceptMap(), profiles.getProfile()]);
    return { map, exam: pinsOf(profile) };
  });
  // `concept_map.viewed`: the whole map was shown. Only a stated standing is a weak or a strong topic; one that is too early to say is neither.
  useEffect(() => {
    if (view === 'standing' && loaded.status === 'loaded') context.analytics.emit('concept_map.viewed', { weak_count: inState(loaded.value.map.concepts, 'weak').length, strong_count: inState(loaded.value.map.concepts, 'strong').length, drill_down: false });
  }, [loaded.status]);
  const title = view === 'standing' ? 'Where you stand' : 'Practise a chapter';
  const practising: Practising = { exam: loaded.status === 'loaded' ? loaded.value.exam : null, assessment, context, onOpen };
  return (
    <main aria-label={title} className="qb-page">
      <h1>{title}</h1>
      {loaded.status === 'loading' ? <p role="status">Opening your progress…</p> : null}
      {loaded.status === 'failed' ? (
        <>
          <Failed message={loaded.message} again={loaded.again} />
          <p>
            <a href={screenHref({ onboarding: 'exam' })}>Check which exam you have chosen</a>
          </p>
        </>
      ) : null}
      {loaded.status !== 'loaded' ? null : view === 'standing' ? <Standing map={loaded.value.map} chosen={subject} practising={practising} /> : <AllChapters map={loaded.value.map} practising={practising} />}
    </main>
  );
}
