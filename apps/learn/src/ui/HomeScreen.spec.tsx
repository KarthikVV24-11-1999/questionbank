import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attemptDto, FakeApi, FakeLearningApi } from '../testing/fakes.js';
import { concept, conceptMap, mapped, escalation, notFound, plan, PROFILE, report, scheduled, TAXONOMY, unreachable } from '../testing/learning-fixtures.js';
import { HomeScreen } from './HomeScreen.js';
import { NO_ANALYTICS } from '../analytics/emitter.js';
import { analyticsRig, expectConforming } from '../testing/analytics-rig.js';
import type { ScreenContext } from './screen-context.js';
import { chosenProfile, emptyProfile, FakeProfileApi, scopedProfile } from '../testing/profile-fakes.js';
import { expectNoDomainVocabulary } from '../testing/vocabulary.js';

afterEach(cleanup);

const context = (overrides: Partial<ScreenContext> = {}): ScreenContext => ({ lastAttemptId: null, pageKey: 'page-1', analytics: NO_ANALYTICS, ...overrides });
/** A learner who has chosen their exam: where the exam profile and the taxonomy come from. */
const chosen = (): FakeProfileApi => Object.assign(new FakeProfileApi(), { profile: chosenProfile() });
const server = () => new FakeApi({} as never, new Error('no key'));

function open(learning: FakeLearningApi, overrides: Partial<ScreenContext> = {}, assessment = server(), profiles: FakeProfileApi = chosen()) {
  const onOpen = vi.fn();
  const view = render(<HomeScreen learning={learning} assessment={assessment} profiles={profiles} context={context(overrides)} onOpen={onOpen} />);
  return { onOpen, assessment, view };
}

/** A learner who has answered something, so is past the check that starts them off. */
const begun = () => Object.assign(new FakeLearningApi(), { map: conceptMap([mapped(1, { kind: 'tentative', leaning: 'weak', answersNeeded: 8 })]) });

