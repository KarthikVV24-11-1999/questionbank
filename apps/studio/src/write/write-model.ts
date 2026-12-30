import type { AuthoringFinalAnswer, AuthoringItem, AuthoringSolutionForQuestion, DifficultyBand } from '@questionbank/contracts/content-schemas';
import { checkEquation, findEquations, parseQuestionText, questionTextOf, unclosedDollar, type Body } from '@questionbank/question-text';

/**
 * What a teacher is writing, as one thing: the question, its worked solution and where it came from. The page keeps this, the server keeps what this turns into, and the two are
 * the same facts in different shapes. Everything here is pure, so that the rules a teacher is told ("the second option is empty") are tested without a browser.
 *
 * Nothing here decides whether a question may be reviewed: that is the server's, and the page says what it is told. What this decides is the narrower question of what the
 * page can name before it asks, and whether the draft is whole enough to be kept in an account at all (the server refuses a body with nothing in it).
 */
export type Kind = 'SINGLE_CORRECT_MCQ' | 'NUMERIC';
export type Source = 'own' | 'licensed';

export interface OptionDraft {
  readonly optionId: string;
  /** What the teacher typed: words with `$…$` equations in them. */
  readonly body: string;
  /** Why a student would pick this one: kept on the solution, asked here while the teacher has the question in mind. */
  readonly misconception: string;
}
export interface StepDraft {
  readonly stepId: string;
  readonly body: string;
}
export interface WriteDraft {
  /** Absent until the server has kept the question. */
  readonly itemId: string | null;
  readonly solutionId: string | null;
  readonly subject: string;
  readonly topicId: string;
  readonly taxonomyVersionId: string;
  readonly kind: Kind;
  readonly difficulty: DifficultyBand;
  readonly stem: string;
  /** The teacher's description of each equation, by equation, for a student who cannot see it. */
  readonly descriptions: Readonly<Record<string, string>>;
  readonly options: readonly OptionDraft[];
  readonly correctOptionId: string | null;
  readonly expectedValue: string;
  readonly tolerance: string;
  readonly unit: string;
  readonly steps: readonly StepDraft[];
  /** What the solution says the answer is. Absent until the teacher says something different from the answer marked right: until then the solution follows it. */
  readonly solutionAnswer: string | null;
  /** Never preselected. */
  readonly source: Source | null;
  readonly licenceReference: string;
  readonly credit: string;
}

export const OPTION_IDS = ['a', 'b', 'c', 'd'] as const;
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/u;

let counter = 0;
export const nextStepId = (): string => `step-${(counter += 1)}-${Math.random().toString(36).slice(2, 7)}`;

export function blankDraft(subject = ''): WriteDraft {
  return {
    itemId: null,
    solutionId: null,
    subject,
    topicId: '',
    taxonomyVersionId: '',
    kind: 'SINGLE_CORRECT_MCQ',
    difficulty: 'moderate',
    stem: '',
    descriptions: {},
    options: OPTION_IDS.map((optionId) => ({ optionId, body: '', misconception: '' })),
    correctOptionId: null,
    expectedValue: '',
    tolerance: '',
    unit: '',
    steps: [{ stepId: nextStepId(), body: '' }],
    solutionAnswer: null,
    source: null,
    licenceReference: '',
    credit: '',
  };
}

/** What the solution says the answer is: what the teacher said it is, or else the answer marked right. */
export function solutionSays(draft: WriteDraft): string {
  if (draft.solutionAnswer !== null) return draft.solutionAnswer;
  return draft.kind === 'NUMERIC' ? draft.expectedValue : (draft.correctOptionId ?? '');
}
export function solutionDisagrees(draft: WriteDraft): boolean {
  const key = draft.kind === 'NUMERIC' ? draft.expectedValue.trim() : (draft.correctOptionId ?? '');
  const said = solutionSays(draft).trim();
  return key.length > 0 && said.length > 0 && said !== key;
}

/** A thing still to do, in the words a teacher would use, and the field it belongs beside. */
export interface Missing {
  readonly field: string;
  readonly text: string;
}
export const FIELDS = { subject: 'subject', topic: 'topic', stem: 'stem', answer: 'answer', numeric: 'expected-value', solution: 'solution', source: 'source', licence: 'licence-reference' } as const;
export const optionField = (optionId: string): string => `option-${optionId}`;
export const stepField = (stepId: string): string => `step-${stepId}`;

const bodyIsEmpty = (text: string): boolean => text.trim().length === 0;

/** The equations in a box that cannot be drawn, each named in plain words; checked as the teacher types, and again by the server when the question is sent. */
export function equationProblems(text: string): string[] {
  return findEquations(text).flatMap((equation) => {
    const problem = checkEquation(equation);
    return problem === null ? [] : [`${problem} (${equation.source})`];
  });
}
export const dollarProblem = (text: string): string | null => (unclosedDollar(text) ? 'A dollar sign is opened and never closed, so it is kept as a dollar sign. Write \\$ for one, or close the equation with a second $.' : null);
function equationsIn(text: string, field: string): Missing[] {
  return equationProblems(text).map((problem) => ({ field, text: problem }));
}

