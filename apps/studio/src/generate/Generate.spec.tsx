import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type JSX } from 'react';
import { describe, expect, it } from 'vitest';
import { ApiProblemError } from '@questionbank/contracts/client';
import { accessibilityViolations } from '../testing/accessibility.js';
import type { Topic } from '../write/write-api.js';
import { Generate } from './Generate.js';
import { createGenerateApi, said, type Ask, type GenerateApi, type GeneratedQuestion, type Overview, type Run, type RunDetail } from './generate-api.js';

const TOPICS: readonly Topic[] = [
  { conceptIdentityId: 'c-kin', taxonomyVersionId: 'v-1', name: 'Kinematics', path: 'Physics › Mechanics › Kinematics', subject: 'physics', exam: 'JEE' },
  { conceptIdentityId: 'c-cell', taxonomyVersionId: 'v-2', name: 'Cells', path: 'Biology › Cells', subject: 'biology', exam: 'NEET' },
];

const OVERVIEW: Overview = { switchedOn: true, evaluated: true, month: '2030-01', limitDollars: 20, usedDollars: 4, heldDollars: 0, dollarsPerQuestion: 1, headroomDollars: 1.5, pricesTakenOn: '2026-12-10' };

const RUN: Run = { runId: 'run-1', topic: 'Kinematics', itemType: 'SINGLE_CORRECT_MCQ', difficulty: 'moderate', count: 3, status: 'ready', waiting: 1, requestedAt: '2026-12-20T09:30:00.000Z' };

const words = (text: string) => ({ schemaVersion: 1, blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value: text, marks: [] }] }] });
const question = (candidateId: string, standing: GeneratedQuestion['standing'], stem: string, extra: Partial<GeneratedQuestion> = {}): GeneratedQuestion => ({
  candidateId,
  standing,
  itemType: 'SINGLE_CORRECT_MCQ',
  body: {
    stem: words(stem),
    responseSpec: { itemType: 'SINGLE_CORRECT_MCQ', options: ['a', 'b', 'c', 'd'].map((optionId, index) => ({ optionId, ordinal: index + 1, body: words(`choice ${optionId}`) })), correctOptionId: 'b' },
    solution: { steps: [{ ordinal: 1, body: words('Use the equation of motion.'), conceptRefs: [] }], distractorAnalyses: [{ optionId: 'a', misconception: words('Forgot the initial speed.') }] },
  },
  checks: [
    { check: 'answer_verification', outcome: 'pass', blocking: true },
    { check: 'difficulty_plausibility', outcome: 'fail', blocking: false, detail: 'easier than asked' },
  ],
  ...extra,
});
const DETAIL: RunDetail = {
  ...RUN,
  questions: [
    question('q-1', 'waiting', 'A car starts from rest.'),
    question('q-2', 'stopped', 'A stone is thrown.', { checks: [{ check: 'answer_verification', outcome: 'fail', blocking: true, detail: 'the solves disagree' }] }),
  ],
};

function memoryGenerate(options: { overview?: Partial<Overview>; runs?: readonly Run[]; detail?: RunDetail; refuse?: Error } = {}) {
  const calls: string[] = [];
  const asked: Ask[] = [];
  let overview: Overview = { ...OVERVIEW, ...options.overview };
  let detail = options.detail ?? DETAIL;
  let runs = options.runs ?? [RUN];
  const decided = (candidateId: string, change: Partial<GeneratedQuestion>) => {
    detail = { ...detail, questions: detail.questions.map((one) => (one.candidateId === candidateId ? { ...one, ...change } : one)) };
  };
  const api: GenerateApi = {
    overview: async () => (calls.push('overview'), overview),
    setLimit: async (dollars) => (calls.push(`limit ${dollars}`), void (overview = { ...overview, limitDollars: dollars })),
    request: async (ask) => {
      if (options.refuse !== undefined) throw options.refuse;
      asked.push(ask);
      runs = [{ ...RUN, runId: 'run-2', status: 'working', waiting: 0, count: ask.count }, ...runs];
    },
    runs: async () => (calls.push('runs'), runs),
    run: async () => (calls.push('run'), detail),
    accept: async (candidateId) => (calls.push(`accept ${candidateId}`), decided(candidateId, { standing: 'accepted' })),
    reject: async (candidateId, reason) => (calls.push(`reject ${candidateId} ${reason}`), decided(candidateId, { standing: 'rejected', rejectionReason: reason })),
  };
  return { api, calls, asked };
}

const topics = async () => TOPICS;
function Screen({ api, start = null, lookAgainMs }: { readonly api: GenerateApi; readonly start?: string | null; readonly lookAgainMs?: number }): JSX.Element {
  const [runId, setRunId] = useState<string | null>(start);
  return <Generate api={api} topics={topics} runId={runId} onOpenRun={setRunId} {...(lookAgainMs === undefined ? {} : { lookAgainMs })} />;
}
const show = (options: Parameters<typeof memoryGenerate>[0] = {}, props: { start?: string; lookAgainMs?: number } = {}) => {
  const user = userEvent.setup();
  const fake = memoryGenerate(options);
  render(<Screen api={fake.api} {...props} />);
  return { user, ...fake };
};
/** The page is checked as a device in light asks for it and as one in dark does; the colours themselves are held in `theme.spec.ts` and the browser journey. */
const accessible = async () => {
  for (const scheme of ['light', 'dark']) {
    document.documentElement.style.colorScheme = scheme;
    expect(await accessibilityViolations(document.body), scheme).toEqual([]);
  }
  document.documentElement.style.colorScheme = '';
};

