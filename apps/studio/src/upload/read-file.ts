/**
 * Reading what a teacher uploads, in the browser, into rows of text (DEC-M8-47). Two kinds of file, because those are what Excel and Google Sheets save: `.xlsx`, and `.csv` (which
 * Excel saves in the computer's own encoding, with semicolons in some countries, and Google Sheets saves as UTF-8 with commas).
 *
 * **A formula is never run.** An `.xlsx` cell is read as the value the program last stored in it, and a `.csv` cell that begins with `=` is just words. **The size of the file and the
 * number of rows are capped** before anything is parsed further, so that a file made to be large cannot make the page unusable.
 */
export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_ROWS = 200;

export interface ReadFile {
  readonly rows: readonly (readonly string[])[];
  /** What a cell that was a date (and not words) was in, by `row,column` (counting from 1), so that it can be said to be one. */
  readonly dates: ReadonlySet<string>;
}

export class UnreadableFile extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnreadableFile';
  }
}

const SMART: Readonly<Record<string, string>> = { '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"' };
/** Curly quotes are what Word and spreadsheets make of a straight one: they are the same quote to the person who typed it, and to the question. */
export const straightened = (text: string): string => text.replace(/[\u2018\u2019\u201c\u201d]/gu, (quote) => SMART[quote] ?? quote);

export function decodeText(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  if (view[0] === 0xff && view[1] === 0xfe) return new TextDecoder('utf-16le').decode(view.subarray(2));
  if (view[0] === 0xfe && view[1] === 0xff) return new TextDecoder('utf-16be').decode(view.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(view).replace(/^\uFEFF/u, '');
  } catch {
    // not UTF-8: what Excel on Windows saves a .csv as
    return new TextDecoder('windows-1252').decode(view);
  }
}

/** Which of the separators a first line uses most outside quotes. */
function separatorOf(text: string): string {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const character of text) {
    if (character === '"') quoted = !quoted;
    else if (!quoted && character === '\n') break;
    else if (!quoted && character in counts) counts[character] = (counts[character] ?? 0) + 1;
  }
  return (Object.entries(counts).sort((a, b) => b[1] - a[1])[0] as [string, number])[0];
}

/** Comma-separated text into rows, with quotes, doubled quotes and line breaks inside a cell. */
export function parseCsv(text: string): string[][] {
  const separator = separatorOf(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    const character = text[at] as string;
    if (quoted) {
      if (character === '"' && text[at + 1] === '"') {
        cell += '"';
        at += 1;
      } else if (character === '"') quoted = false;
      else cell += character;
    } else if (character === '"' && cell === '') quoted = true;
    else if (character === separator) {
      row.push(cell);
      cell = '';
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[at + 1] === '\n') at += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += character;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** What is in a chosen file, as bytes. */
export const bytesOfFile = (file: Blob): Promise<ArrayBuffer> =>
  new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result as ArrayBuffer);
    reader.onerror = () => fail(new UnreadableFile('This file could not be opened.'));
    reader.readAsArrayBuffer(file);
  });

const isXlsx = (name: string, bytes: ArrayBuffer): boolean => /\.xlsx$/iu.test(name) || (new Uint8Array(bytes)[0] === 0x50 && new Uint8Array(bytes)[1] === 0x4b);

/** The rows of a file, as text, the empty ones kept (so that a row keeps the number the spreadsheet shows it under). */
export async function readUpload(name: string, bytes: ArrayBuffer): Promise<ReadFile> {
  if (bytes.byteLength > MAX_BYTES) throw new UnreadableFile(`This file is ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB. The most that can be read is ${MAX_BYTES / 1024 / 1024} MB: split it into smaller files.`);
  if (bytes.byteLength === 0) throw new UnreadableFile('This file is empty.');
  const dates = new Set<string>();
  let raw: readonly (readonly unknown[])[];
  if (isXlsx(name, bytes)) {
    // loaded only when someone uploads a spreadsheet, so that no other page carries it
    const { default: readSheets } = await import('read-excel-file/universal-single-thread');
    let sheets: readonly { readonly sheet: string; readonly data: readonly (readonly unknown[])[] }[];
    try {
      sheets = (await readSheets(new Uint8Array(bytes))) as never;
    } catch {
      throw new UnreadableFile('This does not open as a spreadsheet. Save it again from Excel or Google Sheets as an .xlsx file, or as a .csv.');
    }
    const chosen = sheets.find((one) => one.sheet.toLowerCase() === 'questions') ?? sheets[0];
    if (chosen === undefined) throw new UnreadableFile('This spreadsheet has no sheets.');
    raw = chosen.data;
  } else if (/\.csv$|\.txt$|\.tsv$/iu.test(name)) raw = parseCsv(decodeText(bytes));
  else throw new UnreadableFile('Upload an .xlsx file from Excel or Google Sheets, or a .csv file.');

  const rows = raw.map((row, rowIndex) =>
    row.map((cell, columnIndex) => {
      if (cell === null || cell === undefined) return '';
      if (cell instanceof Date) {
        dates.add(`${rowIndex + 1},${columnIndex + 1}`);
        return cell.toISOString().slice(0, 10);
      }
      return straightened(String(cell));
    }),
  );
  if (rows.filter((row) => row.some((cell) => cell.trim() !== '')).length - 1 > MAX_ROWS) {
    throw new UnreadableFile(`This file has more than ${MAX_ROWS} questions. Split it into files of ${MAX_ROWS} or fewer and upload them one at a time.`);
  }
  return { rows, dates };
}
