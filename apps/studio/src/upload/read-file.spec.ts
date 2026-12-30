import { describe, expect, it } from 'vitest';
import { TOPICS } from '../testing/write-fakes.js';
import { templateFile, mendFile } from './files.js';
import { decodeText, MAX_BYTES, MAX_ROWS, parseCsv, readUpload, straightened, UnreadableFile } from './read-file.js';

const bytesOf = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;
const asBytes = (blob: Blob): Promise<ArrayBuffer> =>
  new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result as ArrayBuffer);
    reader.onerror = () => fail(reader.error);
    reader.readAsArrayBuffer(blob);
  });

describe('reading a .csv as Excel and Google Sheets save it', () => {
  it('reads quotes, doubled quotes, line breaks inside a cell, and either line ending', () => {
    expect(parseCsv('a,"b, c","say ""hi""","line\nbreak"\r\n1,2,3,4\n')).toEqual([
      ['a', 'b, c', 'say "hi"', 'line\nbreak'],
      ['1', '2', '3', '4'],
    ]);
  });

  it.each([
    ['commas', 'a,b,c\n1,2,3'],
    ['semicolons, as Excel saves it in countries that write 1,5', 'a;b;c\n1;2;3'],
    ['tabs, as "Unicode text" is saved', 'a\tb\tc\n1\t2\t3'],
  ])('finds the separator: %s', (_name, text) => expect(parseCsv(text)).toEqual([['a', 'b', 'c'], ['1', '2', '3']]));

  it('reads UTF-8 with or without the mark, and a file that is not UTF-8 as Windows saves it', () => {
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]).buffer)).toBe('hi');
    // "café 5 °C" as Windows-1252: é is 0xE9 and ° is 0xB0, which is not UTF-8
    expect(decodeText(new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x20, 0x35, 0x20, 0xb0, 0x43]).buffer)).toBe('café 5 °C');
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0x69, 0x00]).buffer)).toBe('hi');
  });

  it('straightens curly quotes, and leaves a leading = as words, never a formula', async () => {
    expect(straightened('It’s “two”')).toBe('It\'s "two"');
    const read = await readUpload('q.csv', bytesOf('Question\n=1+1\n“quoted”'));
    expect(read.rows).toEqual([['Question'], ['=1+1'], ['"quoted"']]);
  });
});

describe('what a file may be', () => {
  it('refuses a file that is empty, too large, or of another kind, in a sentence', async () => {
    await expect(readUpload('q.csv', new ArrayBuffer(0))).rejects.toThrow(/empty/u);
    await expect(readUpload('q.csv', new ArrayBuffer(MAX_BYTES + 1))).rejects.toThrow(/5 MB/u);
    await expect(readUpload('q.pdf', bytesOf('x'))).rejects.toThrow(UnreadableFile);
    await expect(readUpload('q.xlsx', bytesOf('this is not a zip'))).rejects.toThrow(/does not open as a spreadsheet/u);
  });

  it(`reads ${MAX_ROWS} questions and refuses one more, before anything else is done with them`, async () => {
    const rows = (count: number): string => ['Question', ...Array.from({ length: count }, (_, at) => `q${at}`)].join('\n');
    expect((await readUpload('q.csv', bytesOf(rows(MAX_ROWS)))).rows).toHaveLength(MAX_ROWS + 1);
    await expect(readUpload('q.csv', bytesOf(rows(MAX_ROWS + 1)))).rejects.toThrow(/more than 200/u);
  });
});

describe('a cell the spreadsheet made a date of', () => {
  it('is read as a date and marked, so that it can be said to be one', async () => {
    const { default: write } = await import('write-excel-file/universal-single-thread');
    const blob = await write([{ sheet: 'Questions', data: [[{ value: 'Question', type: String }, { value: 'Option 2', type: String }], [{ value: 'q', type: String }, { value: new Date(Date.UTC(2026, 0, 2)), type: Date, format: 'dd/mm/yyyy' }]] }] as never).toBlob();
    const read = await readUpload('dated.xlsx', await asBytes(blob));
    expect(read.rows[1]).toEqual(['q', '2026-01-02']);
    expect([...read.dates]).toEqual(['2,2']);
  });
});

describe('the spreadsheets handed back, and read again', () => {
  it('hands over a template of marked examples and a sheet of topics, which reads back as they were written', async () => {
    const read = await readUpload('template.xlsx', await asBytes(await templateFile(TOPICS, ['physics'], 'JEE')));
    expect(read.rows[0]).toEqual(['Topic', 'Difficulty', 'Question', 'Option 1', 'Option 2', 'Option 3', 'Option 4', 'Right answer', 'How far off', 'Unit', 'Why option 1 tempts', 'Why option 2 tempts', 'Why option 3 tempts', 'Why option 4 tempts', 'Solution', 'Note']);
    expect(read.rows).toHaveLength(2);
    expect(read.rows[1]?.[0]).toBe('Kinematics');
    expect(read.rows[1]?.[2]).toContain('$2\\ \\mathrm{m/s^2}$');
    expect(read.rows[1]?.[15]).toBe('Example: delete this row');
  });

  it('hands over the rows to mend, as they were, each with what to fix beside it, and as text, so that nothing is run', async () => {
    const blob = await mendFile(['Topic', 'Question'], [{ cells: ['Kinematics', '=SUM(A1)'], reason: 'Option 1 is empty.' }]);
    const read = await readUpload('mend.xlsx', await asBytes(blob));
    expect(read.rows).toEqual([['Topic', 'Question', 'What to fix'], ['Kinematics', '=SUM(A1)', 'Option 1 is empty.']]);
  });
});
