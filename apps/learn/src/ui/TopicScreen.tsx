import { useEffect, type JSX } from 'react';
import type { AssessmentApi } from '../api/assessment-api.js';
import type { LearningApi, ProfileApi } from '../api/learning-api.js';
import { pinsOf } from '../home/exam-pins.js';
import { SEPARATOR } from '../names/topic-names.js';
import { ago } from './ago.js';
import { PractiseButton } from './PractiseButton.js';
import { screenHref, type ScreenContext } from './screen-context.js';
import { standingKind, standingLine } from './standing-words.js';
import { useRemote } from './use-remote.js';
import { Failed } from './Failed.js';

/** How many answers a page shows. The server takes up to a hundred; a phone shows fewer. */
export const ANSWERS_PER_PAGE = 20;

/**
 * The answers behind one topic's standing (M8-29, FR-STU-04 rule 1): newest first, a page at a time, each with how long ago it was, how it went, and a way to open the question again. This is where
 * "which attempts produced this" is answered. Pages are addresses (`from`), so going to the next is a link and the screen keeps nothing between them. The topic can be practised from here.
 */
export function TopicScreen({
  learning,
  assessment,
  profiles,
  conceptIdentityId,
  from,
  context,
  onOpen,
}: {
  readonly learning: LearningApi;
  readonly assessment: Pick<AssessmentApi, 'createPracticeAttempt' | 'startAttempt' | 'getPracticeAvailability'>;
  readonly profiles: Pick<ProfileApi, 'getProfile'>;
  readonly conceptIdentityId: string;
  readonly from: number;
  readonly context: ScreenContext;
  readonly onOpen: (href: string) => void;
}): JSX.Element {
  const loaded = useRemote(async () => {
    const [view, profile] = await Promise.all([learning.getConceptEvidence(conceptIdentityId, { limit: ANSWERS_PER_PAGE, offset: from }), profiles.getProfile()]);
    return { view, exam: pinsOf(profile) };
  });
  // `concept_map.viewed`, as a drill-down: the one topic's standing is counted the way the map counts it, so a tentative one is neither weak nor strong
  useEffect(() => {
    if (loaded.status !== 'loaded') return;
    const { standing } = loaded.value.view;
    context.analytics.emit(
      'concept_map.viewed',
      { weak_count: standing.kind === 'asserted' && standing.state === 'weak' ? 1 : 0, strong_count: standing.kind === 'asserted' && standing.state === 'strong' ? 1 : 0, drill_down: true },
      { concept_identity_id: conceptIdentityId },
    );
  }, [loaded.status]);
  const view = loaded.status === 'loaded' ? loaded.value.view : null;
  const next = view === null || view.offset + view.responses.length >= view.total ? null : view.offset + view.limit;
  return (
    <main aria-label="Topic" className="qb-page">
      {view === null ? <h1>Your answers</h1> : <h1>{view.concept.name}</h1>}
      {loaded.status === 'loading' ? <p role="status">Opening your answers…</p> : null}
      {loaded.status === 'failed' ? <Failed message={loaded.message} again={loaded.again} /> : null}
      {view === null ? null : (
        <>
          {view.concept.path.length === 0 ? null : <p aria-label="Where it sits in the syllabus">{view.concept.path.join(SEPARATOR)}</p>}
          <p className="qb-standing" data-state={standingKind(view.standing)}>
            {standingLine(view.standing, view.evidenceCount, view.wrongCount)}
          </p>
          <PractiseButton main conceptIdentityId={conceptIdentityId} topicName={view.concept.name} label="Practise this topic" source="self" exam={loaded.status === 'loaded' ? loaded.value.exam : null} assessment={assessment} context={context} onOpen={onOpen} />
          <h2>Questions you answered</h2>
          <ol aria-label="Your answers, newest first" className="qb-rows" start={view.offset + 1}>
            {view.responses.map((answer, index) => (
              <li key={answer.evidenceId} className="qb-answered">
                <span>
                  {ago(answer.occurredAt, context.analytics.nowMs())} · {answer.outcome === 'correct' ? 'Right' : 'Wrong'}
                </span>
                <a href={screenHref({ practice: answer.attemptRef, question: answer.slotRef })} aria-label={`Open question ${view.offset + index + 1}`}>
                  Open the question
                </a>
              </li>
            ))}
          </ol>
          <div className="qb-tools">
            {view.offset === 0 ? null : <a href={screenHref({ topic: conceptIdentityId, from: Math.max(0, view.offset - view.limit) })}>Newer answers</a>}
            {next === null ? null : <a href={screenHref({ topic: conceptIdentityId, from: next })}>Earlier answers</a>}
          </div>
        </>
      )}
      <p className="qb-alone">
        <a href={screenHref({ map: true })}>Back to where you stand</a>
      </p>
    </main>
  );
}