/** Everything the page can name as still to do before the question can be kept in an account and sent. Several at once, each beside its field. */
export function whatIsMissing(draft: WriteDraft, subjectsToChooseFrom: number): readonly Missing[] {
  const missing: Missing[] = [];
  // the subject comes with the topic; it is only asked for by itself where a topic does not say one
  if (subjectsToChooseFrom > 1 && draft.subject === '' && draft.topicId !== '') missing.push({ field: FIELDS.subject, text: 'Choose the subject this question is in.' });
  if (draft.topicId === '') missing.push({ field: FIELDS.topic, text: 'Choose the topic.' });
  if (bodyIsEmpty(draft.stem)) missing.push({ field: FIELDS.stem, text: 'Write the question.' });
  missing.push(...equationsIn(draft.stem, FIELDS.stem));
  if (draft.kind === 'SINGLE_CORRECT_MCQ') {
    draft.options.forEach((option, index) => {
      if (bodyIsEmpty(option.body)) missing.push({ field: optionField(option.optionId), text: `Option ${index + 1} is empty.` });
      missing.push(...equationsIn(option.body, optionField(option.optionId)));
    });
    if (draft.correctOptionId === null) missing.push({ field: FIELDS.answer, text: 'Mark the right option.' });
  } else if (draft.expectedValue.trim().length === 0) {
    missing.push({ field: FIELDS.numeric, text: 'Give the right answer, as a number.' });
  } else if (!DECIMAL.test(draft.expectedValue.trim())) {
    missing.push({ field: FIELDS.numeric, text: 'The right answer must be a number, such as 9.8 or 0.002.' });
  }
  if (draft.kind === 'NUMERIC' && draft.tolerance.trim().length > 0 && !DECIMAL.test(draft.tolerance.trim())) missing.push({ field: 'tolerance', text: 'The allowed difference must be a number, or left empty.' });
  if (draft.steps.every((step) => bodyIsEmpty(step.body))) missing.push({ field: stepField(draft.steps[0]?.stepId ?? 'none'), text: 'Write the worked solution.' });
  for (const step of draft.steps) missing.push(...equationsIn(step.body, stepField(step.stepId)));
  if (draft.source === null) missing.push({ field: FIELDS.source, text: 'Say where the question came from.' });
  if (draft.source === 'licensed' && draft.licenceReference.trim().length === 0) missing.push({ field: FIELDS.licence, text: 'Say what licence or permission covers it.' });
  return missing;
}

/** The sentence beside the solution when it says one thing and the question marks another. */
export const DISAGREEMENT = 'The solution gives a different final answer from the one marked right. Change one so that they agree.';

/* ---- to the server ---- */

export interface Content {
  readonly stem: Body;
  readonly responseSpec: Record<string, unknown>;
  readonly taxonomyTags: readonly { conceptIdentityId: string; taxonomyVersionId: string; weight: number; isPrimary: boolean }[];
  readonly difficultyEstimate: DifficultyBand;
  readonly provenance: Record<string, unknown>;
  readonly licensing: Record<string, unknown>;
}

/** Whom a licensed question credits: who asked to be named, or else the licence, since a licence cannot be recorded with no one to credit. */
const credited = (draft: WriteDraft): string => (draft.credit.trim().length > 0 ? draft.credit.trim() : draft.licenceReference.trim());

export function toItemContent(draft: WriteDraft): Content {
  const responseSpec: Record<string, unknown> =
    draft.kind === 'SINGLE_CORRECT_MCQ'
      ? {
          itemType: 'SINGLE_CORRECT_MCQ',
          options: draft.options.map((option, index) => ({ optionId: option.optionId, ordinal: index + 1, body: parseQuestionText(option.body, draft.descriptions) })),
          correctOptionId: draft.correctOptionId as string,
        }
      : {
          itemType: 'NUMERIC',
          spec: {
            expectedValue: draft.expectedValue.trim(),
            comparisonMode: draft.tolerance.trim().length > 0 ? 'ABSOLUTE_TOLERANCE' : 'EXACT',
            ...(draft.tolerance.trim().length > 0 ? { toleranceValue: draft.tolerance.trim() } : {}),
            ...(draft.unit.trim().length > 0 ? { unit: { canonical: draft.unit.trim(), acceptedEquivalents: [], required: false } } : {}),
            // the forms the server's scoring knows; a whole number is written as a decimal, so no form of its own is offered
            acceptedForms: ['DECIMAL', 'SCIENTIFIC'],
          },
        };
  return {
    stem: parseQuestionText(draft.stem, draft.descriptions),
    responseSpec,
    taxonomyTags: [{ conceptIdentityId: draft.topicId, taxonomyVersionId: draft.taxonomyVersionId, weight: 1, isPrimary: true }],
    difficultyEstimate: draft.difficulty,
    // licensed work names whom to credit, which the server asks of it: the person asked for if one was named, and otherwise the licence itself
    provenance: draft.source === 'licensed' ? { sourceType: 'licensed', authorRef: credited(draft) } : { sourceType: 'original' },
    licensing:
      draft.source === 'licensed'
        ? { status: 'licensed', licenseRef: draft.licenceReference.trim(), attribution: credited(draft) }
        : { status: 'owned' },
  };
}

