import type { ReactNode } from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootPractice } from '../bootstrap.js';
import { aRig, attemptWithLogDto, FakeApi, FakeLearningApi } from '../testing/fakes.js';
import { aRunDocument, aSigner, encode, slotIds } from '../testing/signed-package.js';
import { PracticeScreen } from './PracticeScreen.js';
import { expectNoDomainVocabulary } from '../testing/vocabulary.js';
import { analyticsRig, expectConforming } from '../testing/analytics-rig.js';
import { createVerdictReporter } from '../practice/verdict-events.js';
import { QUESTIONS_ADDED } from './PracticeScreen.js';
import { GaveUpWaiting } from '../api/within-time.js';
import { concept, pace, plan, scheduled, TAXONOMY } from '../testing/learning-fixtures.js';
import { chosenProfile, FakeProfileApi } from '../testing/profile-fakes.js';
import { HEADLINES, NOT_QUITE } from './AfterCheck.js';

afterEach(cleanup);

const signer = aSigner();
const key = { keyId: signer.keyId, publicKey: signer.publicKey };
const signedRun = () => {
  const bytes = encode(aRunDocument());
  return { bytes, ...signer.sign(bytes), keyId: signer.keyId };
};
const RUN = attemptWithLogDto({ attemptId: 'run-1', mode: 'practice', formId: null, sessionRef: null, shiftId: null, durationMs: null, windowClosesAt: null, deadline: null, state: 'in_progress', slotCount: 3, selectionStrategy: 'filtered' });

function sit(over: { api?: FakeApi; learning?: FakeLearningApi; profiles?: FakeProfileApi; starting?: boolean; disk?: ReturnType<typeof aRig>['records']; openQuestion?: string; header?: ReactNode } = {}) {
  const rig = aRig();
  // a page opened over a disk another page wrote: what a reload finds
  if (over.disk !== undefined) {
    for (const [id, meta] of over.disk.attempts) rig.records.attempts.set(id, meta);
    for (const [id, rows] of over.disk.rows) rig.records.rows.set(id, new Map(rows));
    rig.records.activeId = over.disk.activeId;
  }
  const events = analyticsRig();
  const opened = vi.fn();
  let booted: Awaited<ReturnType<typeof bootPractice>> | null = null;
  const api = over.api ?? new FakeApi(signedRun(), key);
  if (over.api === undefined) {
    api.practicePackageResponse = signedRun();
    api.stored = RUN;
  }
  const learning = over.learning ?? new FakeLearningApi();
  const ticks: Array<() => void> = [];
  let online: () => void = () => undefined;
  const view = render(
    <PracticeScreen
      boot={async () => (booted = await bootPractice({ api, ports: rig.ports, attemptId: 'run-1', deviceRef: 'phone' }))}
      every={(_ms, fn) => (ticks.push(fn), () => undefined)}
      onOnline={(fn) => ((online = fn), () => undefined)}
      assessment={api}
      learning={learning}
      {...(over.profiles === undefined ? {} : { profiles: over.profiles })}
      {...(over.starting === true ? { starting: { assessment: api, context: { lastAttemptId: null, pageKey: 'page', analytics: events.analytics } } } : {})}
      attemptId="run-1"
      {...(over.openQuestion === undefined ? {} : { openQuestion: over.openQuestion })}
      {...(over.header === undefined ? {} : { header: over.header })}
      told={createVerdictReporter(events.analytics, 'run-1')}
      onOpen={opened}
    />,
  );
  return { view, rig, api, learning, events, opened, session: () => (booted as Extract<NonNullable<typeof booted>, { kind: 'ready' }>).session, pump: () => act(async () => void (await Promise.all(ticks.map((tick) => tick())))), comeBack: () => act(async () => online()) };
}

