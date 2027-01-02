import { parseQuestionText } from '@questionbank/question-text';
import { describe, expect, it } from 'vitest';
import { AnthropicProvider } from './anthropic-provider.js';
import { CATALOGUE, CHECK_ENTRIES, CLASSIFIER_MODEL, PROPOSAL_ENTRY, WRITER_MODEL } from './catalogue.js';
import { DEAREST_PER_MILLION, PRICES, dearestDollars, tokensFor } from './prices.js';

/** The adapter with the SDK's HTTP replaced: what it sends, and what it makes of every kind of answer. Nothing here reaches a network. */

interface Sent {
  readonly body: Record<string, any>;
  readonly headers: Headers;
}

interface Answer {
  readonly text?: string;
  readonly stop?: string;
  readonly usage?: Record<string, unknown>;
  readonly finalUsage?: Record<string, unknown>;
  readonly status?: number;
  readonly fallbackAfter?: string;
}

const USAGE = { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 40, cache_creation_input_tokens: 7 };

function streamOf(answer: Answer): Response {
  const blocks: Record<string, unknown>[] = [];
  if (answer.fallbackAfter !== undefined) {
    blocks.push({ type: 'text', text: answer.fallbackAfter }, { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } });
  }
  blocks.push({ type: 'text', text: answer.text ?? '' });
  const events: Record<string, unknown>[] = [
    {
      type: 'message_start',
      message: { id: 'msg', type: 'message', role: 'assistant', model: 'm', content: [], stop_reason: null, stop_sequence: null, usage: { ...USAGE, ...answer.usage } },
    },
    ...blocks.flatMap((block, index) => [
      { type: 'content_block_start', index, content_block: block.type === 'text' ? { type: 'text', text: '' } : block },
      ...(block.type === 'text' ? [{ type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } }] : []),
      { type: 'content_block_stop', index },
    ]),
    { type: 'message_delta', delta: { stop_reason: answer.stop ?? 'end_turn', stop_sequence: null }, usage: { output_tokens: 25, ...answer.finalUsage } },
    { type: 'message_stop' },
  ];
  const text = events.map((event) => `event: ${String(event['type'])}\ndata: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function providerAnswering(answer: Answer): { provider: AnthropicProvider; sent: Sent[] } {
  const sent: Sent[] = [];
  const replaced = async (_url: unknown, init?: RequestInit): Promise<Response> => {
    sent.push({ body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
    return answer.status === undefined
      ? streamOf(answer)
      : new Response(JSON.stringify({ type: 'error', error: { type: 'x', message: 'no' } }), {
          status: answer.status,
          headers: { 'content-type': 'application/json', 'x-should-retry': 'false' },
        });
  };
  return { provider: new AnthropicProvider({ apiKey: 'not-a-real-key', fetch: replaced as typeof fetch }), sent };
}

const SCOPE = { feature: 'generation', runId: '018f0000-0000-7000-8000-000000000001' };
const PIN = { runId: SCOPE.runId, modelVersionId: PROPOSAL_ENTRY.modelVersionId, promptVersionId: PROPOSAL_ENTRY.promptVersionId };

function proposalRequest(itemType = 'SINGLE_CORRECT_MCQ') {
  return {
    pin: PIN,
    budgetScope: SCOPE,
    grounding: [{ sourceId: 'topic', text: 'Kinematics' }],
    task: { itemType, subject: 'physics', difficulty: 'moderate', thinking: 'recall', conceptIdentityId: 'concept-1', taxonomyVersionId: 'version-1' },
  };
}

const CHOICE = {
  stem: 'What is $v$?',
  options: [
    { text: '1', mistake: 'halved it' },
    { text: '2', mistake: '' },
    { text: '3', mistake: 'added' },
    { text: '4', mistake: '' },
  ],
  correctOption: 2,
  solutionSteps: ['Use $v = at$.'],
  confidence: 1.4,
};
const NUMERIC = { stem: 'How fast?', answer: '9.8', unit: 'm/s', tolerance: '0.1', solutionSteps: ['Multiply.'], confidence: 0.8 };

function judgeRequest(check: keyof typeof CHECK_ENTRIES, input: Record<string, unknown> = { stem: 'q' }) {
  const entry = CHECK_ENTRIES[check];
  return { budgetScope: SCOPE, modelVersionId: entry.modelVersionId, promptVersionId: entry.promptVersionId, input };
}

const billed = { inputTokens: 100, outputTokens: 25, cacheReadTokens: 40, cacheWriteTokens: 7 };

describe('what is sent', () => {
  it('asks the writing model at high effort, streamed, held to a schema, with the stable prefix cached and the refusal fallback', async () => {
    const { provider, sent } = providerAnswering({ text: JSON.stringify(CHOICE) });
    await provider.propose(proposalRequest());
    const { body, headers } = sent[0]!;
    expect(body['model']).toBe(WRITER_MODEL);
    expect(body['stream']).toBe(true);
    expect(body['thinking']).toEqual({ type: 'adaptive' });
    expect(body['output_config']).toMatchObject({ effort: 'high', format: { type: 'json_schema' } });
    expect(body['max_tokens']).toBe(PROPOSAL_ENTRY.prompt.maxTokens);
    expect(body['system'][0].cache_control).toEqual({ type: 'ephemeral' });
    expect(body['messages'][0].content[0]).toMatchObject({ cache_control: { type: 'ephemeral' } });
    expect(body['messages'][0].content[1].cache_control).toBeUndefined();
    expect(body['fallbacks']).toBe('default');
    expect(headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    // identifiers are the server's, not something to ask a model to copy
    expect(JSON.stringify(body['messages'])).not.toContain('concept-1');
  });

  it('asks a classification of the small model, which is sent no fallback', async () => {
    const { provider, sent } = providerAnswering({ text: JSON.stringify({ outcome: 'pass', rationale: 'clear' }) });
    await provider.judge(judgeRequest('ambiguity_clarity'));
    expect(sent[0]!.body['model']).toBe(CLASSIFIER_MODEL);
    expect(sent[0]!.body['fallbacks']).toBeUndefined();
    expect(sent[0]!.headers.get('anthropic-beta')).toBeNull();
  });

  it('asks the solve and the cross-checks at xhigh, and shows documents as their words', async () => {
    for (const check of ['answer_verification', 'item_solution_key_consistency', 'distractor_validity'] as const) {
      const { provider, sent } = providerAnswering({ text: '{"answer":"a","outcome":"pass","rationale":"r"}' });
      await provider.judge(judgeRequest(check, { stem: parseQuestionText('plain words with $x^2$') }));
      expect(sent[0]!.body['model']).toBe(WRITER_MODEL);
      expect(sent[0]!.body['output_config'].effort).toBe('xhigh');
      expect(sent[0]!.body['messages'][0].content[0].text).not.toContain('schemaVersion');
      expect(sent[0]!.body['messages'][0].content[0].text).toContain('plain words with $x^2$');
    }
  });
});

describe('what comes back', () => {
  it('maps a choice question to the authored item, its solution and the confidence', async () => {
    const { provider } = providerAnswering({ text: JSON.stringify(CHOICE) });
    const answered = await provider.propose(proposalRequest());
    expect(answered.ok).toBe(true);
    if (!answered.ok) return;
    expect(answered.value.confidence).toBe(1);
    expect(answered.value.usage).toEqual(billed);
    expect(answered.value.body).toMatchObject({
      responseSpec: { itemType: 'SINGLE_CORRECT_MCQ', correctOptionId: 'b' },
      taxonomyTags: [{ conceptIdentityId: 'concept-1', taxonomyVersionId: 'version-1', weight: 1, isPrimary: true }],
      difficultyEstimate: 'moderate',
      subject: 'physics',
      licensing: { status: 'owned' },
      solution: { finalAnswerAssertion: { kind: 'OPTION', optionId: 'b' } },
    });
    const analyses = (answered.value.body['solution'] as any).distractorAnalyses;
    expect(analyses.map((one: any) => one.optionId)).toEqual(['a', 'c']);
  });

  it('maps a numeric question with its unit and tolerance', async () => {
    const { provider } = providerAnswering({ text: JSON.stringify(NUMERIC) });
    const answered = await provider.propose(proposalRequest('NUMERIC'));
    expect(answered.ok && answered.value.body['responseSpec']).toMatchObject({
      spec: { expectedValue: '9.8', comparisonMode: 'ABSOLUTE_TOLERANCE', toleranceValue: '0.1', unit: { canonical: 'm/s' } },
    });
  });

  it.each([
    ['three options', 'SINGLE_CORRECT_MCQ', { ...CHOICE, options: CHOICE.options.slice(1) }],
    ['an empty option', 'SINGLE_CORRECT_MCQ', { ...CHOICE, options: [...CHOICE.options.slice(1), { text: ' ', mistake: '' }] }],
    ['no solution', 'SINGLE_CORRECT_MCQ', { ...CHOICE, solutionSteps: [] }],
    ['an answer that is no number', 'NUMERIC', { ...NUMERIC, answer: 'ten' }],
    ['a tolerance below nothing', 'NUMERIC', { ...NUMERIC, tolerance: '-1' }],
  ])('refuses %s whole, and still says what it cost', async (_name, itemType, reply) => {
    const { provider } = providerAnswering({ text: JSON.stringify(reply) });
    const answered = await provider.propose(proposalRequest(itemType));
    expect(!answered.ok && answered.error).toMatchObject({ code: 'PROVIDER_REPLY_MALFORMED', detail: { usage: billed } });
  });

  it.each([
    ['refusal', 'PROVIDER_REFUSED', 'RuleViolation'],
    ['max_tokens', 'PROVIDER_REPLY_CUT_OFF', 'PreconditionFailed'],
    ['model_context_window_exceeded', 'PROVIDER_REPLY_CUT_OFF', 'PreconditionFailed'],
    ['schema_enforcement_failed', 'PROVIDER_REPLY_MALFORMED', 'Unavailable'],
    ['pause_turn', 'PROVIDER_REPLY_MALFORMED', 'Unavailable'],
  ])('turns the stop reason %s into %s, never half an answer', async (stop, code, kind) => {
    // a whole, well-formed question: the stop reason alone refuses it
    const { provider } = providerAnswering({ stop, text: JSON.stringify(CHOICE) });
    const answered = await provider.propose(proposalRequest());
    expect(!answered.ok && answered.error).toMatchObject({ code, kind, detail: { usage: billed } });
  });

  it('refuses text that is not the shape asked for', async () => {
    for (const text of ['{"outcome":', '[1]', 'null']) {
      const { provider } = providerAnswering({ text });
      const answered = await provider.judge(judgeRequest('ambiguity_clarity'));
      expect(!answered.ok && answered.error.code).toBe('PROVIDER_REPLY_MALFORMED');
    }
  });

  it('reads only what follows a fallback, and bills every attempt', async () => {
    const attempt = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const { provider } = providerAnswering({
      fallbackAfter: '{"outcome":"fa',
      text: '{"outcome":"pass","rationale":"fine"}',
      finalUsage: { iterations: [{ type: 'message', ...attempt }, { type: 'fallback_message', ...attempt }] },
    });
    const answered = await provider.judge(judgeRequest('distractor_validity'));
    expect(answered.ok && answered.value).toEqual({
      output: { outcome: 'pass', rationale: 'fine' },
      usage: { inputTokens: 20, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 },
    });
  });

  it.each([
    [429, 'Unavailable', 'PROVIDER_UNAVAILABLE'],
    [529, 'Unavailable', 'PROVIDER_UNAVAILABLE'],
    [500, 'Unavailable', 'PROVIDER_UNAVAILABLE'],
    [401, 'Unavailable', 'PROVIDER_CREDENTIAL_REFUSED'],
    [400, 'PreconditionFailed', 'PROVIDER_REQUEST_REFUSED'],
  ])('turns HTTP %i into %s %s', async (status, kind, code) => {
    const { provider } = providerAnswering({ status });
    const answered = await provider.judge(judgeRequest('safety_appropriateness'));
    expect(!answered.ok && answered.error).toMatchObject({ kind, code });
  });

  it('sends nothing for a version this release does not hold, or a task it cannot read', async () => {
    const { provider, sent } = providerAnswering({});
    const unknown = await provider.judge({ ...judgeRequest('ambiguity_clarity'), promptVersionId: SCOPE.runId });
    const unreadable = await provider.propose({ ...proposalRequest(), task: { itemType: 'ESSAY' } });
    expect([!unknown.ok && unknown.error.code, !unreadable.ok && unreadable.error.code]).toEqual(['PROMPT_VERSION_UNAVAILABLE', 'PROPOSAL_TASK_INVALID']);
    expect(sent).toHaveLength(0);
  });

  it('bounds a call by what it may answer and what it is sent', () => {
    const { provider } = providerAnswering({});
    const request = proposalRequest();
    expect(provider.ceilingOf(request)).toBeGreaterThan(PROPOSAL_ENTRY.prompt.maxTokens + PROPOSAL_ENTRY.prompt.system.length);
    expect(provider.ceilingOf(judgeRequest('ambiguity_clarity'))).toBeGreaterThan(CHECK_ENTRIES.ambiguity_clarity.prompt.maxTokens);
  });
});

describe('the catalogue and the prices', () => {
  it('names one version for each task, the same every time it is asked', () => {
    expect(CATALOGUE).toHaveLength(7);
    expect(new Set(CATALOGUE.map((entry) => entry.promptVersionId)).size).toBe(7);
    expect(new Set(CATALOGUE.map((entry) => entry.modelVersionId)).size).toBe(2);
  });

  it('prices every model it can be billed for, and holds a limit at the dearest of them', () => {
    for (const entry of CATALOGUE) expect(PRICES[entry.providerModelId]).toBeDefined();
    expect(DEAREST_PER_MILLION).toBe(25);
    expect(tokensFor(10)).toBe(400_000);
    expect(dearestDollars(tokensFor(10))).toBe(10);
  });
});