const paragraph = (text: string, descriptions: WriteDraft['descriptions']): Body => parseQuestionText(text, descriptions);

export function toSolutionContent(draft: WriteDraft): Record<string, unknown> {
  const said = solutionSays(draft).trim();
  const finalAnswerAssertion: AuthoringFinalAnswer = draft.kind === 'SINGLE_CORRECT_MCQ' ? { kind: 'OPTION', optionId: said } : { kind: 'NUMERIC', value: said, ...(draft.unit.trim().length > 0 ? { unit: draft.unit.trim() } : {}) };
  const analyses = draft.kind === 'SINGLE_CORRECT_MCQ' ? draft.options.filter((option) => option.optionId !== draft.correctOptionId && option.misconception.trim().length > 0).map((option) => ({ optionId: option.optionId, misconception: paragraph(option.misconception.trim(), draft.descriptions) })) : [];
  return {
    finalAnswerAssertion,
    steps: draft.steps.filter((step) => !bodyIsEmpty(step.body)).map((step, index) => ({ ordinal: index + 1, body: parseQuestionText(step.body, draft.descriptions), conceptRefs: [] })),
    ...(analyses.length > 0 ? { distractorAnalyses: analyses } : {}),
  };
}

/* ---- from the server ---- */

export type Opened = { readonly kind: 'editable'; readonly draft: WriteDraft } | { readonly kind: 'unsupported' };

export function draftFromServer(item: AuthoringItem, solution: AuthoringSolutionForQuestion | null): Opened {
  const version = item.versions.at(-1);
  if (version === undefined || (version.itemType !== 'SINGLE_CORRECT_MCQ' && version.itemType !== 'NUMERIC')) return { kind: 'unsupported' };
  const stemSaid = questionTextOf(version.stem);
  if (stemSaid === null) return { kind: 'unsupported' };
  const stem = stemSaid.text;
  const descriptions: Record<string, string> = { ...stemSaid.descriptions };
  const spec = version.responseSpec;
  const options: OptionDraft[] = [];
  if (version.itemType === 'SINGLE_CORRECT_MCQ') {
    for (const option of spec.options ?? []) {
      const said = questionTextOf(option.body);
      if (said === null) return { kind: 'unsupported' };
      Object.assign(descriptions, said.descriptions);
      const body = said.text;
      const analysis = solution?.content.distractorAnalyses?.find((one) => one.optionId === option.optionId);
      const note = analysis === undefined ? '' : (questionTextOf(analysis.misconception)?.text ?? '');
      options.push({ optionId: option.optionId, body, misconception: note });
    }
  }
  const steps: StepDraft[] = [];
  for (const step of solution?.content.steps ?? []) {
    const said = questionTextOf(step.body);
    if (said === null) return { kind: 'unsupported' };
    Object.assign(descriptions, said.descriptions);
    steps.push({ stepId: nextStepId(), body: said.text });
  }
  const tag = version.taxonomyTags.find((one) => one.isPrimary) ?? version.taxonomyTags[0];
  const numeric = spec.spec;
  const blank = blankDraft(item.authoringSubject ?? '');
  const key = version.itemType === 'NUMERIC' ? (numeric?.expectedValue ?? '') : (spec.correctOptionId ?? '');
  const assertion = solution?.content.finalAnswerAssertion;
  const said = assertion === undefined ? null : version.itemType === 'NUMERIC' ? (assertion.value ?? '') : (assertion.optionId ?? '');
  return {
    kind: 'editable',
    draft: {
      ...blank,
      itemId: item.itemId,
      solutionId: solution?.solutionId ?? null,
      kind: version.itemType,
      topicId: tag?.conceptIdentityId ?? '',
      taxonomyVersionId: tag?.taxonomyVersionId ?? '',
      difficulty: version.difficultyEstimate,
      stem,
      descriptions,
      options: options.length > 0 ? options : blank.options,
      correctOptionId: version.itemType === 'SINGLE_CORRECT_MCQ' ? (spec.correctOptionId ?? null) : null,
      expectedValue: numeric?.expectedValue ?? '',
      tolerance: numeric?.toleranceValue ?? '',
      unit: numeric?.unit?.canonical ?? '',
      steps: steps.length > 0 ? steps : blank.steps,
      solutionAnswer: said === null || said === key ? null : said,
      source: version.provenance.sourceType === 'licensed' ? 'licensed' : version.provenance.sourceType === 'original' ? 'own' : null,
      licenceReference: version.licensing.licenseRef ?? '',
      credit: version.licensing.attribution ?? '',
    },
  };
}