describe('the practice run is sat (M8-24, D87)', () => {
  it('shows the first question of the run, with no clock and a way to put the run down', async () => {
    sit();
    expect(await screen.findByRole('region', { name: 'Question 1' })).toBeInTheDocument();
    expect(screen.queryByRole('timer')).toBeNull();
    expect(screen.getByRole('link', { name: 'Save and exit' })).toHaveAttribute('href', '?');
    expect(screen.queryByText(/cannot be shown in the app yet/u)).toBeNull();
    expect(screen.getByRole('button', { name: 'Finish' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /submit paper/iu })).toBeNull();
  });

  it('puts an answer into the response log the paper\'s go into, and sends it through the attempt routes', async () => {
    const { rig, pump } = sit();
    await userEvent.click(await screen.findByRole('radio', { name: /option b/iu }));
    await rig.records.settle();
    const row = [...(rig.records.rows.get('run-1')?.values() ?? [])].find((entry) => entry.event.kind === 'select');
    expect(row?.event).toMatchObject({ slot: slotIds[0], answer: 'b' });
    expect(rig.records.peek('run-1')).toMatchObject({ attemptId: 'run-1', deadline: null, formId: null });
    await pump();
    expect([...rig.transport.stored.values()].some((event) => (event as { answer?: string }).answer === 'b')).toBe(true);
  });

  it('is finished through the attempt routes after a confirmation, and says it is over and where to go', async () => {
    const { rig } = sit();
    await userEvent.click(await screen.findByRole('radio', { name: /option b/iu }));
    await userEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('2 questions are not answered');
    await userEvent.click(screen.getByRole('button', { name: 'Yes, submit' }));
    await vi.waitFor(() => expect(rig.transport.submissions).toEqual([{ reason: 'manual', key: 'submission:run-1' }]));
    expect(await screen.findByRole('link', { name: 'Back to what to do next' })).toHaveAttribute('href', '?');
  });

  it('loses no answer when the run is begun online and finished with the connection gone: the answers are on the device and the send waits', async () => {
    const { rig, pump, comeBack } = sit();
    await screen.findByRole('region', { name: 'Question 1' });
    rig.transport.online = false;
    await userEvent.click(screen.getByRole('radio', { name: /option b/iu }));
    await userEvent.click(screen.getByRole('button', { name: /^Question 2/u }));
    await userEvent.click(screen.getByRole('radio', { name: /option c/iu }));
    await rig.records.settle();
    await pump();
    expect(rig.transport.stored.size).toBe(0);
    // on the device, committed
    const held = [...(rig.records.rows.get('run-1')?.values() ?? [])].map((row) => row.event).filter((event) => event.kind === 'select');
    expect(held.map((event) => [event.slot, event.answer])).toEqual([[slotIds[0], 'b'], [slotIds[1], 'c']]);

    rig.transport.online = true;
    await comeBack();
    await pump();
    const sent = [...rig.transport.stored.values()].filter((event) => (event as { kind: string }).kind === 'select').map((event) => (event as { answer: string }).answer);
    expect(sent.sort()).toEqual(['b', 'c']);
  });

  it('says why when it cannot be opened: a package that does not verify, a run that is not the learner\'s', async () => {
    const api = new FakeApi(signedRun(), key);
    const response = signedRun();
    const tampered = Uint8Array.from(response.bytes);
    tampered[30] = tampered[30]! ^ 0x01;
    api.practicePackageResponse = { ...response, bytes: tampered, digest: aSigner().sign(tampered).digest };
    sit({ api });
    expect(await screen.findByRole('alert')).toHaveTextContent('did not pass its check');
    cleanup();

    const gone = new FakeApi(signedRun(), key);
    gone.practicePackageResponse = Object.assign(new Error('no attempt of yours with that id'), { problem: { status: 404 } });
    sit({ api: gone });
    expect(await screen.findByRole('alert')).toHaveTextContent('no attempt of yours');
  });

  it('has no accessibility violation sat', async () => {
    sit();
    await screen.findByRole('region', { name: 'Question 1' });
    const result = await axe.run(document.body);
    expect(result.violations.map((violation) => violation.id)).toEqual([]);
  });

  it('shows a learner nothing in our vocabulary: the question, the palette, the confirmation and the end', async () => {
    const { view } = sit();
    await screen.findByRole('region', { name: 'Question 1' });
    expectNoDomainVocabulary(view.container);
    await userEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expectNoDomainVocabulary(view.container);
    await userEvent.click(screen.getByRole('button', { name: 'Yes, submit' }));
    await screen.findByRole('link', { name: 'Back to what to do next' });
    expectNoDomainVocabulary(view.container);
  });
});

const text = (value: string) => ({
  schemaVersion: 1,
  blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value, marks: [] }] }],
});
/** The solution the server serves for the first question, with an analysis for option c (the trap), one for option d, a method and another approach. */
const aSolution = (depth: 'basic' | 'full', slot: string = slotIds[0]!) => ({
  attemptId: 'run-1',
  slotId: slot,
  itemVersionId: 'v',
  solutionVersionId: 's',
  depth,
  sections: [
    ...(depth === 'full'
      ? [
          {
            kind: 'why_wrong' as const,
            analyses: [
              {
                optionId: 'c',
                explanation: text('TRAP-C: it is tempting to add where you should multiply.'),
              },
              {
                optionId: 'd',
                explanation: text('TRAP-D: the units were dropped.'),
              },
            ],
          },
        ]
      : []),
    {
      kind: 'method' as const,
      steps: [
        {
          ordinal: 1,
          body: text('METHOD-STEP: multiply the two.'),
          conceptRefs: [],
        },
      ],
    },
    ...(depth === 'full'
      ? [
          {
            kind: 'alternate' as const,
            label: 'By symmetry',
            steps: [
              {
                ordinal: 1,
                body: text('ALTERNATE-STEP: use symmetry.'),
                conceptRefs: [],
              },
            ],
          },
        ]
      : []),
  ],
});

