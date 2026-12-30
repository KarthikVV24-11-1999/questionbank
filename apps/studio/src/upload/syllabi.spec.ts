import { describe, expect, it } from 'vitest';
import { BOTH_SYLLABI, JEE_TOPICS, NEET_TOPICS } from '../testing/syllabi.js';
import { checkFile, matchTopic, topicKey } from './check.js';
import { templateFile } from './files.js';
import { readUpload } from './read-file.js';

const HEADINGS = ['Topic', 'Difficulty', 'Question', 'Option 1', 'Option 2', 'Option 3', 'Option 4', 'Right answer', 'How far off', 'Unit', 'Why option 1 tempts', 'Why option 2 tempts', 'Why option 3 tempts', 'Why option 4 tempts', 'Solution'];
const row = (topic: string, given: Record<string, string> = {}): string[] => {
  const base: Record<string, string> = { Topic: topic, Difficulty: 'medium', Question: `A question about ${topic}, number ${Math.random()}?`, 'Option 1': 'a', 'Option 2': 'b', 'Option 3': 'c', 'Option 4': 'd', 'Right answer': 'B', Solution: 'Because.', ...given };
  return HEADINGS.map((heading) => base[heading] ?? '');
};
const own = { source: 'own' as const, licenceReference: '', credit: '' };
const check = (rows: string[][], exam: string | null, subjects: string[], chosen = new Map<string, (typeof BOTH_SYLLABI)[number]>()) => checkFile([HEADINGS, ...rows], new Set(), BOTH_SYLLABI, own, subjects, chosen, exam);
const said = (file: ReturnType<typeof check>, at = 0) => file.rows[at]!.problems.map((one) => `${one.column}: ${one.text}`);

describe('both syllabi, whole', () => {
  it('are loaded in full, and share names', () => {
    expect(JEE_TOPICS.length).toBeGreaterThan(500);
    expect(NEET_TOPICS.length).toBeGreaterThan(50);
    const jee = new Set(JEE_TOPICS.map((topic) => topic.name.toLowerCase()));
    const shared = NEET_TOPICS.filter((topic) => jee.has(topic.name.toLowerCase())).map((topic) => topic.name);
    expect(shared).toEqual(expect.arrayContaining(['Kinematics', 'Electrostatics', 'Laws of Motion']));
    expect(shared.length).toBeGreaterThanOrEqual(10);
  });
});

describe('a topic named in a file for one exam', () => {
  it.each(['Kinematics', 'Electrostatics', 'Laws of Motion'])('"%s" is found in the JEE syllabus and in the NEET syllabus, once each, though the names are shared', (name) => {
    for (const exam of ['JEE', 'NEET']) {
      const file = check([row(name)], exam, ['physics']);
      expect(said(file), `${name} in ${exam}`).toEqual([]);
      expect(file.rows[0]!.draft!.topicId.startsWith(`${exam}:`)).toBe(true);
    }
  });

  it('is found by every name the two syllabi share, in an author who has the subject', () => {
    const jee = new Set(JEE_TOPICS.map((topic) => topic.name.toLowerCase()));
    for (const topic of NEET_TOPICS.filter((one) => jee.has(one.name.toLowerCase()) && one.subject !== null)) {
      const exam = check([row(topic.name)], 'NEET', [topic.subject as string]);
      const unplaced = exam.rows[0]!.problems.filter((one) => one.column === 'Topic' && /is not a topic/u.test(one.text));
      expect(unplaced, topic.name).toEqual([]);
    }
  });

  it('that is in more than one place within the one syllabus says so, offers the places, and one choice applies to every row with that name', () => {
    // "First law of thermodynamics" is under Physics and under Chemistry in the JEE syllabus, and an author with both subjects has both
    const name = 'First law of thermodynamics';
    const rows = () => [row(name), row('first law of thermodynamics', { Question: 'A second question that names the same topic?' }), row('Kinematics')];
    const first = check(rows(), 'JEE', ['chemistry', 'physics']);
    expect(said(first)[0]).toBe(`Topic: “${name}” is in 2 places in the JEE syllabus: Physics › Thermodynamics › First law of thermodynamics; Chemistry › Chemical Thermodynamics › First law of thermodynamics. Choose one below; it is used for every row that says “${name}”.`);
    expect(first.rows[0]!.suggestions).toHaveLength(2);
    expect(first.rows[2]!.problems).toEqual([]);
    const picked = first.rows[0]!.suggestions[1]!;
    const second = check(rows(), 'JEE', ['chemistry', 'physics'], new Map([[topicKey(name), picked]]));
    expect(second.rows.map((one) => one.problems.filter((p) => p.column === 'Topic'))).toEqual([[], [], []]);
    expect(second.rows[0]!.draft!.topicId).toBe(picked.conceptIdentityId);
    expect(second.rows[1]!.draft!.topicId).toBe(picked.conceptIdentityId);
    expect(second.rows[2]!.draft!.topicId).not.toBe(picked.conceptIdentityId);
    // an author with only one of the subjects is not asked: there is one place for them
    expect(said(check([row(name)], 'JEE', ['physics']))).toEqual([]);
  });

  it('that is in more than one place in NEET too: Biomolecules is under Chemistry and under Biology', () => {
    expect(said(check([row('Biomolecules')], 'NEET', ['chemistry', 'biology']))[0]).toMatch(/“Biomolecules” is in 2 places in the NEET syllabus/u);
  });

  it('that is another subject\'s says which subject it is in, and that the author is not given it', () => {
    const chemistryOnly = JEE_TOPICS.find((topic) => topic.subject === 'chemistry' && !NEET_TOPICS.some((one) => one.name.toLowerCase() === topic.name.toLowerCase()))!;
    const file = check([row(chemistryOnly.name)], 'JEE', ['physics']);
    expect(said(file)[0]).toBe(`Topic: “${chemistryOnly.name}” is a chemistry topic, and you have not been given chemistry. Ask an administrator, or write to the subjects you have.`);
    expect(file.rows[0]!.draft!.topicId).toBe('');
  });

  it('that is in the other syllabus says which, and that the file is for this one', () => {
    const neetOnly = NEET_TOPICS.find((topic) => !JEE_TOPICS.some((one) => one.name.toLowerCase() === topic.name.toLowerCase()) && topic.subject === 'biology')!;
    const file = check([row(neetOnly.name)], 'JEE', ['biology']);
    expect(said(file)[0]).toMatch(/is in the NEET syllabus, and this file is for JEE/u);
  });

  it('a name that is nowhere is named as not a topic in that syllabus', () => {
    expect(said(check([row('Zebras')], 'NEET', ['physics']))[0]).toBe('Topic: “Zebras” is not a topic in the NEET syllabus. The sheet “Topics” in the template lists them.');
  });

  it('matches by the whole path too', () => {
    const topic = NEET_TOPICS.find((one) => one.name === 'Kinematics')!;
    expect(matchTopic(topic.path, NEET_TOPICS).topic?.conceptIdentityId).toBe(topic.conceptIdentityId);
  });
});

