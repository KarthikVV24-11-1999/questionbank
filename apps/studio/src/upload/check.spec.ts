import { describe, expect, it } from 'vitest';
import { TOPICS } from '../testing/write-fakes.js';
import { checkFile, matchTopic } from './check.js';
import { readHeadings } from './columns.js';

const HEADINGS = ['Topic', 'Difficulty', 'Question', 'Option 1', 'Option 2', 'Option 3', 'Option 4', 'Right answer', 'How far off', 'Unit', 'Why option 1 tempts', 'Why option 2 tempts', 'Why option 3 tempts', 'Why option 4 tempts', 'Solution'];
const row = (given: Partial<Record<(typeof HEADINGS)[number], string>> = {}): string[] => {
  const base: Record<string, string> = { Topic: 'Kinematics', Difficulty: 'medium', Question: 'A ball is dropped from rest. How fast is it moving after 2 s?', 'Option 1': '9.8 m/s', 'Option 2': '19.6 m/s', 'Option 3': '4.9 m/s', 'Option 4': '39.2 m/s', 'Right answer': 'B', Solution: 'Use $v = g t$.', ...given };
  return HEADINGS.map((heading) => base[heading] ?? '');
};
const check = (...rows: string[][]) => checkFile([HEADINGS, ...rows], new Set(), TOPICS, { source: 'own', licenceReference: '', credit: '' }, ['physics']);
const said = (rows: ReturnType<typeof check>['rows'], at = 0) => rows[at]!.problems.map((one) => `${one.column}: ${one.text}`);

describe('the columns', () => {
  it('are found by name in any order, in the words a teacher would use, and the missing ones are named', () => {
    const found = readHeadings(['Question', 'correct answer', ' TOPIC ', 'Level', 'Solution', 'Notes']);
    expect(found.at).toMatchObject({ question: 0, answer: 1, topic: 2, difficulty: 3, solution: 4 });
    expect(found.missing).toEqual([]);
    expect(readHeadings(['Question', 'Topic']).missing.map((one) => one.title)).toEqual(['Difficulty', 'Right answer', 'Solution']);
  });
  it('are asked for by name when the first row does not have them', () => {
    expect(checkFile([['Hello', 'There'], ['a', 'b']], new Set(), TOPICS, null, ['physics']).problem).toMatch(/Topic, Difficulty, Question, Right answer, Solution/u);
    expect(checkFile([], new Set(), TOPICS, null, []).problem).toMatch(/nothing in it/u);
    expect(checkFile([HEADINGS], new Set(), TOPICS, null, ['physics']).problem).toMatch(/no questions/u);
  });
});

describe('a title above the table', () => {
  it('is skipped, as Numbers writes the table name, and the rows keep the numbers the sheet shows', () => {
    const { rows, problem } = checkFile([['Table 1', ...HEADINGS.slice(1).map(() => '')], HEADINGS, row()], new Set(), TOPICS, null, ['physics']);
    expect(problem).toBeNull();
    expect(rows.map((one) => one.rowNumber)).toEqual([3]);
  });
});

