/**
 * The columns of an upload (DEC-M8-47). A file is one question per row; the first row names the columns, in any order, in the words a teacher would write them. A name is read
 * ignoring case, spaces and punctuation, and a few other ways of saying the same thing are understood, because a teacher who has typed "Correct answer" meant "Right answer".
 */
export type ColumnKey = 'topic' | 'difficulty' | 'question' | 'option1' | 'option2' | 'option3' | 'option4' | 'answer' | 'tolerance' | 'unit' | 'why1' | 'why2' | 'why3' | 'why4' | 'solution';

export interface Column {
  readonly key: ColumnKey;
  /** The name the template gives it, and the one problems are told in. */
  readonly title: string;
  readonly aliases: readonly string[];
  /** Without it a file cannot be read at all. */
  readonly required: boolean;
}

export const COLUMNS: readonly Column[] = [
  { key: 'topic', title: 'Topic', aliases: ['topic', 'chapter', 'concept'], required: true },
  { key: 'difficulty', title: 'Difficulty', aliases: ['difficulty', 'howhard', 'level'], required: true },
  { key: 'question', title: 'Question', aliases: ['question', 'stem', 'questiontext'], required: true },
  { key: 'option1', title: 'Option 1', aliases: ['option1', 'optiona', 'a', 'choice1', '1'], required: false },
  { key: 'option2', title: 'Option 2', aliases: ['option2', 'optionb', 'b', 'choice2', '2'], required: false },
  { key: 'option3', title: 'Option 3', aliases: ['option3', 'optionc', 'c', 'choice3', '3'], required: false },
  { key: 'option4', title: 'Option 4', aliases: ['option4', 'optiond', 'd', 'choice4', '4'], required: false },
  { key: 'answer', title: 'Right answer', aliases: ['rightanswer', 'answer', 'correctanswer', 'correctoption', 'key', 'rightoption'], required: true },
  { key: 'tolerance', title: 'How far off', aliases: ['howfaroff', 'tolerance', 'allowedoffby', 'allowedrange', 'howfaroffisallowed'], required: false },
  { key: 'unit', title: 'Unit', aliases: ['unit', 'units'], required: false },
  { key: 'why1', title: 'Why option 1 tempts', aliases: ['whyoption1tempts', 'whyoption1', 'whyatoption1', 'whya', 'why1', 'misconception1'], required: false },
  { key: 'why2', title: 'Why option 2 tempts', aliases: ['whyoption2tempts', 'whyoption2', 'whyb', 'why2', 'misconception2'], required: false },
  { key: 'why3', title: 'Why option 3 tempts', aliases: ['whyoption3tempts', 'whyoption3', 'whyc', 'why3', 'misconception3'], required: false },
  { key: 'why4', title: 'Why option 4 tempts', aliases: ['whyoption4tempts', 'whyoption4', 'whyd', 'why4', 'misconception4'], required: false },
  { key: 'solution', title: 'Solution', aliases: ['solution', 'workedsolution', 'worksolution', 'steps', 'working'], required: true },
];

/** What the template's example rows say of themselves, under a column of its own. A row that still says it is not read as a question. */
export const EXAMPLE_MARK = 'Example: delete this row';

const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/gu, '');

/** Which column each heading in the first row is, by position; headings that are none of ours are ignored, and a column named twice is read from its first. */
export function readHeadings(headings: readonly string[]): { readonly at: Readonly<Partial<Record<ColumnKey, number>>>; readonly missing: readonly Column[] } {
  const at: Partial<Record<ColumnKey, number>> = {};
  headings.forEach((heading, index) => {
    const wanted = squash(heading);
    const found = COLUMNS.find((column) => column.aliases.includes(wanted));
    if (found !== undefined && at[found.key] === undefined) at[found.key] = index;
  });
  return { at, missing: COLUMNS.filter((column) => column.required && at[column.key] === undefined) };
}
