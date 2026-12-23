import type { DifficultyBand } from '@questionbank/contracts/content-schemas';
import { whatIsMissing, blankDraft, FIELDS, optionField, OPTION_IDS, type Source, type WriteDraft } from '../write/write-model.js';
import type { Topic } from '../write/write-api.js';
import { COLUMNS, readHeadings, type Column, type ColumnKey } from './columns.js';

/**
 * Checking an uploaded file before anything is kept (DEC-M8-47). Each row becomes the same thing Write holds, and is judged by the same rules (`whatIsMissing`), so that a row that
 * passes here is a question Write would accept, and a row that does not is told in the words Write uses, beside the name of the column it is in.
 *
 * Nothing here decides whether a question is kept: the server judges every row again, with the same constructors, and what it says is what is shown.
 */
export interface Problem {
  readonly column: string;
  readonly text: string;
}

export interface Suggestion {
  readonly topic: Topic;
}

export interface CheckedRow {
  /** The number the spreadsheet shows the row under. */
  readonly rowNumber: number;
  readonly cells: readonly string[];
  readonly problems: readonly Problem[];
  /** The topic as typed, when it matched none: the nearest are offered. */
  readonly suggestions: readonly Topic[];
  /** Whole enough to be a draft, if the server agrees. `null` when a problem stops it being built at all. */
  readonly draft: WriteDraft | null;
  /** The row this one repeats, if it repeats one above it in the file. */
  readonly repeatsRow: number | null;
}

export interface Declaration {
  readonly source: Source;
  readonly licenceReference: string;
  readonly credit: string;
}

const DIFFICULTIES: Readonly<Record<string, DifficultyBand>> = {
  foundational: 'foundational',
  easy: 'foundational',
  simple: 'foundational',
  moderate: 'moderate',
  medium: 'moderate',
  average: 'moderate',
  challenging: 'challenging',
  hard: 'challenging',
  difficult: 'challenging',
  advanced: 'advanced',
  veryhard: 'advanced',
  verydifficult: 'advanced',
};

const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/gu, '');
const trigrams = (text: string): Set<string> => new Set(Array.from({ length: Math.max(0, text.length - 2) }, (_, at) => text.slice(at, at + 3)));
function likeness(a: string, b: string): number {
  if (a.length === 0 || b.length === 0) return 0;
  if (a === b) return 1;
  const left = trigrams(a);
  const right = trigrams(b);
  if (left.size === 0 || right.size === 0) return a.includes(b) || b.includes(a) ? 0.5 : 0;
  let shared = 0;
  for (const gram of left) if (right.has(gram)) shared += 1;
  return (2 * shared) / (left.size + right.size);
}

/** The topic a cell names: its own name, or the whole path it is listed under; or, failing that, the nearest few. */
export function matchTopic(typed: string, topics: readonly Topic[]): { readonly topic: Topic | null; readonly nearest: readonly Topic[] } {
  const wanted = squash(typed);
  const exact = wanted === '' ? [] : topics.filter((topic) => squash(topic.name) === wanted || squash(topic.path) === wanted);
  if (exact.length >= 1 && exact.length === new Set(exact.map((one) => one.conceptIdentityId)).size && exact.length === 1) return { topic: exact[0] as Topic, nearest: [] };
  const nearest = [...(exact.length > 1 ? exact : topics)]
    .map((topic) => ({ topic, score: Math.max(likeness(wanted, squash(topic.name)), likeness(wanted, squash(topic.path))) }))
    .filter((one) => one.score >= 0.25)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((one) => one.topic);
  return { topic: null, nearest };
}

const FIELD_COLUMN: Readonly<Record<string, string>> = {
  [FIELDS.subject]: 'Topic',
  [FIELDS.topic]: 'Topic',
  [FIELDS.stem]: 'Question',
  [FIELDS.answer]: 'Right answer',
  [FIELDS.numeric]: 'Right answer',
  tolerance: 'How far off',
};
const columnOfField = (field: string): string => {
  const option = OPTION_IDS.findIndex((id) => optionField(id) === field);
  if (option >= 0) return `Option ${option + 1}`;
  if (field.startsWith('step-')) return 'Solution';
  return FIELD_COLUMN[field] ?? 'Question';
};

const cellOf = (cells: readonly string[], at: Readonly<Partial<Record<ColumnKey, number>>>, key: ColumnKey): string => {
  const index = at[key];
  return index === undefined ? '' : (cells[index] ?? '').trim();
};

/** The key of a question for finding it twice in one file: its words, with case, spacing and punctuation set aside. */
export const sameQuestionKey = (draft: WriteDraft): string => squash([draft.stem, ...draft.options.map((option) => option.body), draft.expectedValue].join('|'));

export interface CheckedFile {
  readonly rows: readonly CheckedRow[];
  /** Said of the file as a whole, when no row can be read at all. */
  readonly problem: string | null;
}

/** A row's right answer, as an option: A to D, 1 to 4, "option 2", or the words of the option itself. */
function optionAnswered(answer: string, options: readonly string[]): number {
  const said = squash(answer);
  if (said === '') return -1;
  const letter = /^(?:option|choice|answer)?([a-d1-4])$/u.exec(said);
  if (letter !== null) {
    const at = 'abcd'.indexOf(letter[1] as string);
    return at >= 0 ? at : Number(letter[1]) - 1;
  }
  return options.findIndex((option) => squash(option) === said);
}

/**
 * Where the headings are: the first of the top few rows that names every column that is needed, and else the first row with anything in it. Some programs put a title above the table
 * (Numbers writes the name of the table, "Table 1"), and a teacher may have a line of their own; the row numbers said afterwards are the sheet's, so the title rows still count.
 */