describe('a row', () => {
  it('that is whole has no problem, and is the draft Write would hold', () => {
    const { rows } = check(row());
    expect(rows[0]).toMatchObject({ rowNumber: 2, problems: [], repeatsRow: null });
    expect(rows[0]!.draft).toMatchObject({ kind: 'SINGLE_CORRECT_MCQ', correctOptionId: 'b', difficulty: 'moderate', topicId: 'c-kin', subject: 'physics' });
    expect(rows[0]!.draft!.steps).toHaveLength(1);
  });

  it.each([
    ['A', 'a'], ['b', 'b'], ['C', 'c'], ['4', 'd'], ['Option 3', 'c'], ['option B', 'b'], ['19.6 m/s', 'b'],
  ])('takes "%s" for the right answer', (typed, option) => expect(check(row({ 'Right answer': typed })).rows[0]!.draft!.correctOptionId).toBe(option));

  it('says what is wrong in the words Write uses, beside the name of the column', () => {
    expect(said(check(row({ 'Option 3': '', 'Right answer': 'E' })).rows)).toEqual(['Right answer: “E” is not one of the options. Write A, B, C or D, or the number of the option.', 'Option 3: Option 3 is empty.']);
    expect(said(check(row({ Solution: '', Question: '' })).rows)).toEqual(['Question: Write the question.', 'Solution: Write the worked solution.']);
    expect(said(check(row({ Difficulty: 'tricky' })).rows)[0]).toBe('Difficulty: “tricky” is not a difficulty. Use Easy, Medium, Hard or Very hard.');
    expect(said(check(row({ Difficulty: '' })).rows)[0]).toMatch(/Difficulty: The difficulty is empty/u);
  });

  it('names an equation that cannot be drawn by its command, in its own column', () => {
    expect(said(check(row({ Question: 'What is $\\foo$?' })).rows)[0]).toBe('Question: \\foo is not something this page can draw. (\\foo)');
    expect(check(row({ 'Option 2': '$\\le 30^\\circ$' })).rows[0]!.problems).toEqual([]);
  });

  it('is a number question when it has no options, and needs a number', () => {
    const number = check(row({ 'Option 1': '', 'Option 2': '', 'Option 3': '', 'Option 4': '', 'Right answer': '20', 'How far off': '0.5', Unit: 'm' })).rows[0]!;
    expect(number.problems).toEqual([]);
    expect(number.draft).toMatchObject({ kind: 'NUMERIC', expectedValue: '20', tolerance: '0.5', unit: 'm' });
    expect(said(check(row({ 'Option 1': '', 'Option 2': '', 'Option 3': '', 'Option 4': '', 'Right answer': 'about twenty' })).rows)).toEqual(['Right answer: The right answer must be a number, such as 9.8 or 0.002.']);
    expect(said(check(row({ 'Option 1': '', 'Option 2': '', 'Option 3': '', 'Option 4': '', 'Right answer': '' })).rows)).toEqual(['Right answer: Give the right answer, as a number.']);
  });

  it('starts a step of the solution at each blank line, and says why a wrong option tempts', () => {
    const { draft } = check(row({ Solution: 'First.\n\nSecond.\n\n\nThird.', 'Why option 1 tempts': 'Forgets the 2.' })).rows[0]!;
    expect(draft!.steps.map((one) => one.body)).toEqual(['First.', 'Second.', 'Third.']);
    expect(draft!.options[0]!.misconception).toBe('Forgets the 2.');
  });

  it('skips the empty rows, and keeps the numbers the spreadsheet shows', () => {
    const { rows } = check(row(), HEADINGS.map(() => ''), row({ Question: 'Another question entirely about a lift?' }));
    expect(rows.map((one) => one.rowNumber)).toEqual([2, 4]);
  });

  it('that a spreadsheet turned into a date is said to be one', () => {
    const marked = checkFile([HEADINGS, row({ 'Option 2': '2026-01-02' })], new Set(['2,5']), TOPICS, null, ['physics']);
    expect(marked.rows[0]!.problems[0]).toEqual({ column: 'Option 2', text: 'This cell was turned into a date by the spreadsheet. Format the column as text and type it again.' });
  });

  it('that repeats an earlier one in the file is named with the row it repeats, however it is spaced or capitalised', () => {
    const { rows } = check(row(), row({ Question: 'a ball is dropped from rest.   how fast is it moving after 2 s' }));
    expect(rows[0]!.repeatsRow).toBeNull();
    expect(rows[1]!.repeatsRow).toBe(2);
  });
});

describe('the topic', () => {
  it('is found by its name or the whole path it is listed under, without regard to case', () => {
    expect(matchTopic('KINEMATICS', TOPICS).topic?.conceptIdentityId).toBe('c-kin');
    expect(matchTopic('Physics › Mechanics › Kinematics', TOPICS).topic?.conceptIdentityId).toBe('c-kin');
  });
  it('that matches none is answered with the nearest, and one picked is used for the row', () => {
    const first = check(row({ Topic: 'Kinematic' }));
    expect(said(first.rows)[0]).toBe('Topic: “Kinematic” is not a topic in the syllabus. The nearest are shown below.');
    expect(first.rows[0]!.suggestions.map((one) => one.conceptIdentityId)).toEqual(['c-kin']);
    const mended = checkFile([HEADINGS, row({ Topic: 'Kinematic' })], new Set(), TOPICS, null, ['physics'], new Map([['kinematic', TOPICS[1]!]]));
    expect(mended.rows[0]!.problems).toEqual([]);
    expect(said(check(row({ Topic: 'Zebras' })).rows)[0]).toMatch(/is not a topic in the syllabus. The sheet “Topics” in the template lists them/u);
    expect(said(check(row({ Topic: '' })).rows)[0]).toBe('Topic: The topic is empty.');
  });
  it('of another subject says so, and is not offered', () => {
    expect(said(check(row({ Topic: 'Organic chemistry' })).rows)[0]).toBe('Topic: “Organic chemistry” is a chemistry topic, and you have not been given chemistry. Ask an administrator, or write to the subjects you have.');
  });
});
