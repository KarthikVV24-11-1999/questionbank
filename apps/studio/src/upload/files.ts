import type { Topic } from '../write/write-api.js';
import { COLUMNS } from './columns.js';

/**
 * The two spreadsheets the page hands back (DEC-M8-47): the template, and the rows to mend. The spreadsheet writer is loaded only when one is asked for. Every cell is written as text,
 * so that nothing a teacher typed can be read back by a spreadsheet as a formula or a date.
 */
const text = (value: string) => ({ value, type: String });
const bold = (value: string) => ({ value, type: String, fontWeight: 'bold' as const });

type Cell = ReturnType<typeof text>;
async function xlsx(sheets: readonly { readonly sheet: string; readonly data: readonly (readonly Cell[])[] }[]): Promise<Blob> {
  const { default: write } = await import('write-excel-file/universal-single-thread');
  return write(sheets as never).toBlob();
}

/**
 * Three worked examples, each a different kind. They are about nothing in particular, so that they can be in any subject, and they are put under topics the author is given in the exam
 * the file is for, so that the template uploaded as it is passes.
 */
const EXAMPLES: readonly (readonly string[])[] = [
  ['', 'medium', 'If $x = 3$, what is the value of $2x + 1$?', '$5$', '$6$', '$7$', '$9$', 'C', '', '', 'Adds 2 instead of doubling.', 'Doubles and forgets the 1.', '', 'Squares $x$.', 'Replace $x$ by 3 first.\n\nThen $2 \\times 3 + 1 = 7$, which is option 3.'],
  ['', 'easy', 'Which of these numbers is prime?', '9', '15', '21', '17', 'option 4', '', '', 'It is 3 times 3.', 'It is 3 times 5.', 'It is 3 times 7.', '', '17 has no divisors other than 1 and itself; the others are each a multiple of 3.'],
  ['', 'hard', 'A cart moves at $4\\ \\mathrm{m/s}$ for $5\\ \\mathrm{s}$. How far does it go, in metres?', '', '', '', '', '20', '0.5', 'm', '', '', '', '', 'Distance is speed times time.\n\nSo $4 \\times 5 = 20$ m.'],
];

/** A topic an example can be filed under: one the author is given, in the exam, whose name is not shared by another topic of that exam, so that its name alone is enough. */
function exampleTopics(topics: readonly Topic[], subjects: readonly string[], exam: string): string[] {
  const inExam = topics.filter((topic) => topic.exam === exam);
  const names = new Map<string, number>();
  for (const topic of inExam) names.set(topic.name.toLowerCase(), (names.get(topic.name.toLowerCase()) ?? 0) + 1);
  const mine = inExam.filter((topic) => topic.subject !== null && subjects.includes(topic.subject));
  // a leaf is a topic nothing else is under
  const leaves = mine.filter((topic) => !inExam.some((other) => other.path.startsWith(`${topic.path} › `)));
  const named = (list: readonly Topic[]): string[] => list.map((topic) => ((names.get(topic.name.toLowerCase()) ?? 0) === 1 ? topic.name : topic.path));
  const chosen = named(leaves.length > 0 ? leaves : mine);
  return chosen.length === 0 ? [''] : chosen;
}

export async function templateFile(topics: readonly Topic[], subjects: readonly string[], exam: string): Promise<Blob> {
  const heading = COLUMNS.map((column) => bold(column.title));
  // the examples are written in the order of the columns, which is the order of the table above
  const order = ['topic', 'difficulty', 'question', 'option1', 'option2', 'option3', 'option4', 'answer', 'tolerance', 'unit', 'why1', 'why2', 'why3', 'why4', 'solution'] as const;
  const under = exampleTopics(topics, subjects, exam);
  const examples = EXAMPLES.map((example, at) => COLUMNS.map((column) => text(column.key === 'topic' ? (under[at % under.length] as string) : (example[order.indexOf(column.key as (typeof order)[number])] ?? ''))));
  const listed = topics.filter((topic) => topic.subject === null || subjects.includes(topic.subject)).map((topic) => [text(topic.name), text(topic.path), text(topic.subject ?? ''), text(topic.exam)]);
  return xlsx([
    { sheet: 'Questions', data: [heading, ...examples] },
    { sheet: 'Topics', data: [[bold('Topic'), bold('Where it sits'), bold('Subject'), bold('Exam')], ...listed] },
  ]);
}

/** The rows that could not be added, as they were, each with what to fix beside it; the same columns, so that the file can be mended and uploaded again. */
export async function mendFile(headings: readonly string[], rows: readonly { readonly cells: readonly string[]; readonly reason: string }[]): Promise<Blob> {
  return xlsx([{ sheet: 'Questions', data: [[...headings.map(bold), bold('What to fix')], ...rows.map((row) => [...headings.map((_, at) => text(row.cells[at] ?? '')), text(row.reason)])] }]);
}
