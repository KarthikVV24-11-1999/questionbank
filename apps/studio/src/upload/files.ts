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

/** Three questions of my own, written the way a teacher writes them, and each a different kind. */
const EXAMPLES: readonly (readonly string[])[] = [
  ['Kinematics', 'medium', 'A ball is dropped from rest. How fast is it moving after $t$ seconds, taking $g$ as the acceleration of free fall?', '$g t$', '$g / t$', '$g t^2$', '$\\frac{1}{2} g t^2$', 'A', '', '', '', 'Confuses speed with the distance fallen.', 'Divides instead of multiplies.', 'Gives the distance fallen.', 'From rest, the speed grows steadily: $v = g t$.\n\nSo after $t$ seconds the ball moves at $g t$, which is option 1.'],
  ['Atomic structure', 'easy', 'How many protons does an atom of carbon-12 have?', '6', '12', '14', '18', 'option 1', '', '', '', 'Counts the neutrons as well.', 'Counts all the particles in the nucleus.', 'Mixes it up with the mass of an oxygen atom.', 'The number of protons is the atomic number of carbon, which is 6.'],
  ['Kinematics', 'hard', 'A stone is thrown upward at $20\\ \\mathrm{m/s}$. Taking $g = 10\\ \\mathrm{m/s^2}$, how high does it rise, in metres?', '', '', '', '', '20', '0.5', 'm', '', '', '', '', '', 'At the top the speed is zero, so $v^2 = u^2 - 2 g h$ gives $0 = 400 - 20 h$.\n\nThe height is $h = 20$ m.'],
];

export async function templateFile(topics: readonly Topic[]): Promise<Blob> {
  const heading = COLUMNS.map((column) => bold(column.title));
  // the examples are written in the order of the columns, which is the order of the table above
  const order = ['topic', 'difficulty', 'question', 'option1', 'option2', 'option3', 'option4', 'answer', 'tolerance', 'unit', 'why1', 'why2', 'why3', 'why4', 'solution'] as const;
  const examples = EXAMPLES.map((example) => COLUMNS.map((column) => text(example[order.indexOf(column.key as (typeof order)[number])] ?? '')));
  const listed = topics.map((topic) => [text(topic.name), text(topic.path), text(topic.subject ?? '')]);
  return xlsx([
    { sheet: 'Questions', data: [heading, ...examples] },
    { sheet: 'Topics', data: [[bold('Topic'), bold('Where it sits'), bold('Subject')], ...listed] },
  ]);
}

/** The rows that could not be added, as they were, each with what to fix beside it; the same columns, so that the file can be mended and uploaded again. */
export async function mendFile(headings: readonly string[], rows: readonly { readonly cells: readonly string[]; readonly reason: string }[]): Promise<Blob> {
  return xlsx([{ sheet: 'Questions', data: [[...headings.map(bold), bold('What to fix')], ...rows.map((row) => [...headings.map((_, at) => text(row.cells[at] ?? '')), text(row.reason)])] }]);
}
