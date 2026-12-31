import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clientEnvelopeSchema, findPii } from '@questionbank/contracts/analytics';
import { NO_ANALYTICS, type ScreenAnalytics } from '../analytics/emitter.js';
import { analyticsRig, expectConforming } from '../testing/analytics-rig.js';
import { FakeApi, FakeLearningApi } from '../testing/fakes.js';
import { FakeProfileApi, scopedProfile } from '../testing/profile-fakes.js';
import { concept, conceptMap, mapped, PROFILE, unreachable } from '../testing/learning-fixtures.js';
import { expectNoDomainVocabulary } from '../testing/vocabulary.js';
import { ConceptMapScreen } from './ConceptMapScreen.js';

afterEach(cleanup);

const WEAK = { kind: 'asserted', state: 'weak', confidence: 0.6 } as const;
const STRONG = { kind: 'asserted', state: 'strong', confidence: 0.9 } as const;
const EARLY = { kind: 'tentative', leaning: 'weak', answersNeeded: 8 } as const;

function open(configure: (learning: FakeLearningApi) => void = () => undefined, analytics: ScreenAnalytics = NO_ANALYTICS, view_: 'standing' | 'chapters' = 'standing') {
  const learning = new FakeLearningApi();
  configure(learning);
  const assessment = new FakeApi({} as never, new Error('no key'));
  const profiles = new FakeProfileApi();
  profiles.profile = scopedProfile();
  const onOpen = vi.fn();
  const view = render(<ConceptMapScreen learning={learning} assessment={assessment} profiles={profiles} context={{ lastAttemptId: null, pageKey: 'p', analytics }} onOpen={onOpen} view={view_} />);
  return { learning, view, assessment, onOpen };
}
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('where the learner stands (M8-29, FR-STU-04)', () => {
  const rowsUnder = (title: string) => within(screen.getByRole('heading', { level: 3, name: title }).parentElement!).getAllByRole('listitem').map((item) => within(item).getByRole('link').textContent);

  it('puts what needs work first, then what is getting there, then what is strong, each row with its chapter and a way into its answers', async () => {
    open((l) => (l.map = conceptMap([mapped(1, STRONG), mapped(3, WEAK), mapped(2, { kind: 'asserted', state: 'developing', confidence: 0.7 })])));
    await screen.findByRole('heading', { level: 2, name: 'Physics' });
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Needs work', 'Getting there', 'Strong']);
    expect(rowsUnder('Strong')).toEqual(['Kinematics']);
    expect(screen.getByRole('link', { name: 'Ray optics' })).toHaveAttribute('href', `?topic=${concept(2)}`);
    expect(screen.getByRole('link', { name: 'Ray optics' }).closest('li')).toHaveTextContent('Optics');
    expect(screen.getByText('Needs work · 8 of 8 right')).toBeInTheDocument();
  });

  it('folds away a topic with too few answers, says how many it takes, and counts it as neither weak nor strong', async () => {
    open((l) => (l.map = conceptMap([mapped(1, EARLY, { evidenceCount: 2 }), mapped(3, WEAK)])));
    expect(await screen.findByText('Not enough answers yet (1)')).toBeInTheDocument();
    expect(screen.getByText('2 of 2 right · 6 more answers to be sure')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Your subjects' })).toHaveTextContent('Needs work 1 · Getting there 0 · Strong 0');
  });

  it('puts the topics with too few answers in order of the share wrong, the most wrong first', async () => {
    open((l) => (l.map = conceptMap([mapped(1, EARLY, { evidenceCount: 4, wrongCount: 1 }), mapped(2, EARLY, { evidenceCount: 2, wrongCount: 2 }), mapped(3, EARLY, { evidenceCount: 3, wrongCount: 0 })])));
    const list = (await screen.findByText('Not enough answers yet (3)')).parentElement!;
    expect(within(list).getAllByRole('link').map((link) => link.textContent)).toEqual(['Ray optics', 'Kinematics', 'Gravitation']);
  });

  it('says at the top how much of each subject has been started, in the order the papers list the subjects', async () => {
    const chapter = (nodeId: string, ids: string[]) => ({ nodeId, name: nodeId, conceptIdentityIds: ids });
    const syllabus = [{ nodeId: 'c', name: 'Chemistry', chapters: [chapter('Bonding', [concept(8)])] }, { nodeId: 'p', name: 'Physics', chapters: [chapter('Mechanics', [concept(9), concept(1), concept(3)])] }];
    open((l) => (l.map = conceptMap([mapped(1, WEAK)], { syllabus })));
    const lines = within(await screen.findByRole('list', { name: 'Your subjects' })).getAllByRole('listitem');
    expect(lines.map((line) => line.querySelector('strong')!.textContent)).toEqual(['Physics', 'Chemistry']);
    expect(lines[0]).toHaveTextContent('1 of 2 topics started');
    expect(lines[1]).toHaveTextContent('0 of 1 topics started');
    expect(screen.getByRole('navigation', { name: 'Subject' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Chemistry' })).toHaveAttribute('href', '?map=1&subject=c');
  });

  it('marks a topic outside the chapters the learner said they have studied, and still shows it', async () => {
    open((l) => (l.map = conceptMap([mapped(1, WEAK, { inDeclaredScope: true }), mapped(2, WEAK, { inDeclaredScope: false }), mapped(3, WEAK, { inDeclaredScope: null })])));
    await screen.findByRole('heading', { level: 3, name: 'Needs work' });
    expect(screen.getAllByText('Not in the chapters you told us you have studied.')).toHaveLength(1);
    expect(rowsUnder('Needs work')).toHaveLength(3);
  });

  it('keeps a topic that sits at the top of the syllabus', async () => {
    open((l) => (l.map = conceptMap([{ ...mapped(1, WEAK), path: [], name: 'Physics' }])));
    expect(await screen.findByRole('region', { name: 'Other' })).toBeInTheDocument();
  });

  it('says plainly that nothing has been answered yet', async () => {
    open((l) => (l.map = conceptMap([], { unassessedCount: 12 })));
    expect(await screen.findByText(/You have not answered anything yet/u)).toBeInTheDocument();
    expect(screen.queryByText(/not started yet/u)).toBeNull();
  });

  it('says it is opening, and says plainly when it could not', async () => {
    open((l) => (l.map = unreachable()));
    expect(screen.getByRole('status')).toHaveTextContent('Opening your progress');
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to fetch');
  });

  it('shows a learner nothing in our vocabulary, whatever the map holds', async () => {
    const { view } = open((l) => (l.map = conceptMap([mapped(1, WEAK, { inDeclaredScope: false }), mapped(2, EARLY), mapped(3, STRONG)], { unassessedCount: 4 })));
    await screen.findByRole('region', { name: 'Physics' });
    expectNoDomainVocabulary(view.container);
    cleanup();
    const empty = open((l) => (l.map = conceptMap([], { unassessedCount: 4 })));
    await screen.findByText(/not answered anything yet/u);
    expectNoDomainVocabulary(empty.view.container);
    cleanup();
    const failed = open((l) => (l.map = unreachable()));
    await screen.findByRole('alert');
    expectNoDomainVocabulary(failed.view.container);
  });

  it('has no accessibility violation', async () => {
    const { view } = open((l) => (l.map = conceptMap([mapped(1, WEAK, { inDeclaredScope: false }), mapped(2, EARLY), mapped(3, STRONG)])));
    await screen.findByRole('region', { name: 'Physics' });
    expect((await axe.run(view.container)).violations.map((violation) => violation.id)).toEqual([]);
  });

  describe('what it says happened (M8-29)', () => {
    it('says the map was viewed, once, counting the weak and the strong that are stated and not the ones that are early', async () => {
      const { analytics, sent } = analyticsRig();
      const first = open((l) => (l.map = conceptMap([mapped(1, WEAK), mapped(2, WEAK), mapped(3, STRONG), mapped(3, EARLY)])), analytics);
      await screen.findByRole('region', { name: 'Physics' });
      await settle();
      expect(sent.map((event) => event.event_name)).toEqual(['concept_map.viewed']);
      expect(sent[0]!.payload).toEqual({ weak_count: 2, strong_count: 1, drill_down: false });
      expectConforming(sent);
      expect(first.learning.calls).toEqual(['getConceptMap']);
    });

    it('says nothing while it is loading or after it failed, and emits only an event the contract accepts with no personal data in it', async () => {
      const failing = analyticsRig();
      open((l) => (l.map = unreachable()), failing.analytics);
      await screen.findByRole('alert');
      await settle();
      expect(failing.sent).toEqual([]);
      cleanup();
      const { analytics, sent } = analyticsRig();
      open((l) => (l.map = conceptMap([mapped(1, WEAK)])), analytics);
      await screen.findByRole('region', { name: 'Physics' });
      await settle();
      for (const event of sent) {
        expect(clientEnvelopeSchema.safeParse(event).success, event.event_name).toBe(true);
        expect(findPii(event), event.event_name).toEqual([]);
      }
    });
  });
});

describe('a learner chooses what to practise', () => {
  const syllabus = [{ nodeId: 's1', name: 'Physics', chapters: [{ nodeId: 'c1', name: 'Mechanics', conceptIdentityIds: [concept(9), concept(1)] }, { nodeId: 'c2', name: 'Optics', conceptIdentityIds: [concept(2)] }] }];
  const map = () => conceptMap([mapped(1, WEAK)], { syllabus });

  it('offers every chapter on the practice page, started or not, each button named for what it practises', async () => {
    open((l) => (l.map = map()), NO_ANALYTICS, 'chapters');
    expect(await screen.findByRole('button', { name: 'Practise Mechanics' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start Optics' })).toBeInTheDocument();
  });

  it('makes a run about all of a chapter\'s topics, and nothing else, and opens it', async () => {
    const { assessment, onOpen } = open((l) => (l.map = map()), NO_ANALYTICS, 'chapters');
    await userEvent.click(await screen.findByRole('button', { name: 'Practise Mechanics' }));
    await vi.waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    expect(assessment.practiceRequests.map((sent) => [sent.request.examProfileVersionId, sent.request.conceptIdentityIds])).toEqual([[PROFILE, [concept(9), concept(1)]]]);
  });

  it('makes a run about the one topic whose button was pressed', async () => {
    const { assessment, onOpen } = open((l) => (l.map = map()));
    await userEvent.click(await screen.findByRole('button', { name: 'Practise Kinematics' }));
    await vi.waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    expect(assessment.practiceRequests.map((sent) => sent.request.conceptIdentityIds)).toEqual([[concept(1)]]);
  });
});

describe('where the learner stands, chapters not started', () => {
  it('lists them under their subject, each with Start, and a topic answered on with Practise', async () => {
    const syllabus = [{ nodeId: 's1', name: 'Physics', chapters: [{ nodeId: 'c1', name: 'Mechanics', conceptIdentityIds: [concept(9), concept(1)] }, { nodeId: 'c2', name: 'Optics', conceptIdentityIds: [concept(2)] }] }];
    open((l) => (l.map = conceptMap([mapped(1, WEAK)], { syllabus })));
    expect(await screen.findByRole('button', { name: 'Practise Kinematics' })).toBeInTheDocument();
    expect(screen.getByText('Chapters not started (1)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start Optics' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mechanics$/u })).toBeNull();
  });

  it('opens the topics without enough answers where they are all there is to show', async () => {
    open((l) => (l.map = conceptMap([mapped(1, EARLY, { evidenceCount: 2, wrongCount: 1 })])));
    const folded = (await screen.findByText('Not enough answers yet (1)')).closest('details')!;
    expect(folded.open).toBe(true);
    expect(screen.getByText('1 of 2 right · 6 more answers to be sure')).toBeVisible();
  });
});

describe('a map whose profile read is refused', () => {
  it('says so and offers to ask again, and never says there is no exam', async () => {
    const learning = new FakeLearningApi();
    learning.map = conceptMap([mapped(1, WEAK)]);
    const profiles = Object.assign(new FakeProfileApi(), { profile: scopedProfile(), refusedReads: true });
    render(<ConceptMapScreen learning={learning} assessment={new FakeApi({} as never, new Error('no key'))} profiles={profiles} context={{ lastAttemptId: null, pageKey: 'p', analytics: NO_ANALYTICS }} onOpen={() => undefined} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t load this.');
    expect(screen.queryByRole('note')).toBeNull();
    profiles.refusedReads = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('link', { name: 'Kinematics' })).toBeInTheDocument();
  });
});