describe('a learner checks an answer, and is then shown what it needs (ADR-0066)', () => {
  const answerFirst = async (kit: ReturnType<typeof sit>, option = /option c/iu) => {
    await userEvent.click(await screen.findByRole('radio', { name: option }));
    await kit.rig.records.settle();
  };
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const check = async (kit: ReturnType<typeof sit>) => {
    await userEvent.click(screen.getByRole('button', { name: 'Check answer' }));
    await kit.pump();
  };

  it('says nothing when an answer is chosen or changed, and asks the server nothing: no word, no call', async () => {
    const kit = sit();
    await answerFirst(kit);
    await kit.pump();
    await userEvent.click(screen.getByRole('radio', { name: /option b/iu }));
    await kit.rig.records.settle();
    await kit.pump();
    expect(screen.queryByText(/that is right|common trap|correct answer|your answer,/iu)).toBeNull();
    expect(kit.rig.transport.checked.size).toBe(0);
    expect(kit.api.solutionAsked).toEqual([]);
    expect(screen.getByRole('button', { name: 'Check answer' })).toBeEnabled();
    expect(screen.getByRole('radio', { name: /option b/iu })).toBeEnabled();
  });

  it('sends every answer first, then checks: the server is asked only once it holds what it will judge', async () => {
    const kit = sit();
    kit.rig.transport.verdicts.set(slotIds[0]!, 'incorrect');
    await answerFirst(kit);
    expect(kit.rig.transport.stored.size).toBe(0);
    await userEvent.click(screen.getByRole('button', { name: 'Check answer' }));
    expect(await screen.findByText(NOT_QUITE)).toBeInTheDocument(); // nothing is written about why option c tempts, so it is not called a trap
    expect([...kit.rig.transport.stored.values()].some((event) => (event as { answer?: string }).answer === 'c')).toBe(true);
    expect([...kit.rig.transport.checked.keys()]).toEqual([slotIds[0]]);
  });

  it("locks the controls once checked, marks the correct answer and the learner's own in words, and shows why the chosen option is tempting first", async () => {
    const kit = sit();
    kit.api.solutions.set(slotIds[0]!, {
      full: aSolution('full'),
      basic: aSolution('basic'),
    });
    kit.rig.transport.verdicts.set(slotIds[0]!, 'incorrect');
    await answerFirst(kit);
    await check(kit);
    await screen.findByText(/TRAP-C/u);
    expect(screen.getByText(HEADLINES.incorrect)).toBeInTheDocument(); // something is written about why the chosen option tempts, so it is a trap
    expect(screen.queryByText(NOT_QUITE)).toBeNull();
    for (const option of ['a', 'b', 'c', 'd'])
      expect(
        screen.getByRole('radio', {
          name: new RegExp(`option ${option}`, 'iu'),
        }),
      ).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Clear my answer' })).toBeNull(); // it could only be disabled, and took up room
    expect(screen.getByRole('radio', { name: /option b/iu }).closest('label')).toHaveTextContent('The correct answer');
    expect(screen.getByRole('radio', { name: /option c/iu }).closest('label')).toHaveTextContent('Your answer');
    expect(screen.getByRole('radio', { name: /option a/iu }).closest('label')).not.toHaveTextContent(/your answer|correct answer/iu);
    // order: the trap for the chosen option, then the method, then the rest folded away
    const page = document.body.textContent ?? '';
    expect(page.indexOf('TRAP-C')).toBeLessThan(page.indexOf('METHOD-STEP'));
    const folded = screen.getByText('Other options and other approaches').closest('details')!;
    expect(folded).not.toHaveAttribute('open');
    expect(folded).toHaveTextContent('TRAP-D');
    expect(folded).toHaveTextContent('ALTERNATE-STEP');
    expect(folded).not.toHaveTextContent('TRAP-C');
    expect(screen.getByRole('button', { name: 'Next question' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Finish' })).toBeNull();
    expect(kit.api.solutionAsked).toEqual([`${slotIds[0]}:full`]);
  });

  it('starts at the method when the solution has nothing on the option the learner chose', async () => {
    const kit = sit();
    kit.api.solutions.set(slotIds[0]!, { full: aSolution('full') });
    await answerFirst(kit, /option a/iu);
    await check(kit);
    await screen.findByText(/METHOD-STEP/u);
    expect(screen.queryByText('Why the option you chose is tempting')).toBeNull();
    // a wrong answer with nothing written about why it tempts is not called a common trap
    expect(screen.queryByText(HEADLINES.incorrect)).toBeNull();
    // the analyses of the options they did not choose are there, folded away, and not before the method
    const page = document.body.textContent ?? '';
    expect(page.indexOf('METHOD-STEP')).toBeLessThan(page.indexOf('TRAP-C'));
    expect(screen.getByText('Other options and other approaches').closest('details')).toHaveTextContent('TRAP-C');
  });

  it('falls back to the basic depth when the full one is refused, and says plainly when there is no solution at all', async () => {
    const kit = sit();
    kit.api.solutions.set(slotIds[0]!, { basic: aSolution('basic') });
    kit.api.solutionFailures.full = Object.assign(new Error('a paid plan'), {
      problem: { status: 402 },
    });
    await answerFirst(kit);
    await check(kit);
    await screen.findByText(/METHOD-STEP/u);
    expect(kit.api.solutionAsked).toEqual([`${slotIds[0]}:full`, `${slotIds[0]}:basic`]);
    cleanup();

    const bare = sit();
    await answerFirst(bare);
    await check(bare);
    expect(await screen.findByText('There is no worked solution for this question yet.')).toBeInTheDocument();
  });

  it('says in words, and that opening the question again asks again, when the solution cannot be fetched; the check stands', async () => {
    const kit = sit();
    kit.api.solutionFailures.full = new TypeError('Failed to fetch');
    await answerFirst(kit);
    await check(kit);
    expect(await screen.findByText(/We could not load the explanation just now/u)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /option c/iu })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next question' })).toBeEnabled();
  });

  it('with no connection, says the answer is saved and can be checked when the connection is back, locks nothing, and checks when it is', async () => {
    const kit = sit();
    await answerFirst(kit);
    kit.rig.transport.online = false;
    await userEvent.click(screen.getByRole('button', { name: 'Check answer' }));
    expect(await screen.findByRole('note')).toHaveTextContent('Your answer is saved on this device. It can be checked when your connection is back.');
    expect(screen.getByRole('radio', { name: /option b/iu })).toBeEnabled();
    expect(kit.rig.transport.checked.size).toBe(0);
    kit.rig.transport.online = true;
    await userEvent.click(screen.getByRole('button', { name: 'Check answer' }));
    expect(await screen.findByRole('button', { name: 'Next question' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /option b/iu })).toBeDisabled();
  });

  it('makes "Check answer" the one filled button, inactive until an option is chosen, with "Show me the answer" quiet beside it', async () => {
    const kit = sit();
    await screen.findByRole('region', { name: 'Question 1' });
    const check = screen.getByRole('button', { name: 'Check answer' });
    expect(check).toBeDisabled();
    expect(check).toHaveClass('qb-button--main');
    const skip = screen.getByRole('button', { name: 'Show me the answer' });
    expect(skip).toHaveClass('qb-button--quiet');
    expect(skip).not.toHaveClass('qb-button--main');
    await answerFirst(kit);
    expect(screen.getByRole('button', { name: 'Check answer' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Show me the answer' })).toBeNull();
  });

  it('offers "Show me the answer" for a question with nothing answered, which is the explicit skip', async () => {
    const kit = sit();
    await screen.findByRole('region', { name: 'Question 1' });
    await userEvent.click(screen.getByRole('button', { name: 'Show me the answer' }));
    expect(await screen.findByText('You asked to see the answer without giving one.')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /option b/iu }).closest('label')).toHaveTextContent('The correct answer');
  });

  it('says an answer the server could not judge is marked when the run is scored', async () => {
    const kit = sit();
    kit.rig.transport.verdicts.set(slotIds[0]!, 'indeterminate');
    await answerFirst(kit);
    await check(kit);
    expect(await screen.findByText('This one is marked when the run is scored.')).toBeInTheDocument();
  });

  it('keeps the check with the attempt on the device: a reload, with no server to ask, finds the question checked and locked', async () => {
    const kit = sit();
    kit.api.solutions.set(slotIds[0]!, { full: aSolution('full') });
    kit.rig.transport.verdicts.set(slotIds[0]!, 'incorrect');
    await answerFirst(kit);
    await check(kit);
    await screen.findByText(/TRAP-C/u);
    await kit.rig.records.settle();
    expect(kit.rig.records.peek('run-1')?.checks).toEqual([
      expect.objectContaining({
        slotId: slotIds[0],
        outcome: 'incorrect',
        correct: { kind: 'options', optionIds: ['b'] },
      }),
    ]);
    cleanup();

    // a second page over the same disk, the server out of reach
    const gone = new FakeApi(signedRun(), key);
    gone.practicePackageResponse = signedRun();
    gone.attemptFailure = new TypeError('Failed to fetch');
    sit({ api: gone, disk: kit.rig.records });
    expect(await screen.findByRole('radio', { name: /option c/iu })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /option b/iu }).closest('label')).toHaveTextContent('The correct answer');
  });

  it('takes no further answer for a checked question: the session makes no event for it, whatever is asked', async () => {
    const kit = sit();
    await answerFirst(kit);
    await check(kit);
    await screen.findByRole('button', { name: 'Next question' });
    await kit.rig.records.settle();
    const before = [...(kit.rig.records.rows.get('run-1')?.values() ?? [])].length;
    act(() => {
      kit.session().select(slotIds[0]!, 'a');
      kit.session().clear(slotIds[0]!);
      kit.session().skip(slotIds[0]!);
    });
    await kit.rig.records.settle();
    expect([...(kit.rig.records.rows.get('run-1')?.values() ?? [])].length).toBe(before);
    expect(
      kit
        .session()
        .getSnapshot()
        .projection.slots.find((entry) => entry.slot === slotIds[0])?.answer,
    ).toBe('c');
  });

  it('goes on to the next question, and on the last offers Finish, which ends the run', async () => {
    const kit = sit();
    await answerFirst(kit);
    await check(kit);
    await userEvent.click(await screen.findByRole('button', { name: 'Next question' }));
    expect(await screen.findByRole('region', { name: 'Question 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show me the answer' })).toBeInTheDocument();
    for (const [index, n] of [
      [1, 2],
      [2, 3],
    ] as const) {
      await userEvent.click(await screen.findByRole('radio', { name: /option b/iu }));
      await kit.rig.records.settle();
      await userEvent.click(screen.getByRole('button', { name: 'Check answer' }));
      await screen.findByRole('radio', { name: /option b/iu }).then((radio) => expect(radio).toBeDisabled());
      if (index === 1) await userEvent.click(await screen.findByRole('button', { name: 'Next question' }));
      expect(n).toBeGreaterThan(1);
    }
    await userEvent.click(await screen.findByRole('button', { name: 'Finish' }));
    await vi.waitFor(() => expect(kit.rig.transport.submissions).toEqual([{ reason: 'manual', key: 'submission:run-1' }]));
  });

  it('keeps the palette and the flag while a question is checked', async () => {
    const kit = sit();
    await answerFirst(kit);
    await check(kit);
    await screen.findByRole('button', { name: 'Next question' });
    expect(screen.getByRole('button', { name: /^Question 2/u })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Flag for review' })).toBeEnabled();
  });

  it('shows a learner nothing in our vocabulary once it is checked, and has no accessibility violation', async () => {
    const kit = sit();
    kit.api.solutions.set(slotIds[0]!, { full: aSolution('full') });
    kit.rig.transport.verdicts.set(slotIds[0]!, 'incorrect');
    await answerFirst(kit);
    await check(kit);
    await screen.findByText(/TRAP-C/u);
    expectNoDomainVocabulary(kit.view.container);
    expect((await axe.run(document.body)).violations.map((violation) => violation.id)).toEqual([]);
  });

  describe('what it says happened (M8-34, D112)', () => {
    it('says an item was answered when the learner checks it, with the outcome and what the session knows of the answer, once', async () => {
      const kit = sit();
      kit.rig.transport.verdicts.set(slotIds[0]!, 'incorrect');
      await answerFirst(kit);
      await check(kit);
      await screen.findByText(NOT_QUITE);
      await settle();
      expect(kit.events.sent.map((event) => event.event_name)).toEqual(['practice.item_answered']);
      expect(kit.events.sent[0]).toMatchObject({
        payload: {
          outcome: 'incorrect',
          answer_changes: 0,
          was_flagged: false,
        },
        context: { attempt_id: 'run-1' },
      });
      expect(typeof kit.events.sent[0]!.payload['time_on_item_ms']).toBe('number');
      expectConforming(kit.events.sent);
    });

    it('says nothing for an answer the server could not judge, and nothing for one not checked', async () => {
      const kit = sit();
      kit.rig.transport.verdicts.set(slotIds[0]!, 'indeterminate');
      await answerFirst(kit);
      await settle();
      expect(kit.events.sent).toEqual([]);
      await check(kit);
      await screen.findByText('This one is marked when the run is scored.');
      await settle();
      expect(kit.events.sent).toEqual([]);
    });
  });
});

describe('the end of a practice run', () => {
  const scored = (correctness: [string, string, string]) => ({
    attemptId: 'run-1',
    status: 'scored' as const,
    score: {
      scoreRecordId: 's',
      attemptId: 'run-1',
      generation: 1,
      totalRaw: '0',
      totalMaxAvailable: '0',
      computedAt: 't',
      sectionScores: [],
      itemOutcomes: slotIds.map((slotId, i) => ({ slotId, correctness: correctness[i]!, marksAwarded: '0', marksAvailable: '0', ruleAppliedId: 'r' })),
    },
  });
  const finish = async (kit: ReturnType<typeof sit>) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Finish' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, submit' }));
    await vi.waitFor(() => expect(kit.rig.transport.submissions).toHaveLength(1));
    await kit.pump();
  };

  it('gives back the top of the page once the run is over and not before, says how long it took, and has open the question it was asked to', async () => {
    const kit = sit({ header: <p>the way round the app</p>, openQuestion: slotIds[1]! });
    kit.rig.transport.resultAnswer = scored(['correct', 'incorrect', 'unattempted']);
    await screen.findByRole('region', { name: 'Question 1' });
    expect(screen.queryByText('the way round the app')).toBeNull();
    kit.rig.clock.advance(65_000);
    await userEvent.click(screen.getByRole('button', { name: /^Question 2/u }));
    await finish(kit);
    await kit.pump();
    expect(await screen.findByText('the way round the app')).toBeInTheDocument();
    expect(screen.getByText('Time taken: 1 min 5 s')).toBeInTheDocument();
    const rows = screen.getAllByRole('button', { name: /^Question \d/u });
    await vi.waitFor(() => expect(rows.map((row) => row.getAttribute('aria-expanded'))).toEqual(['false', 'true', 'false']));
  });

  it('shows how many were right, each question with its topic and how it went, the one thing to do next, and the way to where they stand, with no button to press', async () => {
    const learning = new FakeLearningApi();
    learning.paces.set('run-1', pace({ attemptId: 'run-1', slots: [{ slotRef: slotIds[0]!, conceptIdentityId: concept(1), outcome: 'correct', pace: 'fast', atLeastMs: 1, atMostMs: 2 }, { slotRef: slotIds[1]!, conceptIdentityId: concept(2), outcome: 'incorrect', pace: 'slow', atLeastMs: 1, atMostMs: 2 }], concepts: [{ conceptIdentityId: concept(1), taxonomyVersionId: TAXONOMY, slowCorrect: 0, slowWrong: 0, fastCorrect: 1, fastWrong: 0, unknownCorrect: 0, unknownWrong: 0 }, { conceptIdentityId: concept(2), taxonomyVersionId: TAXONOMY, slowCorrect: 1, slowWrong: 0, fastCorrect: 0, fastWrong: 0, unknownCorrect: 0, unknownWrong: 0 }] }));
    learning.plan = plan({ due: [scheduled(2)] });
    const kit = sit({ learning });
    kit.rig.transport.resultAnswer = scored(['correct', 'incorrect', 'unattempted']);
    await finish(kit);
    await kit.pump();
    expect(await screen.findByRole('heading', { name: '1 of 3 right' })).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'How each question went' });
    const rows = within(list).getAllByRole('listitem');
    // the topic on the left and how it went on the right
    expect(rows[0]!.querySelector('.qb-row__what')).toHaveTextContent('Question 1 · Kinematics');
    expect(rows[0]!.querySelector('.qb-row__how')).toHaveTextContent('Right');
    expect(rows[1]!.querySelector('.qb-row__what')).toHaveTextContent('Question 2 · Ray optics');
    expect(rows[1]!.querySelector('.qb-row__how')).toHaveTextContent('Wrong');
    expect(rows[2]!.querySelector('.qb-row__what')).toHaveTextContent(/^Question 3$/u);
    expect(rows[2]!.querySelector('.qb-row__how')).toHaveTextContent('Not answered');
    expect(screen.getByLabelText('What to do next')).toHaveTextContent('Next: practise Ray optics.');
    expect(screen.getByRole('link', { name: 'See where you stand' })).toHaveAttribute('href', '?map=1');
    expect(screen.queryByRole('button', { name: /check again/iu })).toBeNull();
    expect(screen.queryByText(/out of/u)).toBeNull();
    expectNoDomainVocabulary(kit.view.container);
    expect((await axe.run(document.body)).violations.map((violation) => violation.id)).toEqual([]);
  });

  it('names the next topic and gives the button that starts it, in place of a second link to Home: one link of that name, and a tap that makes the run and opens it', async () => {
    const learning = new FakeLearningApi();
    learning.paces.set('run-1', pace({ attemptId: 'run-1', slots: [{ slotRef: slotIds[1]!, conceptIdentityId: concept(2), outcome: 'incorrect', pace: 'slow', atLeastMs: 1, atMostMs: 2 }], concepts: [{ conceptIdentityId: concept(2), taxonomyVersionId: TAXONOMY, slowCorrect: 1, slowWrong: 0, fastCorrect: 0, fastWrong: 0, unknownCorrect: 0, unknownWrong: 0 }] }));
    learning.plan = plan({ due: [scheduled(2)] });
    const profiles = new FakeProfileApi();
    profiles.profile = chosenProfile();
    const kit = sit({ learning, profiles, starting: true });
    kit.rig.transport.resultAnswer = scored(['correct', 'incorrect', 'unattempted']);
    await finish(kit);
    await kit.pump();
    const next = await screen.findByLabelText('What to do next');
    expect(next).toHaveTextContent('Next: practise Ray optics.');
    expect(screen.getAllByRole('link', { name: /what to do next/iu })).toHaveLength(1); // the way back, once
    expect(within(next).queryByRole('link')).toBeNull();
    await userEvent.click(within(next).getByRole('button', { name: 'Practise Ray optics' }));
    await vi.waitFor(() => expect(kit.opened).toHaveBeenCalledWith(expect.stringMatching(/^\?practice=/u)));
    expect(kit.api.practiceRequests.map((entry) => entry.request)).toEqual([expect.objectContaining({ conceptIdentityIds: [concept(2)] })]);
  });

  it('lists a question marked as not known with its topic and in those words', async () => {
    const learning = new FakeLearningApi();
    learning.paces.set('run-1', pace({ attemptId: 'run-1', unanswered: [{ slotRef: slotIds[0]!, conceptIdentityId: concept(3), taxonomyVersionId: TAXONOMY }] }));
    const kit = sit({ learning });
    kit.rig.transport.resultAnswer = scored(['unattempted', 'correct', 'unattempted']);
    await screen.findByRole('region', { name: 'Question 1' });
    act(() => kit.session().skip(slotIds[0]!));
    await finish(kit);
    await kit.pump();
    const rows = within(await screen.findByRole('list', { name: 'How each question went' })).getAllByRole('listitem');
    await vi.waitFor(() => expect(rows[0]!.querySelector('.qb-row__what')).toHaveTextContent('Question 1 · Gravitation'));
    expect(rows[0]!.querySelector('.qb-row__how')).toHaveTextContent('You didn’t know this one');
    expect(rows[2]!.querySelector('.qb-row__how')).toHaveTextContent('Not answered');
  });

  it('shows the count and the words alone when Learning cannot be read: a failure makes the screen vaguer and not wrong', async () => {
    const learning = new FakeLearningApi();
    learning.plan = new TypeError('Failed to fetch');
    const kit = sit({ learning });
    kit.rig.transport.resultAnswer = scored(['correct', 'correct', 'incorrect']);
    await finish(kit);
    await kit.pump();
    expect(await screen.findByRole('heading', { name: '2 of 3 right' })).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'How each question went' })).getAllByRole('listitem')[0]).toHaveTextContent('Question 1Right');
    expect(screen.queryByLabelText('What to do next')).toBeNull();
    expect(screen.getByRole('link', { name: 'See where you stand' })).toBeInTheDocument();
  });

  it('says nothing about where they stand: that is the map\'s to say, and it says "too early" until it can', async () => {
    const kit = sit();
    kit.rig.transport.resultAnswer = scored(['correct', 'correct', 'correct']);
    await finish(kit);
    await kit.pump();
    await screen.findByRole('heading', { name: '3 of 3 right' });
    expect(screen.queryByText(/weak|strong|developing|mastery|percent|%/iu)).toBeNull();
  });

});

