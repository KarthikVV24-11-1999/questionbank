import { DIFFICULTY_ACCEPTED, DIFFICULTY_LIST } from '../questions/difficulty.js';
import { dollarProblem, whatIsMissing, blankDraft, FIELDS, optionField, OPTION_IDS, type Source, type WriteDraft } from '../write/write-model.js';
import type { Topic } from '../write/write-api.js';
import { COLUMNS, EXAMPLE_MARK, readHeadings, type Column, type ColumnKey } from './columns.js';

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
  /** Said of the row that is not a reason to refuse it: what it will look like is not what was meant. */
  readonly notes: readonly Problem[];
  /** The topic as it was typed in the sheet. */
  readonly topicTyped: string;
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

/**
 * The topic a cell names: its own name, or the whole path it is listed under. A name that is in more than one place is not guessed at: the places are handed back as `several`, and the
 * nearest few are offered when it is none of them.
 */
export function matchTopic(typed: string, topics: readonly Topic[]): { readonly topic: Topic | null; readonly several: readonly Topic[]; readonly nearest: readonly Topic[] } {
  const wanted = squash(typed);
  const exact = wanted === '' ? [] : topics.filter((topic) => squash(topic.name) === wanted || squash(topic.path) === wanted);
  const places = [...new Map(exact.map((topic) => [topic.conceptIdentityId, topic])).values()];
  if (places.length === 1) return { topic: places[0] as Topic, several: [], nearest: [] };
  if (places.length > 1) return { topic: null, several: places, nearest: [] };
  const nearest = topics
    .map((topic) => ({ topic, score: Math.max(likeness(wanted, squash(topic.name)), likeness(wanted, squash(topic.path))) }))
    .filter((one) => one.score >= 0.25)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((one) => one.topic);
  return { topic: null, several: [], nearest };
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
  /** The rows still marked as the template's examples, which are left out. */
  readonly examples: number;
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

/** Why a topic as typed is not usable, in words, naming the syllabus and what the author has been given. */
function whyNoTopic(typed: string, match: ReturnType<typeof matchTopic>, inExam: readonly Topic[], all: readonly Topic[], subjects: readonly string[], exam: string | null): string {
  const syllabus = exam === null ? 'the syllabus' : `the ${exam} syllabus`;
  if (match.several.length > 0) return `“${typed}” is in ${match.several.length} places in ${syllabus}: ${match.several.map((one) => one.path).join('; ')}. Choose one below; it is used for every row that says “${typed}”.`;
  const elsewhere = matchTopic(typed, inExam.filter((topic) => topic.subject !== null && !subjects.includes(topic.subject)));
  const others = elsewhere.topic === null ? elsewhere.several : [elsewhere.topic];
  if (others.length > 0) {
    const subject = others[0]?.subject ?? '';
    return `“${typed}” is a ${subject} topic, and you have not been given ${subject}. Ask an administrator, or write to the subjects you have.`;
  }
  const otherExam = exam === null ? matchTopic('', []) : matchTopic(typed, all.filter((topic) => topic.exam !== exam));
  const there = otherExam.topic === null ? otherExam.several : [otherExam.topic];
  if (there.length > 0) return `“${typed}” is in the ${there[0]?.exam ?? 'other'} syllabus, and this file is for ${exam}. Choose the exam this file is for, or the topic it belongs to in ${syllabus}.`;
  return match.nearest.length > 0 ? `“${typed}” is not a topic in ${syllabus}. The nearest are shown below.` : `“${typed}” is not a topic in ${syllabus}. The sheet “Topics” in the template lists them.`;
}

/**
 * Where the headings are: the first of the top few rows that names every column that is needed, and else the first row with anything in it. Some programs put a title above the table
 * (Numbers writes the name of the table, "Table 1"), and a teacher may have a line of their own; the row numbers said afterwards are the sheet's, so the title rows still count.
 */
export function headingRowOf(rows: readonly (readonly string[])[]): number {
  const found = rows.slice(0, 6).findIndex((row) => row.some((cell) => cell.trim() !== '') && readHeadings(row).missing.length === 0);
  return found >= 0 ? found : rows.findIndex((row) => row.some((cell) => cell.trim() !== ''));
}

/** The key a topic as typed is chosen by: one choice applies to every row that names it the same way. */
export const topicKey = (typed: string): string => squash(typed);

/**
 * `exam` is the one the file is for: topics are matched within its syllabus only, because the syllabi share names. `chosen` holds the topic a person picked, by the topic as typed
 * (`topicKey`), for a name that matched none or several.
 */
export function checkFile(rows: readonly (readonly string[])[], dates: ReadonlySet<string>, topics: readonly Topic[], declaration: Declaration | null, subjects: readonly string[], chosen: ReadonlyMap<string, Topic> = new Map(), exam: string | null = null): CheckedFile {
  const headingAt = headingRowOf(rows);
  if (headingAt < 0) return { rows: [], problem: 'This file has nothing in it.', examples: 0 };
  const { at, missing } = readHeadings(rows[headingAt] as readonly string[]);
  if (missing.length > 0) return { rows: [], problem: `The first row must name the columns. These are missing: ${missing.map((column: Column) => column.title).join(', ')}. Download the template to see them all.`, examples: 0 };

  const inExam = topics.filter((topic) => exam === null || topic.exam === exam);
  const mine = inExam.filter((topic) => topic.subject === null || subjects.includes(topic.subject));
  const checked: CheckedRow[] = [];
  const seen = new Map<string, number>();
  let examples = 0;
  rows.forEach((cells, index) => {
    if (index <= headingAt || cells.every((cell) => cell.trim() === '')) return;
    const rowNumber = index + 1;
    if (cells.some((cell) => squash(cell) === squash(EXAMPLE_MARK))) {
      examples += 1;
      return;
    }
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
    const typedTopic = get('topic');
    const picked = chosen.get(topicKey(typedTopic));
    const topic = picked === undefined ? matchTopic(typedTopic, mine) : { topic: picked, several: [] as readonly Topic[], nearest: [] as readonly Topic[] };
    if (picked === undefined && typedTopic === '') say('Topic', 'The topic is empty.');
    else if (topic.topic === null) say('Topic', whyNoTopic(typedTopic, topic, inExam, topics, subjects, exam));

    const difficulty = DIFFICULTY_ACCEPTED[squash(get('difficulty'))];
    if (get('difficulty') === '') say('Difficulty', `The difficulty is empty. Use ${DIFFICULTY_LIST}.`);
    else if (difficulty === undefined) say('Difficulty', `“${get('difficulty')}” is not a difficulty. Use ${DIFFICULTY_LIST}.`);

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

    // an unclosed dollar sign is not refused (it is kept as one), but it is said, beside the column, as Write says it under the box
    const notes: Problem[] = [];
    const dollars: [string, string][] = [['Question', draft.stem], ...draft.options.map((option, number): [string, string] => [`Option ${number + 1}`, option.body]), ...draft.steps.map((step): [string, string] => ['Solution', step.body])];
    for (const [column, text] of dollars) {
      const said = dollarProblem(text);
      if (said !== null && !notes.some((one) => one.column === column)) notes.push({ column, text: said });
    }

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
    checked.push({ rowNumber, cells, problems, suggestions: topic.topic === null ? (topic.several.length > 0 ? topic.several : topic.nearest) : [], draft, repeatsRow: repeats, notes, topicTyped: typedTopic });
  });
  if (checked.length === 0) return { rows: [], problem: examples > 0 ? 'This file has only the template’s example rows. Put your own questions under them, and delete the examples.' : 'This file has a row of column names and no questions.', examples };
  return { rows: checked, problem: null, examples };
}

