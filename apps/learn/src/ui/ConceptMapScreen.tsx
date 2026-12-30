import { useEffect, type JSX } from 'react';
import type { AssessmentApi } from '../api/assessment-api.js';
import type { LearningApi, ProfileApi } from '../api/learning-api.js';
import { pinsOf, type ExamPins } from '../home/exam-pins.js';
import { PractiseButton } from './PractiseButton.js';
import type { ConceptMapDto, MappedConceptDto } from '../api/learning-schemas.js';
import { SEPARATOR } from '../names/topic-names.js';
import { screenHref, type ScreenContext } from './screen-context.js';
import { standingKind, standingLine } from './standing-words.js';
import { useRemote } from './use-remote.js';

/**
 * Where the learner stands, topic by topic (M8-29, FR-STU-04): each topic the learner has answered on, under the chapter it belongs to, with how it stands and a way into the answers behind it.
 *
 * **A standing that rests on too few answers is not said as a fact.** The server sends it as `tentative`, which has no state in it; here it is drawn as "too early to say", apart from the ones that are
 * stated, and it is not counted as weak or as strong anywhere on the screen or in the event this screen emits. The topics are the learner's whole history, not only the chapters they said they have
 * studied (ADR-0062): one outside those chapters says so, and is still here.
 *
 * The map lists what the learner has answered on, and every chapter of the syllabus whether they have or not: any topic or chapter on it can be practised. A list of every unanswered topic is D114 in docs/DEBT.md.
 */
/** What the buttons of the map need to make a run. */
interface Practising {
  readonly exam: ExamPins | null;
  readonly assessment: Pick<AssessmentApi, 'createPracticeAttempt' | 'startAttempt' | 'getPracticeAvailability'>;
  readonly context: ScreenContext;
  readonly onOpen: (href: string) => void;
}

function Topic({ topic, practising }: { readonly topic: MappedConceptDto; readonly practising: Practising }): JSX.Element {
  return (
    <li>
      <a href={screenHref({ topic: topic.conceptIdentityId })}>{topic.name}</a>
      <p className="qb-standing" data-state={standingKind(topic.standing)}>
        {standingLine(topic.standing, topic.evidenceCount)}
      </p>
      {topic.inDeclaredScope === false ? <p className="qb-quiet">Not in the chapters you told us you have studied.</p> : null}
      <PractiseButton conceptIdentityId={topic.conceptIdentityId} topicName={topic.name} label="Practise" accessibleName={`Practise ${topic.name}`} source="self" {...practising} />
    </li>
  );
}

/** The topics under the chapter they sit in: chapters in the order they first appear (the server sends the syllabus's order), and each chapter's topics together. */
function groupsOf(map: ConceptMapDto): Array<{ readonly place: string; readonly topics: MappedConceptDto[] }> {
  const groups = new Map<string, MappedConceptDto[]>();
  for (const topic of map.concepts) {
    const place = topic.path.length === 0 ? 'Subjects' : topic.path.join(SEPARATOR);
    groups.set(place, [...(groups.get(place) ?? []), topic]);
  }
  return [...groups].map(([place, topics]) => ({ place, topics }));
}

const count = (map: ConceptMapDto, state: 'weak' | 'strong'): number => map.concepts.filter((topic) => topic.standing.kind === 'asserted' && topic.standing.state === state).length;

/** Every chapter under its subject, each with a way to practise it: started where any of its topics has been answered on. Folded, as a syllabus is long. */
function Chapters({ map, practising }: { readonly map: ConceptMapDto; readonly practising: Practising }): JSX.Element {
  const answered = new Set(map.concepts.map((topic) => topic.conceptIdentityId));
  return (
    <>
      <h2>Practise any chapter</h2>
      {map.syllabus.map((subject) => (
        <details key={subject.nodeId} className="qb-subject">
          <summary>{subject.name}</summary>
          <ul className="qb-topics">
            {subject.chapters.map((chapter) => {
              const [first, ...also] = chapter.conceptIdentityIds;
              const started = chapter.conceptIdentityIds.some((id) => answered.has(id));
              return first === undefined ? null : (
                <li key={chapter.nodeId}>
                  <span>{chapter.name}</span>
                  <PractiseButton conceptIdentityId={first} also={also} topicName={chapter.name} label={started ? 'Practise' : 'Start'} accessibleName={`${started ? 'Practise' : 'Start'} ${chapter.name}`} source="self" {...practising} />
                </li>
              );
            })}
          </ul>
        </details>
      ))}
    </>
  );
}

export function ConceptMapScreen({ learning, assessment, profiles, context, onOpen }: { readonly learning: LearningApi; readonly assessment: Practising['assessment']; readonly profiles: Pick<ProfileApi, 'getProfile'>; readonly context: ScreenContext; readonly onOpen: (href: string) => void }): JSX.Element {
  const loaded = useRemote(async () => {
    const [map, profile] = await Promise.all([learning.getConceptMap(), profiles.getProfile().catch(() => null)]);
    return { map, exam: pinsOf(profile) };
  });
  // `concept_map.viewed`: the whole map was shown. Only a stated standing is a weak or a strong topic; one that is too early to say is neither.
  useEffect(() => {
    if (loaded.status === 'loaded') context.analytics.emit('concept_map.viewed', { weak_count: count(loaded.value.map, 'weak'), strong_count: count(loaded.value.map, 'strong'), drill_down: false });
  }, [loaded.status]);
  const map = loaded.status === 'loaded' ? loaded.value.map : null;
  const practising: Practising = { exam: loaded.status === 'loaded' ? loaded.value.exam : null, assessment, context, onOpen };
  const early = map === null ? 0 : map.concepts.filter((topic) => topic.standing.kind === 'tentative').length;
  return (
    <main aria-label="Where you stand" className="qb-page">
      <h1>Where you stand</h1>
      {loaded.status === 'loading' ? <p role="status">Opening your progress…</p> : null}
      {loaded.status === 'failed' ? (
        <>
          <p role="alert">{loaded.message}</p>
          <p>
            <a href={screenHref({ onboarding: 'exam' })}>Check which exam you have chosen</a>
          </p>
        </>
      ) : null}
      {map === null ? null : (
        <>
          {map.concepts.length === 0 ? (
            <p>You have not answered anything yet. Once you have, each topic you have worked on shows here with how it stands. Start with any chapter below.</p>
          ) : (
            <>
              <p>
                {count(map, 'strong')} strong, {count(map, 'weak')} weak{early === 0 ? '' : `, ${early} too early to say`}.
              </p>
              {groupsOf(map).map((group) => (
                <section key={group.place} aria-label={group.place}>
                  <h2>{group.place}</h2>
                  <ul className="qb-topics">
                    {group.topics.map((topic) => (
                      <Topic key={topic.conceptIdentityId} topic={topic} practising={practising} />
                    ))}
                  </ul>
                </section>
              ))}
            </>
          )}
          {map.unassessedCount === 0 ? null : <p>{map.unassessedCount} {map.unassessedCount === 1 ? 'topic' : 'topics'} in your syllabus you have not started yet.</p>}
          <Chapters map={map} practising={practising} />
        </>
      )}
      <p className="qb-quiet">
        <a href={screenHref({})}>Back to what to do next</a>
      </p>
    </main>
  );
}
