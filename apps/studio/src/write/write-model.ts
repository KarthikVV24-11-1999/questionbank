import type { ContentBody } from '@questionbank/content-renderer';
import type { AuthoringFinalAnswer, AuthoringSolutionForQuestion, DifficultyBand } from '@questionbank/contracts/content-schemas';
import type { ServerItem } from './wire.js';
import { bodyIsEmpty, emptyBody, notationAlternativeErrors, toContentBody, type BodyDraft, type FieldError } from '../authoring/body-draft.js';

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
  readonly body: BodyDraft;
  /** Why a student would pick this one: kept on the solution, asked here while the teacher has the question in mind. */
  readonly misconception: string;
}
export interface StepDraft {
  readonly stepId: string;
  readonly body: BodyDraft;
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
  readonly stem: BodyDraft;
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
    stem: emptyBody(),
    options: OPTION_IDS.map((optionId) => ({ optionId, body: emptyBody(), misconception: '' })),
    correctOptionId: null,
    expectedValue: '',
    tolerance: '',
    unit: '',
    steps: [{ stepId: nextStepId(), body: emptyBody() }],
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

const alternativeText = 'Describe this equation in words, for someone who cannot see it.';
function alternatives(body: BodyDraft, prefix: string): Missing[] {
  return notationAlternativeErrors(body, 'X', prefix, prefix).map((error: FieldError) => ({ field: error.fieldId, text: alternativeText }));
}

/** Everything the page can name as still to do before the question can be kept in an account and sent. Several at once, each beside its field. */
export function whatIsMissing(draft: WriteDraft, subjectsToChooseFrom: number): readonly Missing[] {
  const missing: Missing[] = [];
  if (subjectsToChooseFrom > 1 && draft.subject === '') missing.push({ field: FIELDS.subject, text: 'Choose the subject this question is in.' });
  if (draft.topicId === '') missing.push({ field: FIELDS.topic, text: 'Choose the topic.' });
  if (bodyIsEmpty(draft.stem)) missing.push({ field: 'stem-block-0', text: 'Write the question.' });
  missing.push(...alternatives(draft.stem, 'stem'));
  if (draft.kind === 'SINGLE_CORRECT_MCQ') {
    draft.options.forEach((option, index) => {
      if (bodyIsEmpty(option.body)) missing.push({ field: `${optionField(option.optionId)}-block-0`, text: `Option ${index + 1} is empty.` });
      missing.push(...alternatives(option.body, optionField(option.optionId)));
    });
    if (draft.correctOptionId === null) missing.push({ field: FIELDS.answer, text: 'Mark the right option.' });
  } else if (draft.expectedValue.trim().length === 0) {
    missing.push({ field: FIELDS.numeric, text: 'Give the right answer, as a number.' });
  } else if (!DECIMAL.test(draft.expectedValue.trim())) {
    missing.push({ field: FIELDS.numeric, text: 'The right answer must be a number, such as 9.8 or 0.002.' });
  }
  if (draft.kind === 'NUMERIC' && draft.tolerance.trim().length > 0 && !DECIMAL.test(draft.tolerance.trim())) missing.push({ field: 'tolerance', text: 'The allowed difference must be a number, or left empty.' });
  if (draft.steps.every((step) => bodyIsEmpty(step.body))) missing.push({ field: `${stepField(draft.steps[0]?.stepId ?? 'none')}-block-0`, text: 'Write the worked solution.' });
  for (const step of draft.steps) missing.push(...alternatives(step.body, stepField(step.stepId)));
  if (draft.source === null) missing.push({ field: FIELDS.source, text: 'Say where the question came from.' });
  if (draft.source === 'licensed' && draft.licenceReference.trim().length === 0) missing.push({ field: FIELDS.licence, text: 'Say what licence or permission covers it.' });
  return missing;
}

/** The sentence beside the solution when it says one thing and the question marks another. */
export const DISAGREEMENT = 'The solution gives a different final answer from the one marked right. Change one so that they agree.';

/* ---- to the server ---- */

export interface Content {
  readonly stem: ContentBody;
  readonly responseSpec: Record<string, unknown>;
  readonly taxonomyTags: readonly { conceptIdentityId: string; taxonomyVersionId: string; weight: number; isPrimary: boolean }[];
  readonly difficultyEstimate: DifficultyBand;
  readonly provenance: Record<string, unknown>;
  readonly licensing: Record<string, unknown>;
}

export function toItemContent(draft: WriteDraft): Content {
  const responseSpec: Record<string, unknown> =
    draft.kind === 'SINGLE_CORRECT_MCQ'
      ? {
          itemType: 'SINGLE_CORRECT_MCQ',
          options: draft.options.map((option, index) => ({ optionId: option.optionId, ordinal: index + 1, body: toContentBody(option.body) })),
          correctOptionId: draft.correctOptionId as string,
        }
      : {
          itemType: 'NUMERIC',
          spec: {
            expectedValue: draft.expectedValue.trim(),
            comparisonMode: draft.tolerance.trim().length > 0 ? 'ABSOLUTE_TOLERANCE' : 'EXACT',
            ...(draft.tolerance.trim().length > 0 ? { toleranceValue: draft.tolerance.trim() } : {}),
            ...(draft.unit.trim().length > 0 ? { unit: { canonical: draft.unit.trim(), acceptedEquivalents: [], required: false } } : {}),
            acceptedForms: ['DECIMAL', 'INTEGER', 'SCIENTIFIC'],
          },
        };
  return {
    stem: toContentBody(draft.stem),
    responseSpec,
    taxonomyTags: [{ conceptIdentityId: draft.topicId, taxonomyVersionId: draft.taxonomyVersionId, weight: 1, isPrimary: true }],
    difficultyEstimate: draft.difficulty,
    provenance: { sourceType: draft.source === 'licensed' ? 'licensed' : 'original' },
    licensing:
      draft.source === 'licensed'
        ? { status: 'licensed', licenseRef: draft.licenceReference.trim(), ...(draft.credit.trim().length > 0 ? { attribution: draft.credit.trim() } : {}) }
        : { status: 'owned' },
  };
}

/** The server's body is the renderer's, said in looser types: the same document, read through the one shape this app edits. */
const asBody = (body: unknown): ContentBody => body as ContentBody;
const paragraph = (text: string): ContentBody => toContentBody({ blocks: [{ kind: 'TEXT', value: text }] });

export function toSolutionContent(draft: WriteDraft): Record<string, unknown> {
  const said = solutionSays(draft).trim();
  const finalAnswerAssertion: AuthoringFinalAnswer = draft.kind === 'SINGLE_CORRECT_MCQ' ? { kind: 'OPTION', optionId: said } : { kind: 'NUMERIC', value: said, ...(draft.unit.trim().length > 0 ? { unit: draft.unit.trim() } : {}) };
  const analyses = draft.kind === 'SINGLE_CORRECT_MCQ' ? draft.options.filter((option) => option.optionId !== draft.correctOptionId && option.misconception.trim().length > 0).map((option) => ({ optionId: option.optionId, misconception: paragraph(option.misconception.trim()) })) : [];
  return {
    finalAnswerAssertion,
    steps: draft.steps.filter((step) => !bodyIsEmpty(step.body)).map((step, index) => ({ ordinal: index + 1, body: toContentBody(step.body), conceptRefs: [] })),
    ...(analyses.length > 0 ? { distractorAnalyses: analyses } : {}),
  };
}

/* ---- from the server ---- */

/** The body as a teacher edits it, or `null` where the content holds something this page cannot yet edit (a picture, a list, a table). */
export function bodyFromContent(body: ContentBody): BodyDraft | null {
  const blocks: BodyDraft['blocks'][number][] = [];
  for (const block of body.blocks) {
    if (block.kind === 'PARAGRAPH') {
      if (block.inlines.some((inline) => inline.kind !== 'TEXT')) return null;
      blocks.push({ kind: 'TEXT', value: block.inlines.map((inline) => (inline.kind === 'TEXT' ? inline.value : '')).join('') });
    } else if (block.kind === 'MATH_BLOCK') blocks.push({ kind: 'MATH', latex: block.latex, textAlternative: block.textAlternative });
    else if (block.kind === 'CHEM_BLOCK') blocks.push({ kind: 'CHEM', notation: block.notation, textAlternative: block.textAlternative });
    else return null;
  }
  return { blocks: blocks.length === 0 ? emptyBody().blocks : blocks };
}

export type Opened = { readonly kind: 'editable'; readonly draft: WriteDraft } | { readonly kind: 'unsupported' };

export function draftFromServer(item: ServerItem, solution: AuthoringSolutionForQuestion | null): Opened {
  const version = item.versions.at(-1);
  if (version === undefined || (version.itemType !== 'SINGLE_CORRECT_MCQ' && version.itemType !== 'NUMERIC')) return { kind: 'unsupported' };
  const stem = bodyFromContent(asBody(version.stem));
  if (stem === null) return { kind: 'unsupported' };
  const spec = version.responseSpec;
  const options: OptionDraft[] = [];
  if (version.itemType === 'SINGLE_CORRECT_MCQ') {
    for (const option of spec.options ?? []) {
      const body = bodyFromContent(asBody(option.body));
      if (body === null) return { kind: 'unsupported' };
      const analysis = solution?.content.distractorAnalyses?.find((one) => one.optionId === option.optionId);
      const note = analysis === undefined ? '' : (analysis.misconception.blocks as readonly { inlines?: readonly { value?: string }[] }[]).map((block) => (block.inlines ?? []).map((inline) => inline.value ?? '').join('')).join('\n');
      options.push({ optionId: option.optionId, body, misconception: note });
    }
  }
  const steps: StepDraft[] = [];
  for (const step of solution?.content.steps ?? []) {
    const body = bodyFromContent(asBody(step.body));
    if (body === null) return { kind: 'unsupported' };
    steps.push({ stepId: nextStepId(), body });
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