describe('an unclosed dollar sign', () => {
  it('is named beside its column, as Write names it, and is not a reason to refuse the row', () => {
    const file = check([row('Kinematics', { Question: 'It costs $5 and the speed is $v = 3$ m/s, found how?', 'Option 2': 'about $3' })], 'JEE', ['physics']);
    expect(file.rows[0]!.problems).toEqual([]);
    expect(file.rows[0]!.notes.map((one) => `${one.column}: ${one.text}`)).toEqual(['Question: A dollar sign is opened and never closed, so it is kept as a dollar sign. Write \\$ for one, or close the equation with a second $.', 'Option 2: A dollar sign is opened and never closed, so it is kept as a dollar sign. Write \\$ for one, or close the equation with a second $.']);
  });
});

describe('the template', () => {
  const asBytes = (blob: Blob): Promise<ArrayBuffer> =>
    new Promise((done, fail) => {
      const reader = new FileReader();
      reader.onload = () => done(reader.result as ArrayBuffer);
      reader.onerror = () => fail(reader.error);
      reader.readAsArrayBuffer(blob);
    });

  const read = async (exam: string, subjects: string[]) => readUpload('template.xlsx', await asBytes(await templateFile(BOTH_SYLLABI, subjects, exam)));

  it.each([
    ['JEE', ['physics'], ['physics']],
    ['NEET', ['biology'], ['biology']],
    ['JEE', ['chemistry', 'mathematics', 'biology'], ['chemistry', 'mathematics']],
    ['NEET', ['physics', 'chemistry', 'mathematics', 'biology'], ['physics', 'chemistry', 'biology']],
  ])('for %s and %j has one example each for %j, every one marked as an example', async (exam, subjects, expected) => {
    const made = await read(exam, subjects);
    const file = checkFile(made.rows, made.dates, BOTH_SYLLABI, own, subjects, new Map(), exam);
    expect(file.rows).toHaveLength(0);
    expect(file.examples).toBe(expected.length);
    expect(file.problem).toMatch(/only the template’s example rows/u);
  });

  it.each(['JEE', 'NEET'])('for %s has examples that are whole questions on the topic they name, once the mark is taken off', async (exam) => {
    const subjects = ['physics', 'chemistry', 'mathematics', 'biology'];
    const made = await read(exam, subjects);
    const unmarked = made.rows.map((cells) => cells.map((cell) => (cell === 'Example: delete this row' ? '' : cell)));
    const file = checkFile(unmarked, made.dates, BOTH_SYLLABI, own, subjects, new Map(), exam);
    expect(file.problem).toBeNull();
    for (const one of file.rows) {
      expect(one.problems, `row ${one.rowNumber}`).toEqual([]);
      expect(one.notes, `row ${one.rowNumber}`).toEqual([]);
      const topic = BOTH_SYLLABI.find((found) => found.conceptIdentityId === one.draft!.topicId)!;
      expect([topic.exam, topic.subject]).toEqual([exam, one.draft!.subject]);
      expect(topic.name).toBe(one.topicTyped);
    }
    expect(file.rows.map((one) => one.draft!.subject)).toEqual(exam === 'JEE' ? ['physics', 'chemistry', 'mathematics'] : ['physics', 'chemistry', 'biology']);
  });

  it('has an Exam column on its Topics sheet, listing only the author\'s subjects', async () => {
    const { default: readSheets } = await import('read-excel-file/universal-single-thread');
    const sheets = (await readSheets(new Uint8Array(await asBytes(await templateFile(BOTH_SYLLABI, ['physics'], 'JEE'))))) as { sheet: string; data: unknown[][] }[];
    const topicsSheet = sheets.find((one) => one.sheet === 'Topics')!;
    expect(topicsSheet.data[0]).toEqual(['Topic', 'Where it sits', 'Subject', 'Exam']);
    expect(new Set(topicsSheet.data.slice(1).map((line) => line[3]))).toEqual(new Set(['JEE', 'NEET']));
    expect(new Set(topicsSheet.data.slice(1).map((line) => line[2]))).toEqual(new Set(['physics']));
  });
});