export function headingRowOf(rows: readonly (readonly string[])[]): number {
  const found = rows.slice(0, 6).findIndex((row) => row.some((cell) => cell.trim() !== '') && readHeadings(row).missing.length === 0);
  return found >= 0 ? found : rows.findIndex((row) => row.some((cell) => cell.trim() !== ''));
}

/** `chosen` holds the topic a person picked, by row number, for a row whose own topic matched none. */
export function checkFile(rows: readonly (readonly string[])[], dates: ReadonlySet<string>, topics: readonly Topic[], declaration: Declaration | null, subjects: readonly string[], chosen: ReadonlyMap<number, Topic> = new Map()): CheckedFile {
  const headingAt = headingRowOf(rows);
  if (headingAt < 0) return { rows: [], problem: 'This file has nothing in it.' };
  const { at, missing } = readHeadings(rows[headingAt] as readonly string[]);
  if (missing.length > 0) return { rows: [], problem: `The first row must name the columns. These are missing: ${missing.map((column: Column) => column.title).join(', ')}. Download the template to see them all.` };

  const mine = topics.filter((topic) => topic.subject === null || subjects.includes(topic.subject));
  const checked: CheckedRow[] = [];
  const seen = new Map<string, number>();
  rows.forEach((cells, index) => {
    if (index <= headingAt || cells.every((cell) => cell.trim() === '')) return;
    const rowNumber = index + 1;
    const problems: Problem[] = [];
    const say = (column: string, text: string): void => void problems.push({ column, text });
    const get = (key: ColumnKey): string => cellOf(cells, at, key);

    for (const column of COLUMNS) {
      const position = at[column.key];
      if (position !== undefined && dates.has(`${rowNumber},${position + 1}`) && !['difficulty', 'topic'].includes(column.key)) say(column.title, 'This cell was turned into a date by the spreadsheet. Format the column as text and type it again.');
    }

    const optionTexts = (['option1', 'option2', 'option3', 'option4'] as const).map(get);
    const isNumber = optionTexts.every((text) => text === '');
    const draftBase = blankDraft('');
    const picked = chosen.get(rowNumber);
    const topic = picked === undefined ? matchTopic(get('topic'), mine) : { topic: picked, nearest: [] };
    if (picked === undefined && get('topic') === '') say('Topic', 'The topic is empty.');
    else if (topic.topic === null) say('Topic', topic.nearest.length > 0 ? `“${get('topic')}” is not a topic. The nearest are shown below.` : `“${get('topic')}” is not a topic. The sheet “Topics” in the template lists them.`);

    const difficulty = DIFFICULTIES[squash(get('difficulty'))];
    if (get('difficulty') === '') say('Difficulty', 'The difficulty is empty. Use easy, medium, hard or advanced.');
    else if (difficulty === undefined) say('Difficulty', `“${get('difficulty')}” is not a difficulty. Use easy, medium, hard or advanced.`);

    const answerIndex = isNumber ? -1 : optionAnswered(get('answer'), optionTexts);
    if (!isNumber && get('answer') !== '' && answerIndex < 0) say('Right answer', `“${get('answer')}” is not one of the options. Write A, B, C or D, or the number of the option.`);

    const steps = (cellOf(cells, at, 'solution') === '' ? [] : (cells[at.solution as number] ?? '').split(/\r?\n\s*\r?\n/u))
      .map((step) => step.trim())
      .filter((step) => step !== '');
    const draft: WriteDraft = {
      ...draftBase,
      subject: topic.topic?.subject ?? subjects[0] ?? '',
      topicId: topic.topic?.conceptIdentityId ?? '',
      taxonomyVersionId: topic.topic?.taxonomyVersionId ?? '',
      kind: isNumber ? 'NUMERIC' : 'SINGLE_CORRECT_MCQ',
      difficulty: difficulty ?? 'moderate',
      stem: get('question'),
      options: OPTION_IDS.map((optionId, number) => ({ optionId, body: optionTexts[number] as string, misconception: get(`why${number + 1}` as ColumnKey) })),
      correctOptionId: answerIndex >= 0 ? (OPTION_IDS[answerIndex] as string) : null,
      expectedValue: isNumber ? get('answer') : '',
      tolerance: isNumber ? get('tolerance') : '',
      unit: isNumber ? get('unit') : '',
      steps: (steps.length === 0 ? [''] : steps).map((body, number) => ({ stepId: `s${number + 1}`, body })),
      source: declaration?.source ?? 'own',
      licenceReference: declaration?.licenceReference ?? '',
      credit: declaration?.credit ?? '',
    };

    const already = new Set(problems.map((one) => one.column));
    for (const one of whatIsMissing(draft, 1)) {
      if (one.field === FIELDS.source || one.field === FIELDS.licence) continue;
      const column = columnOfField(one.field);
      // one thing at a time per column: what was said of it above is not said again
      if (already.has(column) && ['Topic', 'Difficulty', 'Right answer'].includes(column)) continue;
      say(column, one.text);
    }
    if (isNumber && get('answer') === '' && !problems.some((one) => one.column === 'Right answer')) say('Right answer', 'The right answer is empty.');

    const key = sameQuestionKey(draft);
    const repeats = problems.length === 0 ? (seen.get(key) ?? null) : null;
    if (problems.length === 0 && !seen.has(key)) seen.set(key, rowNumber);
    checked.push({ rowNumber, cells, problems, suggestions: topic.topic === null ? topic.nearest : [], draft, repeatsRow: repeats });
  });
  if (checked.length === 0) return { rows: [], problem: 'This file has a row of column names and no questions.' };
  return { rows: checked, problem: null };
}