describe('adding questions to the run', () => {
  it('asks the server for more, then brings the run up again, which fetches the package it now has', async () => {
    const kit = sit();
    await userEvent.click(await screen.findByRole('button', { name: 'Add more questions' }));
    await vi.waitFor(() => expect(kit.opened).toHaveBeenCalledWith('?practice=run-1'));
    expect(kit.api.grown).toEqual([{ attemptId: 'run-1', count: 5 }]);
    expect(QUESTIONS_ADDED).toBe(5);
  });

  it('offers no way to add questions to the diagnostic, which is a fixed length, nor to a run whose strategy the server did not say', async () => {
    for (const selectionStrategy of ['breadth', null]) {
      const api = new FakeApi(signedRun(), key);
      api.practicePackageResponse = signedRun();
      api.stored = { ...RUN, selectionStrategy };
      const kit = sit({ api });
      expect(await screen.findByRole('region', { name: 'Question 1' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Finish' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add more questions' }), String(selectionStrategy)).toBeNull();
      kit.view.unmount();
    }
  });

  it('says in words when it cannot, because there is no connection, and the run is as it was and goes on', async () => {
    const kit = sit();
    kit.api.growFailure = new TypeError('Failed to fetch');
    await userEvent.click(await screen.findByRole('button', { name: 'Add more questions' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('More questions need a connection. Your run is as it was.');
    expect(kit.opened).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Add more questions' })).toBeEnabled();
    await userEvent.click(screen.getByRole('radio', { name: /option b/iu }));
    await kit.rig.records.settle();
  });

  it('says the same when the server was given up on as slow, which is the connection\'s doing too', async () => {
    const kit = sit();
    kit.api.growFailure = new GaveUpWaiting();
    await userEvent.click(await screen.findByRole('button', { name: 'Add more questions' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('More questions need a connection. Your run is as it was.');
  });

  it('gives the server\'s own words when it refused, and does not ask the learner to find a connection', async () => {
    const kit = sit();
    kit.api.growFailure = Object.assign(new Error('there are no more questions to add'), { problem: { status: 422 } });
    await userEvent.click(await screen.findByRole('button', { name: 'Add more questions' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('there are no more questions to add');
    expect(kit.opened).not.toHaveBeenCalled();
  });

  it('is not offered once the run is over', async () => {
    const kit = sit();
    await userEvent.click(await screen.findByRole('button', { name: 'Finish' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, submit' }));
    await screen.findByRole('link', { name: 'Back to what to do next' });
    expect(screen.queryByRole('button', { name: 'Add more questions' })).toBeNull();
  });
});

describe('nothing is judged until the end where that is what the run is', () => {
  const checking = (strategy: 'filtered' | 'breadth') => {
    const api = new FakeApi(signedRun(), key);
    api.practicePackageResponse = signedRun();
    api.stored = { ...RUN, selectionStrategy: strategy };
    return sit({ api });
  };

  it('the starting check offers no check and no answer: answer, or say you do not know, and move on', async () => {
    const kit = checking('breadth');
    await screen.findByRole('region', { name: 'Question 1' });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Starting check · 3 questions');
    expect(screen.queryByRole('button', { name: /check answer|show me the answer/iu })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Check each answer as I go' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Next question' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'I don’t know this one' }));
    expect(await screen.findByRole('region', { name: 'Question 2' })).toBeInTheDocument();
    await kit.rig.records.settle();
    await userEvent.click(screen.getByRole('radio', { name: /option b/iu }));
    await userEvent.click(screen.getByRole('button', { name: 'Next question' }));
    expect(await screen.findByRole('region', { name: 'Question 3' })).toBeInTheDocument();
    await kit.rig.records.settle();
    expect([...(kit.rig.records.rows.get('run-1')?.values() ?? [])].filter((row) => row.event.kind === 'skip').map((row) => row.event.slot)).toEqual([slotIds[0]]);
    expect(screen.queryByText(/correct answer|that is right|common trap/iu)).toBeNull();
    expect(kit.rig.transport.checked.size).toBe(0);
    // on the way out, the one passed over and the one said not to be known are counted apart
    await userEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('1 question is not answered. 1 you marked as not known.');
  });

  it('a learner may choose to check a run at the end, and the choice is made at its start', async () => {
    const kit = checking('filtered');
    await screen.findByRole('region', { name: 'Question 1' });
    expect(screen.getByRole('radio', { name: 'Check each answer as I go' })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: 'Check them all at the end' }));
    expect(screen.queryByRole('button', { name: 'Check answer' })).toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: /option b/iu }));
    await kit.rig.records.settle();
    await userEvent.click(screen.getByRole('button', { name: 'Next question' }));
    await screen.findByRole('region', { name: 'Question 2' });
    await userEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByRole('radio', { name: /option b/iu })).toBeChecked();
    expect(kit.rig.transport.checked.size).toBe(0);
  });

  it('says it is a short run of one topic, by how many there are', async () => {
    const api = new FakeApi(signedRun(), key);
    api.practicePackageResponse = signedRun();
    api.stored = { ...RUN, conceptIdentityIds: [concept(1)] };
    sit({ api });
    expect(await screen.findByText('We have only 3 questions ready on this topic, so this is a short run.')).toBeInTheDocument();
  });
});

describe('a question of a finished run is read again', () => {
  it('says which question of how many is on the screen', async () => {
    const api = new FakeApi(signedRun(), key);
    api.practicePackageResponse = signedRun();
    api.stored = RUN;
    sit({ api });
    expect(await screen.findByText('Question 1 of 3')).toBeInTheDocument();
  });
});
