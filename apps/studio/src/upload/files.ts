import type { Topic } from '../write/write-api.js';
import { COLUMNS, EXAMPLE_MARK, type ColumnKey } from './columns.js';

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
 * One worked example for each subject, each right on its own: its topic, question, options, answer and solution. An example is in the template only for an author who has its subject, and
 * only for an exam whose syllabus has its topic (mathematics is JEE's alone, biology NEET's). Each is marked as an example, and Upload leaves a row that is still marked out.
 */
const EXAMPLES: readonly (Readonly<Partial<Record<ColumnKey, string>>> & { readonly subject: string; readonly topic: string })[] = [
  {
    subject: 'physics',
    topic: 'Kinematics',
    difficulty: 'Medium',
    question: 'A car starts from rest and speeds up uniformly at $2\\ \\mathrm{m/s^2}$. How far does it travel in $5\\ \\mathrm{s}$?',
    option1: '$5\\ \\mathrm{m}$',
    option2: '$10\\ \\mathrm{m}$',
    option3: '$25\\ \\mathrm{m}$',
    option4: '$50\\ \\mathrm{m}$',
    answer: 'C',
    why1: 'Works out half of $a t$, and does not square the time.',
    why2: 'Finds the speed after 5 seconds, not the distance.',
    why4: 'Leaves out the half in $\\frac{1}{2} a t^2$.',
    solution: 'The car starts from rest, so the distance is $s = \\frac{1}{2} a t^2$.\n\n$s = \\frac{1}{2} \\times 2 \\times 5^2 = 25\\ \\mathrm{m}$.',
  },
  {
    subject: 'chemistry',
    topic: 'Hydrocarbons',
    difficulty: 'Easy',
    question: 'Which is the general formula of an alkane with $n$ carbon atoms?',
    option1: '$\\mathrm{C}_{n}\\mathrm{H}_{2n+2}$',
    option2: '$\\mathrm{C}_{n}\\mathrm{H}_{2n}$',
    option3: '$\\mathrm{C}_{n}\\mathrm{H}_{2n-2}$',
    option4: '$\\mathrm{C}_{n}\\mathrm{H}_{n}$',
    answer: 'A',
    why2: 'That is an alkene, with one double bond.',
    why3: 'That is an alkyne, with one triple bond.',
    why4: 'Gives each carbon one hydrogen, as in benzene.',
    solution: 'An alkane has only single bonds. Each carbon in the chain holds two hydrogen atoms, and each of the two ends holds one more, which makes $2n+2$.',
  },
  {
    subject: 'mathematics',
    topic: 'Quadratic equations in the real system',
    difficulty: 'Easy',
    question: 'What is the larger root of $x^2 - 5x + 6 = 0$?',
    answer: '3',
    solution: 'Factorise: $(x - 2)(x - 3) = 0$.\n\nThe roots are 2 and 3, so the larger one is 3.',
  },
  {
    subject: 'biology',
    topic: 'Cell: The Unit of Life',
    difficulty: 'Easy',
    question: 'In a eukaryotic cell that respires with oxygen, where is most of the ATP made?',
    option1: 'Ribosome',
    option2: 'Mitochondrion',
    option3: 'Golgi apparatus',
    option4: 'Lysosome',
    answer: 'B',
    why1: 'Ribosomes make proteins, not ATP.',
    why3: 'The Golgi apparatus packs and sends proteins.',
    why4: 'Lysosomes break material down.',
    solution: 'Aerobic respiration finishes in the mitochondrion, where most of a cell’s ATP is made.',
  },
];

export async function templateFile(topics: readonly Topic[], subjects: readonly string[], exam: string): Promise<Blob> {
  const heading = [...COLUMNS.map((column) => bold(column.title)), bold('Note')];
  const inExam = topics.filter((topic) => topic.exam === exam);
  const examples = EXAMPLES.filter((example) => subjects.includes(example.subject) && inExam.some((topic) => topic.subject === example.subject && topic.name === example.topic)).map((example) => [...COLUMNS.map((column) => text(example[column.key] ?? '')), text(EXAMPLE_MARK)]);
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
