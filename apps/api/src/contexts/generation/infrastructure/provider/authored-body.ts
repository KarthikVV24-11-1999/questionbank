import { parseQuestionText, questionTextOf } from '@questionbank/question-text';

/**
 * Between the words a model writes and the document the server keeps. A model is asked for text with `$…$` in it, as a teacher types, and the same parser
 * reads both; what a model is shown to judge is turned back into that text.
 */

type Json = Readonly<Record<string, unknown>>;

const OPTION_IDS = ['a', 'b', 'c', 'd'] as const;

export interface ProposalTask {
  readonly itemType: 'SINGLE_CORRECT_MCQ' | 'NUMERIC';
  readonly subject: string;
  readonly difficulty: string;
  readonly conceptIdentityId: string;
  readonly taxonomyVersionId: string;
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const words = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const number = (value: unknown): value is string => words(value) && Number.isFinite(Number(value));

export function proposalTaskOf(task: Json): ProposalTask | undefined {
  const { itemType, subject, difficulty, conceptIdentityId, taxonomyVersionId } = task;
  if (itemType !== 'SINGLE_CORRECT_MCQ' && itemType !== 'NUMERIC') return undefined;
  if (!words(subject) || !words(difficulty) || !words(conceptIdentityId) || !words(taxonomyVersionId)) return undefined;
  return { itemType, subject, difficulty, conceptIdentityId, taxonomyVersionId };
}

/** The authored item a reply describes, or nothing at all when any part of it is missing or cannot be right: never half a question. */
export function authoredBodyOf(reply: unknown, task: ProposalTask): Json | undefined {
  if (!isObject(reply) || !words(reply['stem'])) return undefined;
  const steps = reply['solutionSteps'];
  if (!Array.isArray(steps) || steps.length === 0 || !steps.every(words)) return undefined;

  let responseSpec: Json;
  let finalAnswerAssertion: Json;
  let distractorAnalyses: Json[] = [];

  if (task.itemType === 'SINGLE_CORRECT_MCQ') {
    const options = reply['options'];
    const correct = reply['correctOption'];
    if (!Array.isArray(options) || options.length !== OPTION_IDS.length || !options.every((option) => isObject(option) && words(option['text']))) return undefined;
    if (typeof correct !== 'number' || OPTION_IDS[correct - 1] === undefined) return undefined;
    const correctOptionId = OPTION_IDS[correct - 1] as string;
    responseSpec = {
      itemType: task.itemType,
      options: options.map((option: Json, index) => ({ optionId: OPTION_IDS[index], ordinal: index + 1, body: parseQuestionText(option['text'] as string) })),
      correctOptionId,
    };
    finalAnswerAssertion = { kind: 'OPTION', optionId: correctOptionId };
    distractorAnalyses = options.flatMap((option: Json, index) =>
      index !== correct - 1 && words(option['mistake']) ? [{ optionId: OPTION_IDS[index], misconception: parseQuestionText(option['mistake']) }] : [],
    );
  } else {
    const { answer, unit, tolerance } = reply;
    if (!number(answer) || typeof unit !== 'string' || typeof tolerance !== 'string') return undefined;
    if (tolerance.trim().length > 0 && !(Number(tolerance) > 0)) return undefined;
    responseSpec = {
      itemType: task.itemType,
      spec: {
        expectedValue: answer.trim(),
        comparisonMode: tolerance.trim().length > 0 ? 'ABSOLUTE_TOLERANCE' : 'EXACT',
        ...(tolerance.trim().length > 0 ? { toleranceValue: tolerance.trim() } : {}),
        ...(unit.trim().length > 0 ? { unit: { canonical: unit.trim(), acceptedEquivalents: [], required: false } } : {}),
        acceptedForms: ['DECIMAL', 'SCIENTIFIC'],
      },
    };
    finalAnswerAssertion = { kind: 'NUMERIC', value: answer.trim(), ...(unit.trim().length > 0 ? { unit: unit.trim() } : {}) };
  }

  return {
    stem: parseQuestionText(reply['stem']),
    responseSpec,
    taxonomyTags: [{ conceptIdentityId: task.conceptIdentityId, taxonomyVersionId: task.taxonomyVersionId, weight: 1, isPrimary: true }],
    difficultyEstimate: task.difficulty,
    subject: task.subject,
    licensing: { status: 'owned' },
    solution: {
      finalAnswerAssertion,
      steps: steps.map((step: string, index) => ({ ordinal: index + 1, body: parseQuestionText(step), conceptRefs: [] })),
      ...(distractorAnalyses.length > 0 ? { distractorAnalyses } : {}),
    },
  };
}

/** Every stored document in what a check is shown, as the words it was written from: fewer tokens, and what a reader would see. */
export function asWords(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(asWords);
  if (!isObject(value)) return value;
  if (value['schemaVersion'] === 1 && Array.isArray(value['blocks'])) {
    const said = questionTextOf({ blocks: value['blocks'] });
    // a document the parser cannot say (a figure, a table) is shown as it is rather than left out
    return said === null ? value : said.text;
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, asWords(entry)]));
}