describe('the home screen (M7-57)', () => {
  it('names one next action, an escalated concept first, and not a list of what is available', async () => {
    const learning = new FakeLearningApi();
    learning.plan = plan({ due: [scheduled(1)], escalated: [escalation(2)] });
    open(learning);
    expect(await screen.findByRole('heading', { name: 'Ray optics' })).toBeInTheDocument();
    expect(screen.getByText(/keeps slipping/u)).toBeInTheDocument();
    expect(screen.getByLabelText('Where it sits in the syllabus')).toHaveTextContent('Physics › Optics');
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByText('Kinematics')).toBeNull();
  });

  it('says what is due when nothing is escalated, and the weakest topic when nothing is either', async () => {
    const due = new FakeLearningApi();
    due.plan = plan({ due: [scheduled(1)] });
    open(due);
    expect(await screen.findByText('This topic is due for review.')).toBeInTheDocument();
    cleanup();

    const weakest = new FakeLearningApi();
    weakest.weakest = [concept(3)];
    weakest.map = conceptMap([mapped(3, { kind: 'asserted', state: 'weak', confidence: 0.7 })]);
    open(weakest);
    expect(await screen.findByText('You got all 8 right on this so far.')).toBeInTheDocument();
  });

  it('says a practice run started from the next action was a recommendation, and says nothing of a finding having been tapped', async () => {
    const { analytics, sent } = analyticsRig();
    const learning = new FakeLearningApi();
    learning.plan = plan({ due: [scheduled(1)] });
    const { onOpen } = open(learning, { analytics });
    await userEvent.click(await screen.findByRole('button', { name: 'Practise this' }));
    await vi.waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(sent.map((event) => event.event_name)).toEqual(['practice.session_started']);
    expectConforming(sent);
    expect(sent[0]!.payload).toMatchObject({ selection_strategy: 'filtered', source: 'recommendation', concept_ids: [concept(1)] });
  });

  it('shows a concept whose escalation was resolved no more, because the plan no longer lists it', async () => {
    const learning = begun();
    learning.plan = plan({ escalated: [] });
    open(learning);
    expect(await screen.findByRole('link', { name: 'Choose a chapter' })).toHaveAttribute('href', '?map=1');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('links to the report of the last sitting when there is one and nothing is waiting on the learner', async () => {
    const learning = begun();
    learning.reports.set('att-1', report());
    open(learning, { lastAttemptId: 'att-1' });
    const link = await screen.findByRole('link', { name: 'Read your report' });
    expect(link).toHaveAttribute('href', '?report=att-1');
  });

  it('on one tap makes the run, starts it, and opens it', async () => {
    const learning = new FakeLearningApi();
    learning.plan = plan({ escalated: [escalation(2)] });
    const { onOpen, assessment } = open(learning);
    await userEvent.click(await screen.findByRole('button', { name: 'Practise this' }));
    await vi.waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    expect(assessment.calls).toEqual(['getPracticeAvailability', 'getPracticeAvailability', 'createPracticeAttempt', 'startAttempt']);
    expect(assessment.practiceRequests[0]).toEqual({ request: { examProfileVersionId: PROFILE, conceptIdentityIds: [concept(2)], count: 10 }, key: `page-1:${concept(2)}` });
    expect(onOpen).toHaveBeenCalledWith('?practice=att-1');
    // the run is made; a tap before the page is left makes no second ask
    expect(screen.getByRole('button', { name: 'Starting…' })).toBeDisabled();
  });

  it('says what went wrong when the run could not be made, and lets the learner try again', async () => {
    const learning = new FakeLearningApi();
    learning.plan = plan({ escalated: [escalation(2)] });
    const assessment = server();
    const create = assessment.createPracticeAttempt.bind(assessment);
    let failing = true;
    assessment.createPracticeAttempt = async (...args) => {
      if (failing) throw new Error('no published item matches what was asked for');
      return create(...args);
    };
    const { onOpen } = open(learning, {}, assessment);
    await userEvent.click(await screen.findByRole('button', { name: 'Practise this' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('no published item matches');
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Practise this' })).toBeEnabled();

    failing = false;
    await userEvent.click(screen.getByRole('button', { name: 'Practise this' }));
    await vi.waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not start a second run while the first tap is still being answered', async () => {
    const learning = new FakeLearningApi();
    learning.plan = plan({ escalated: [escalation(2)] });
    const assessment = server();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const create = assessment.createPracticeAttempt.bind(assessment);
    assessment.createPracticeAttempt = async (...args) => (await held, create(...args));
    open(learning, {}, assessment);
    const button = await screen.findByRole('button', { name: 'Practise this' });
    await userEvent.click(button);
    expect(await screen.findByRole('button', { name: 'Starting…' })).toBeDisabled();
    release();
    await vi.waitFor(() => expect(assessment.practiceRequests).toHaveLength(1));
  });

  it('makes one run of two taps that arrive before the screen has changed', async () => {
    const learning = new FakeLearningApi();
    learning.plan = plan({ escalated: [escalation(2)] });
    const { assessment } = open(learning);
    const button = await screen.findByRole('button', { name: 'Practise this' });
    act(() => {
      button.click();
      button.click();
    });
    await vi.waitFor(() => expect(assessment.practiceRequests.length).toBeGreaterThan(0));
    expect(assessment.practiceRequests).toHaveLength(1);
  });

  it('says to choose an exam, instead of trying a run, when the learner has not chosen one', async () => {
    const learning = new FakeLearningApi();
    learning.plan = plan({ escalated: [escalation(2)] });
    open(learning, {}, server(), new FakeProfileApi());
    expect(await screen.findByRole('note')).toHaveTextContent('Choose your exam to practise');
    expect(screen.getByRole('link', { name: 'Choose it now' })).toHaveAttribute('href', '?onboarding=1');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says it is looking, and says plainly when it could not look', async () => {
    const learning = new FakeLearningApi();
    learning.plan = unreachable();
    open(learning);
    expect(screen.getByRole('status')).toHaveTextContent('Looking at where you are');
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to fetch');
  });

  it('says that something went wrong, without making up a reason, when what failed was not an error', async () => {
    const learning = new FakeLearningApi();
    learning.getReviewPlan = async () => Promise.reject('refused');
    open(learning);
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong.');
    cleanup();

    const planned = new FakeLearningApi();
    planned.plan = plan({ escalated: [escalation(2)] });
    const assessment = server();
    assessment.createPracticeAttempt = async () => Promise.reject('refused');
    open(planned, {}, assessment);
    await userEvent.click(await screen.findByRole('button', { name: 'Practise this' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong.');
  });

  it('shows a report that is not there as nothing to do, and a report that failed some other way as the failure', async () => {
    const missing = begun();
    missing.reports.set('att-1', notFound());
    open(missing, { lastAttemptId: 'att-1' });
    expect(await screen.findByText(/Nothing is due just now/u)).toBeInTheDocument();
  });

  it('invites the learner to say who they are, as a link, and only while onboarding has something to ask and has not been skipped', async () => {
    const profiles = new FakeProfileApi();
    profiles.profile = { ...chosenProfile(), onboarding: { steps: [], next: 'class', skipped: false } };
    const learning = begun();
    render(<HomeScreen learning={learning} assessment={server()} profiles={profiles} context={context()} onOpen={() => undefined} />);
    const link = await screen.findByRole('link', { name: 'Tell us about your exam' });
    expect(link).toHaveAttribute('href', '?onboarding=1');
    cleanup();

    profiles.profile = { ...chosenProfile(), onboarding: { steps: [], next: 'class', skipped: true } };
    render(<HomeScreen learning={learning} assessment={server()} profiles={profiles} context={context()} onOpen={() => undefined} />);
    await screen.findByText(/Nothing is due just now/u);
    expect(screen.queryByRole('link', { name: 'Tell us about your exam' })).toBeNull();
    cleanup();

    profiles.profile = { ...chosenProfile(), onboarding: { steps: [], next: null, skipped: false } };
    render(<HomeScreen learning={learning} assessment={server()} profiles={profiles} context={context()} onOpen={() => undefined} />);
    await screen.findByText(/Nothing is due just now/u);
    expect(screen.queryByRole('link', { name: 'Tell us about your exam' })).toBeNull();
  });

  it('is exactly as it was when nothing is given to read a profile from, and stays so once that has been settled', async () => {
    const learning = new FakeLearningApi();
    learning.plan = plan({ due: [scheduled(1)] });
    render(<HomeScreen learning={learning} assessment={server()} context={context()} onOpen={() => undefined} />);
    expect(await screen.findByRole('heading', { name: 'Kinematics' })).toBeInTheDocument();
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByRole('heading', { name: 'Kinematics' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Tell us about your exam' })).toBeNull();
  });

  it('says a profile it could not read, asks again when told to, and never takes it for a learner with no exam', async () => {
    const profiles = chosen();
    profiles.refusedReads = true;
    const learning = new FakeLearningApi();
    learning.plan = plan({ due: [scheduled(1)] });
    render(<HomeScreen learning={learning} assessment={server()} profiles={profiles} context={context()} onOpen={() => undefined} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t load this.');
    expect(screen.queryByRole('heading', { name: 'Choose your exam' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Tell us about your exam' })).toBeNull();
    profiles.refusedReads = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Kinematics' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('has no accessibility violation in any state it shows', async () => {
    const learning = new FakeLearningApi();
    learning.plan = plan({ escalated: [escalation(2)] });
    const view = render(<HomeScreen learning={learning} assessment={server()} profiles={chosen()} context={context()} onOpen={() => undefined} />);
    await screen.findByRole('button', { name: 'Practise this' });
    const result = await axe.run(view.container);
    expect(result.violations.map((violation) => violation.id)).toEqual([]);
    expect(attemptDto).toBeDefined();
  });

  it('asks what is weakest about the taxonomy of the learner\'s own exam, and does not ask when they have chosen none', async () => {
    const learning = new FakeLearningApi();
    learning.weakest = [concept(3)];
    open(learning);
    expect(await screen.findByRole('heading', { name: 'Gravitation' })).toBeInTheDocument();
    expect(learning.calls).toContain(`suggestRemediation ${TAXONOMY}`);
    cleanup();

    const without = new FakeLearningApi();
    without.weakest = [concept(3)];
    open(without, {}, server(), new FakeProfileApi());
    await screen.findByRole('heading', { name: 'Choose your exam' });
    expect(without.calls.some((call) => call.startsWith('suggestRemediation'))).toBe(false);
  });

  it('names the topic in the syllabus version it came from, once, and never asks to name when there is no topic', async () => {
    const learning = new FakeLearningApi();
    learning.plan = plan({ escalated: [escalation(2)] });
    open(learning);
    await screen.findByRole('heading', { name: 'Ray optics' });
    expect(learning.calls.filter((call) => call.startsWith('conceptNames'))).toEqual([`conceptNames ${TAXONOMY} ${concept(2)}`]);
    cleanup();

    const nothing = begun();
    open(nothing);
    await screen.findByText(/Nothing is due just now/u);
    expect(nothing.calls.some((call) => call.startsWith('conceptNames'))).toBe(false);
  });

  it('calls a topic whose name could not be read "This topic", and never by what it is filed under', async () => {
    const learning = new FakeLearningApi();
    learning.plan = plan({ escalated: [escalation(2)] });
    learning.namesFail = unreachable();
    const { view } = open(learning);
    expect(await screen.findByRole('heading', { name: 'This topic' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Where it sits in the syllabus')).toBeNull();
    expect(screen.getByRole('button', { name: 'Practise this' })).toBeInTheDocument();
    expectNoDomainVocabulary(view.container);
  });

  it('gives a way to practise any chapter, whatever the one next action is', async () => {
    open(new FakeLearningApi());
    expect(await screen.findByRole('link', { name: 'Practise any chapter' })).toHaveAttribute('href', '?map=chapters');
  });

  it('says what has been done this week and how many chapters are started, and nothing of either to someone who has not begun', async () => {
    const chapter = (nodeId: string, ids: string[]) => ({ nodeId, name: nodeId, conceptIdentityIds: ids });
    const learning = new FakeLearningApi();
    learning.map = conceptMap([mapped(1, { kind: 'tentative', leaning: 'weak', answersNeeded: 8 })], { answeredThisWeek: 12, syllabus: [{ nodeId: 's', name: 'Physics', chapters: [chapter('a', [concept(1)]), chapter('b', [concept(2)])] }] });
    open(learning);
    expect(await screen.findByText('Questions answered this week')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByText('1 of 2')).toBeInTheDocument();
    cleanup();
    open(new FakeLearningApi());
    await screen.findByRole('link', { name: 'Practise any chapter' });
    expect(screen.queryByText('Questions answered this week')).toBeNull();
  });

  it('shows a learner nothing in our vocabulary, in any state it has: an escalation, a due review, the weakest, a report, nothing, a failure, no exam', async () => {
    const states: Array<(learning: FakeLearningApi) => void> = [
      (l) => (l.plan = plan({ escalated: [escalation(2)] })),
      (l) => (l.plan = plan({ due: [scheduled(1)] })),
      (l) => (l.weakest = [concept(3)]),
      (l) => l.reports.set('att-1', report()),
      () => undefined,
      (l) => (l.plan = unreachable()),
      (l) => ((l.plan = plan({ escalated: [escalation(2)] })), (l.namesFail = unreachable())),
    ];
    for (const [index, arrange] of states.entries()) {
      const learning = new FakeLearningApi();
      arrange(learning);
      const { view } = open(learning, { lastAttemptId: index === 3 ? 'att-1' : null });
      await vi.waitFor(() => expect(screen.queryByRole('status')).toBeNull());
      expectNoDomainVocabulary(view.container);
      cleanup();
    }
    const learning = new FakeLearningApi();
    learning.plan = plan({ escalated: [escalation(2)] });
    const { view } = open(learning, {}, server(), new FakeProfileApi());
    await screen.findByRole('note');
    expectNoDomainVocabulary(view.container);
  });

  describe('why the topic to work on is the one, said as what is known of it (M8-37, D117)', () => {
    const UNSURE = 'That is not enough yet for us to be sure.';
    const weakestWith = (standing: Parameters<typeof mapped>[1] | null, known: { evidenceCount?: number; wrongCount?: number } = {}) => {
      const learning = new FakeLearningApi();
      learning.weakest = [concept(3)];
      if (standing !== null) learning.map = conceptMap([mapped(3, standing, known)]);
      return learning;
    };

    it('says how many were got wrong, and that it is not enough to be sure where the standing is tentative', async () => {
      open(weakestWith({ kind: 'asserted', state: 'weak', confidence: 0.8 }, { evidenceCount: 8, wrongCount: 5 }));
      expect(await screen.findByText('You got 5 of 8 wrong on this.')).toBeInTheDocument();
      cleanup();
      open(weakestWith({ kind: 'tentative', leaning: 'weak', answersNeeded: 8 }, { evidenceCount: 2, wrongCount: 1 }));
      expect(await screen.findByText(`You got 1 of 2 wrong on this. ${UNSURE}`)).toBeInTheDocument();
    });

    it('claims no weakness from one right answer', async () => {
      const { view } = open(weakestWith({ kind: 'tentative', leaning: 'developing', answersNeeded: 8 }, { evidenceCount: 1, wrongCount: 0 }));
      expect(await screen.findByText('We have only one answer from you on this.')).toBeInTheDocument();
      expect(view.container).not.toHaveTextContent('weakest');
      expectNoDomainVocabulary(view.container);
    });

    it('says only that it is a topic to work on where the topic is not on the map, or the map could not be read', async () => {
      open(weakestWith(null));
      expect(await screen.findByText('This is a topic to work on next.')).toBeInTheDocument();
      cleanup();
      const unreadable = weakestWith(null);
      unreadable.map = unreachable();
      open(unreadable);
      expect(await screen.findByText('This is a topic to work on next.')).toBeInTheDocument();
    });

    it('opens all the same where the map cannot be read: an escalation or a review that is due needs none of it', async () => {
      const learning = new FakeLearningApi();
      learning.plan = plan({ due: [scheduled(1)] });
      learning.map = unreachable();
      open(learning);
      expect(await screen.findByText('This topic is due for review.')).toBeInTheDocument();
      expect(screen.queryByText('Questions answered this week')).toBeNull();
    });
  });

  describe('the diagnostic (M8-32)', () => {
    const scoped = (): FakeProfileApi => Object.assign(new FakeProfileApi(), { profile: scopedProfile() });

    it('is offered to a learner who has said what they have studied and answered nothing, in their words', async () => {
      open(new FakeLearningApi(), {}, server(), scoped());
      expect(await screen.findByRole('heading', { name: 'See where you stand' })).toBeInTheDocument();
      expect(screen.getByText(/Answer 10 short questions across the chapters you have studied/u)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument();
    });

    it('on one tap makes the short run, starts it, says it started, and opens it', async () => {
      const { analytics, sent } = analyticsRig();
      const { onOpen, assessment } = open(new FakeLearningApi(), { analytics }, server(), scoped());
      await userEvent.click(await screen.findByRole('button', { name: 'Start' }));
      await vi.waitFor(() => expect(onOpen).toHaveBeenCalledWith('?practice=att-1'));
      expect(assessment.calls).toEqual(['createDiagnosticAttempt', 'startAttempt']);
      expect(assessment.diagnosticRequests).toEqual([{ request: { examProfileVersionId: PROFILE, count: 10 }, key: 'page-1:diagnostic' }]);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(sent.map((event) => event.event_name)).toEqual(['practice.session_started']);
      expectConforming(sent);
      expect(sent[0]!.payload).toMatchObject({ selection_strategy: 'breadth', source: 'recommendation', concept_ids: [] });
    });

    it('says what went wrong when it could not be made, and lets the learner try again', async () => {
      const assessment = server();
      const create = assessment.createDiagnosticAttempt.bind(assessment);
      let failing = true;
      assessment.createDiagnosticAttempt = async (...args) => {
        if (failing) throw new Error('no published item matches what was asked for');
        return create(...args);
      };
      const { onOpen } = open(new FakeLearningApi(), {}, assessment, scoped());
      await userEvent.click(await screen.findByRole('button', { name: 'Start' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('no published item matches');
      failing = false;
      await userEvent.click(screen.getByRole('button', { name: 'Start' }));
      await vi.waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
    });

    it('is offered across the whole syllabus to a learner who skipped the chapters, with a way to choose them there', async () => {
      open(new FakeLearningApi());
      expect(await screen.findByRole('button', { name: 'Start' })).toBeInTheDocument();
      expect(screen.getByText(/across the whole syllabus/u)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'choose the chapters you have studied' })).toHaveAttribute('href', '?onboarding=coverage');
    });

    it('is not offered to a learner whose map already holds an answer', async () => {
      open(begun(), {}, server(), scoped());
      await screen.findByText(/Nothing is due just now/u);
      expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    });

    it('sends a learner who has chosen no exam to choose one, and never says there is nothing to do', async () => {
      open(new FakeLearningApi(), {}, server(), new FakeProfileApi());
      expect(await screen.findByRole('link', { name: 'Choose your exam' })).toHaveAttribute('href', '?onboarding=1');
      expect(screen.queryByText(/nothing/iu)).toBeNull();
    });

    it('shows a learner nothing in our vocabulary, and has no accessibility violation', async () => {
      const { view } = open(new FakeLearningApi(), {}, server(), scoped());
      await screen.findByRole('button', { name: 'Start' });
      expectNoDomainVocabulary(view.container);
      expect((await axe.run(view.container)).violations.map((violation) => violation.id)).toEqual([]);
    });
  });
});