describe('Generate on a site with no key', () => {
  it('says so in one sentence and shows nothing else', async () => {
    const { calls } = show({ overview: { switchedOn: false } });
    expect(await screen.findByRole('note')).toHaveTextContent(/^AI questions are not switched on for this site\.$/u);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('heading')).toBeNull();
    expect(calls).toEqual(['overview']);
    await accessible();
  });
});

describe('this month’s limit', () => {
  it('with none set, asks for one in dollars and refuses what is not one', async () => {
    const { user, calls } = show({ overview: { limitDollars: undefined, usedDollars: 0 } });
    expect(await screen.findByText(/No limit is set for this month/u)).toBeInTheDocument();
    await user.type(screen.getByRole('spinbutton', { name: 'Limit in dollars' }), '0');
    await user.click(screen.getByRole('button', { name: 'Set the limit' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a limit from 1 to 100000 dollars.');
    await user.clear(screen.getByRole('spinbutton'));
    await user.type(screen.getByRole('spinbutton'), '25');
    await user.click(screen.getByRole('button', { name: 'Set the limit' }));
    expect(await screen.findByText('$0.00 used of $25.00.')).toBeInTheDocument();
    expect(calls).toContain('limit 25');
  });

  it('shows what is used, held and left, and the date of the prices', async () => {
    show({ overview: { heldDollars: 2 } });
    expect(await screen.findByText('$4.00 used of $20.00.')).toBeInTheDocument();
    expect(screen.getByText(/\$14\.00 left\. \$2\.00 is held/u)).toBeInTheDocument();
    expect(screen.getByText(/Prices as of 2026-12-10/u)).toBeInTheDocument();
    await accessible();
  });
});

describe('asking for questions', () => {
  it('takes exam, topic, kind, difficulty and number, showing the cost before it is sent', async () => {
    const { user, asked } = show({}, { lookAgainMs: 60_000 });
    const form = await screen.findByRole('form', { name: 'Ask for questions' });
    expect(within(form).getByRole('combobox', { name: 'Topic' })).toBeDisabled();
    expect(within(form).getByText('Estimated cost: about $5.00.')).toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: 'Generate' }));
    expect(within(form).getByRole('alert')).toHaveTextContent('Choose the topic.');
    await user.selectOptions(await within(form).findByRole('combobox', { name: 'Which exam is it for?' }), 'JEE');
    await user.type(within(form).getByRole('combobox', { name: 'Topic' }), 'kinem');
    await user.click(screen.getByRole('option', { name: 'Physics › Mechanics › Kinematics' }));
    await user.click(within(form).getByRole('radio', { name: 'The answer is a number' }));
    await user.selectOptions(within(form).getByRole('combobox', { name: 'How hard?' }), 'challenging');
    await user.selectOptions(within(form).getByRole('combobox', { name: 'How many?' }), '2');
    expect(within(form).getByText('Estimated cost: about $2.00.')).toBeInTheDocument();
    await accessible();
    await user.click(within(form).getByRole('button', { name: 'Generate' }));
    expect(asked).toEqual([{ taxonomyVersionId: 'v-1', conceptIdentityId: 'c-kin', itemType: 'NUMERIC', difficulty: 'challenging', count: 2 }]);
    expect(await screen.findByText(/Asked for\./u)).toBeInTheDocument();
    expect(await screen.findByText('Working')).toBeInTheDocument();
  });

  it('says plainly when the month’s limit would be passed, and will not send', async () => {
    const { user } = show({ overview: { usedDollars: 14 } });
    const form = await screen.findByRole('form', { name: 'Ask for questions' });
    expect(within(form).getByRole('alert')).toHaveTextContent('This would pass this month’s limit: $6.00 is left');
    expect(within(form).getByRole('button', { name: 'Generate' })).toBeDisabled();
    await user.selectOptions(within(form).getByRole('combobox', { name: 'How many?' }), '4');
    expect(within(form).queryByRole('alert')).toBeNull();
    expect(within(form).getByRole('button', { name: 'Generate' })).toBeEnabled();
  });

  it('is not offered until the checks have been evaluated', async () => {
    show({ overview: { evaluated: false } });
    expect(await screen.findByRole('note')).toHaveTextContent('have not been evaluated');
    expect(screen.queryByRole('form', { name: 'Ask for questions' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Change the limit' })).toBeInTheDocument();
  });

  it('lists the runs with their status in words and the reason one failed, and looks again while one is working', async () => {
    const { calls } = show({ runs: [{ ...RUN, runId: 'r-w', status: 'working', waiting: 0 }, { ...RUN, runId: 'r-f', status: 'failed', waiting: 0, reason: 'The provider was busy three times.' }, RUN] }, { lookAgainMs: 20 });
    expect(await screen.findByText('Working')).toBeInTheDocument();
    expect(screen.getByText('Failed: The provider was busy three times.')).toBeInTheDocument();
    expect(screen.getByText('Ready (1 waiting for you)')).toBeInTheDocument();
    await waitFor(() => expect(calls.filter((call) => call === 'runs').length).toBeGreaterThan(2));
  });
});

describe('a run’s page', () => {
  it('draws a waiting question with its marked answer, solution and checks, and folds away what the checks stopped', async () => {
    const { user } = show({}, { start: 'run-1' });
    const proposed = await screen.findByRole('article', { name: 'Question 1' });
    expect(within(proposed).getByText('A car starts from rest.')).toBeInTheDocument();
    expect(within(proposed).getByText('✓ The right answer')).toBeInTheDocument();
    expect(within(proposed).getByText('Use the equation of motion.')).toBeInTheDocument();
    const checks = within(proposed).getByRole('list', { name: 'Checks of question 1' });
    expect(checks).toHaveTextContent('✓ Passed: Solved again without the answer, it comes out the same');
    expect(checks).toHaveTextContent('! Look at this: It is about as hard as asked (easier than asked)');
    expect(checks).not.toHaveTextContent('answer_verification');
    const folded = screen.getByText('Stopped by the checks (1)');
    expect(folded.closest('details')).not.toHaveAttribute('open');
    await user.click(folded);
    expect(screen.getByText('Failed: solved again without the answer, it comes out the same.')).toBeInTheDocument();
    expect(screen.getByText('the solves disagree')).toBeInTheDocument();
    await accessible();
  });

  it('sends an accepted question to review', async () => {
    const { user, calls } = show({}, { start: 'run-1' });
    await user.click(await screen.findByRole('button', { name: 'Accept question 1' }));
    expect(await screen.findByText('Sent to review, with you as its author.')).toBeInTheDocument();
    expect(calls).toContain('accept q-1');
    expect(screen.queryByRole('button', { name: 'Accept question 1' })).toBeNull();
  });

  it('rejects only with a reason: one from the list, with or without words, or the person’s own', async () => {
    const { user, calls } = show({}, { start: 'run-1' });
    await user.click(await screen.findByRole('button', { name: 'Reject question 1' }));
    await user.click(screen.getByRole('button', { name: 'Reject this question' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose the reason.');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Why?' }), 'Something else');
    await user.click(screen.getByRole('button', { name: 'Reject this question' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Say what is wrong.');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Why?' }), 'It can be read two ways');
    await user.type(screen.getByRole('textbox'), 'which car?');
    await accessible();
    await user.click(screen.getByRole('button', { name: 'Reject this question' }));
    expect(calls).toContain('reject q-1 It can be read two ways: which car?');
    expect(await screen.findByText('Rejected. It can be read two ways: which car?')).toBeInTheDocument();
  });
});

describe('what the screen is told when the server refuses', () => {
  const problem = (status: number, reason?: string) => new ApiProblemError({ status, title: 't', detail: 'secret server words', ...(reason === undefined ? {} : { reason }) } as never);

  it('is a sentence, never the server’s words or a code', () => {
    for (const [error, sentence] of [
      [problem(422, 'RUN_EXCEEDS_BUDGET'), /pass this month’s limit/u],
      [problem(422, 'BUDGET_NOT_DECLARED'), /Set this month’s limit/u],
      [problem(503, 'GENERATION_NOT_SWITCHED_ON'), /not switched on/u],
      [problem(422), /evaluation/u],
      [problem(409), /already been decided/u],
      [problem(503), /busy/u],
      [new Error('boom'), /could not reach/u],
    ] as const) {
      expect(said(error).message).toMatch(sentence);
      expect(said(error).message).not.toMatch(/secret|[A-Z]{3,}_|boom/u);
    }
  });

  it('uses the routes the server has', async () => {
    const seen: string[] = [];
    const api = createGenerateApi({ request: async (options: { method?: string; path: string; body?: unknown }) => (seen.push(`${options.method ?? 'GET'} ${options.path} ${JSON.stringify(options.body ?? null)}`), { runs: [] }) } as never);
    await api.overview();
    await api.setLimit(5);
    await api.request({ taxonomyVersionId: 'v', conceptIdentityId: 'c', itemType: 'NUMERIC', difficulty: 'moderate', count: 1 });
    await api.runs();
    await api.run('r');
    await api.accept('q');
    await api.reject('q', 'why');
    expect(seen).toEqual([
      'GET /v1/authoring/generation null',
      'PUT /v1/authoring/generation/limit {"dollars":5}',
      'POST /v1/authoring/generation-requests {"taxonomyVersionId":"v","conceptIdentityId":"c","itemType":"NUMERIC","difficulty":"moderate","count":1}',
      'GET /v1/authoring/generation-runs null',
      'GET /v1/authoring/generation-runs/r null',
      'POST /v1/authoring/generation-candidates/q/acceptance {}',
      'POST /v1/authoring/generation-candidates/q/rejection {"reason":"why"}',
    ]);
  });
});
