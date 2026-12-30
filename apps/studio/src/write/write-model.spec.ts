import { describe, expect, it } from 'vitest';
import type { AuthoringItem, AuthoringSolutionForQuestion } from '@questionbank/contracts/content-schemas';
import { AuthoringItemContentSchema } from '@questionbank/contracts/content-schemas';
import { blankDraft, draftFromServer, solutionDisagrees, solutionSays, toItemContent, toSolutionContent, whatIsMissing, type WriteDraft } from './write-model.js';

const text = (value: string): string => value;
const whole = (): WriteDraft => ({
  ...blankDraft('physics'),
  topicId: 'c-mech',
  taxonomyVersionId: 'tv-1',
  stem: text('A block slides down a ramp. What is its acceleration?'),
  options: ['g', 'g sin θ', 'g cos θ', 'zero'].map((value, index) => ({ optionId: 'abcd'[index] as string, body: text(value), misconception: index === 1 ? '' : `thought ${index}` })),
  correctOptionId: 'b',
  steps: [{ stepId: 's1', body: text('Resolve the weight along the ramp.') }],
  source: 'own',
});

describe('what the page can name as still to do', () => {
  it('names everything missing from a blank page at once, each beside its field, in plain words', () => {
    const blank = blankDraft('');
    const named = whatIsMissing(blank, 2).map((one) => [one.field, one.text]);
    expect(named).toEqual([
      ['topic', 'Choose the topic.'],
      ['stem', 'Write the question.'],
      ['option-a', 'Option 1 is empty.'],
      ['option-b', 'Option 2 is empty.'],
      ['option-c', 'Option 3 is empty.'],
      ['option-d', 'Option 4 is empty.'],
      ['answer', 'Mark the right option.'],
      [expect.stringMatching(/^step-/u), 'Write the worked solution.'],
      ['source', 'Say where the question came from.'],
    ]);
    for (const one of whatIsMissing(blank, 2)) expect(one.text).not.toMatch(/[A-Z_]{4,}|\[|\(.*\)/u);
  });

  it('asks for the subject only once a topic is chosen that does not say it', () => {
    expect(whatIsMissing({ ...whole(), subject: '' }, 2).map((one) => [one.field, one.text])).toEqual([['subject', 'Choose the subject this question is in.']]);
  });

  it('does not ask for the subject of a person who has only one', () => {
    expect(whatIsMissing(blankDraft('physics'), 1).some((one) => one.field === 'subject')).toBe(false);
  });

  it('holds nothing against a whole question, and names the licence only when the source is licensed', () => {
    expect(whatIsMissing(whole(), 1)).toEqual([]);
    expect(whatIsMissing({ ...whole(), source: 'licensed' }, 1).map((one) => one.field)).toEqual(['licence-reference']);
    expect(whatIsMissing({ ...whole(), source: 'licensed', licenceReference: 'CC BY 4.0' }, 1)).toEqual([]);
  });

  it('names an equation that cannot be drawn, in plain words, beside the box it is in', () => {
    const broken = { ...whole(), stem: 'Find $\\frac{1}{$ now' };
    const named = whatIsMissing(broken, 1);
    expect(named.map((one) => one.field)).toEqual(['stem']);
    expect(named[0]?.text).toMatch(/^This equation cannot be drawn\./u);
    expect(whatIsMissing({ ...whole(), options: whole().options.map((option, at) => (at === 2 ? { ...option, body: '$\\ce{H2O->}$' } : option)) }, 1).map((one) => one.field)).toEqual(['option-c']);
    expect(whatIsMissing({ ...whole(), steps: [{ stepId: 's1', body: '$\\sqrt{$' }] }, 1).map((one) => one.field)).toEqual(['step-s1']);
  });

  it('asks for a number where the answer is one', () => {
    const numeric: WriteDraft = { ...whole(), kind: 'NUMERIC', expectedValue: 'nine', tolerance: 'a bit' };
    expect(whatIsMissing(numeric, 1).map((one) => one.text)).toEqual(['The right answer must be a number, such as 9.8 or 0.002.', 'The allowed difference must be a number, or left empty.']);
  });
});

describe('what is sent to the server', () => {
  it('makes a question from the draft: the key, the options in order, one primary topic, the source and its licence', () => {
    const content = toItemContent(whole());
    expect(content.responseSpec).toMatchObject({ itemType: 'SINGLE_CORRECT_MCQ', correctOptionId: 'b', options: [{ optionId: 'a', ordinal: 1 }, { optionId: 'b', ordinal: 2 }, { optionId: 'c', ordinal: 3 }, { optionId: 'd', ordinal: 4 }] });
    expect(content.taxonomyTags).toEqual([{ conceptIdentityId: 'c-mech', taxonomyVersionId: 'tv-1', weight: 1, isPrimary: true }]);
    expect(content.provenance).toEqual({ sourceType: 'original' });
    expect(content.licensing).toEqual({ status: 'owned' });
    expect(toItemContent({ ...whole(), source: 'licensed', licenceReference: ' CC BY 4.0 ', credit: '' })).toMatchObject({ provenance: { sourceType: 'licensed', authorRef: 'CC BY 4.0' }, licensing: { status: 'licensed', attribution: 'CC BY 4.0' } });
    expect(toItemContent({ ...whole(), source: 'licensed', licenceReference: ' CC BY 4.0 ', credit: 'A. Teacher' })).toMatchObject({ provenance: { sourceType: 'licensed', authorRef: 'A. Teacher' }, licensing: { status: 'licensed', licenseRef: 'CC BY 4.0', attribution: 'A. Teacher' } });
  });

  it('makes a numeric answer with its tolerance and unit only when they were given', () => {
    const numeric: WriteDraft = { ...whole(), kind: 'NUMERIC', expectedValue: '9.8', tolerance: '', unit: '' };
    expect(toItemContent(numeric).responseSpec).toMatchObject({ itemType: 'NUMERIC', spec: { expectedValue: '9.8', comparisonMode: 'EXACT' } });
    expect((toItemContent(numeric).responseSpec['spec'] as Record<string, unknown>)['unit']).toBeUndefined();
    expect(toItemContent({ ...numeric, tolerance: '0.1', unit: 'm/s²' }).responseSpec).toMatchObject({ spec: { comparisonMode: 'ABSOLUTE_TOLERANCE', toleranceValue: '0.1', unit: { canonical: 'm/s²' } } });
  });

  it('makes a solution that follows the answer marked right until it is told otherwise, and keeps the reasons only for the wrong options', () => {
    const draft = whole();
    expect(solutionSays(draft)).toBe('b');
    const content = toSolutionContent(draft);
    expect(content['finalAnswerAssertion']).toEqual({ kind: 'OPTION', optionId: 'b' });
    expect((content['distractorAnalyses'] as { optionId: string }[]).map((one) => one.optionId)).toEqual(['a', 'c', 'd']);
    expect(solutionDisagrees(draft)).toBe(false);
    const apart = { ...draft, solutionAnswer: 'c' };
    expect([solutionDisagrees(apart), toSolutionContent(apart)['finalAnswerAssertion']]).toEqual([true, { kind: 'OPTION', optionId: 'c' }]);
  });
});

describe('what comes back from the server', () => {
  const paragraph = (value: string) => ({ schemaVersion: 1, blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value, marks: [] }] }] });
  const item = (stem: unknown = paragraph('Why?')): AuthoringItem => ({
    itemId: 'i1',
    itemType: 'SINGLE_CORRECT_MCQ',
    lifecycleState: 'changes_requested',
    authoringSubject: 'physics',
    versions: [
      {
        versionId: 'v1',
        versionNo: 1,
        itemType: 'SINGLE_CORRECT_MCQ',
        stem: stem as never,
        responseSpec: { itemType: 'SINGLE_CORRECT_MCQ', options: ['a', 'b'].map((optionId, index) => ({ optionId, ordinal: index + 1, body: paragraph(`option ${optionId}`) as never })), correctOptionId: 'a' },
        taxonomyTags: [{ conceptIdentityId: 'c-mech', taxonomyVersionId: 'tv-1', weight: 1, isPrimary: true }],
        difficultyEstimate: 'challenging',
        provenance: { sourceType: 'licensed' },
        licensing: { status: 'licensed', licenseRef: 'CC BY 4.0' },
        authoredById: 'u1',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  });
  const solution = (optionId: string): AuthoringSolutionForQuestion => ({ solutionId: 's1', itemVersionId: 'v1', lifecycleState: 'draft', versionId: 'sv1', content: { finalAnswerAssertion: { kind: 'OPTION', optionId }, steps: [{ ordinal: 1, body: paragraph('Because.') as never, conceptRefs: [] }], distractorAnalyses: [{ optionId: 'b', misconception: paragraph('Doubled it.') as never }] } });

  it('opens a question to mend, with its solution, its reasons and its source', () => {
    const opened = draftFromServer(item(), solution('a'));
    expect(opened.kind).toBe('editable');
    if (opened.kind !== 'editable') return;
    expect(opened.draft).toMatchObject({ itemId: 'i1', solutionId: 's1', topicId: 'c-mech', difficulty: 'challenging', source: 'licensed', licenceReference: 'CC BY 4.0', correctOptionId: 'a', solutionAnswer: null, subject: 'physics' });
    expect(opened.draft.options[1]?.misconception).toBe('Doubled it.');
    expect(opened.draft.steps).toHaveLength(1);
  });

  it('keeps a solution that disagrees as one that disagrees, so that the page can say so beside it', () => {
    const opened = draftFromServer(item(), solution('b'));
    expect(opened.kind === 'editable' && solutionDisagrees(opened.draft)).toBe(true);
  });

  it('says a question holding a picture, a list or a table cannot be edited here, rather than dropping what it cannot show', () => {
    expect(draftFromServer(item({ schemaVersion: 1, blocks: [{ kind: 'LIST', ordered: false, items: [] }] }), null)).toEqual({ kind: 'unsupported' });
  });
});

describe('a number question', () => {
  const number = (patch: Partial<WriteDraft>): WriteDraft => ({ ...blankDraft('physics'), kind: 'NUMERIC', topicId: 'c-1', taxonomyVersionId: 'tv-1', stem: text('How many?'), expectedValue: '9.8', steps: [{ stepId: 's', body: text('Because.') }], source: 'own', ...patch });

  it.each([
    ['with no tolerance and no unit', {}],
    ['with a tolerance', { tolerance: '0.1' }],
    ['with a unit', { unit: 'm/s' }],
    ['with both', { tolerance: '0.1', unit: 'm/s' }],
    ['written in scientific form', { expectedValue: '6.02e23' }],
    ['a whole number', { expectedValue: '42' }],
  ])('is sent in a form the contract, and so the server, knows: %s', (_name, patch) => {
    const parsed = AuthoringItemContentSchema.safeParse(toItemContent(number(patch as Partial<WriteDraft>)));
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  });
});
