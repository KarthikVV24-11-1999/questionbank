import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { accessibilityViolations } from '../testing/accessibility.js';
import { memoryUpload } from '../testing/upload-fakes.js';
import { BOTH_SYLLABI } from '../testing/syllabi.js';
import { TOPICS } from '../testing/write-fakes.js';
import { Upload } from './Upload.js';

const HEADINGS = 'Topic,Difficulty,Question,Option 1,Option 2,Option 3,Option 4,Right answer,How far off,Unit,Why option 1 tempts,Why option 2 tempts,Why option 3 tempts,Why option 4 tempts,Solution';
const line = (cells: Record<string, string>): string => {
  const base: Record<string, string> = { Topic: 'Kinematics', Difficulty: 'medium', Question: 'A ball falls.', 'Option 1': 'a1', 'Option 2': 'a2', 'Option 3': 'a3', 'Option 4': 'a4', 'Right answer': 'B', Solution: 'Use $v = g t$.', ...cells };
  return HEADINGS.split(',').map((heading) => `"${(base[heading] ?? '').replace(/"/gu, '""')}"`).join(',');
};
const csv = (...lines: string[]): File => new File([[HEADINGS, ...lines].join('\n')], 'questions.csv', { type: 'text/csv' });

const setup = (options: Parameters<typeof memoryUpload>[0] = {}, topics: readonly (typeof TOPICS)[number][] = TOPICS, subjects: readonly string[] = ['physics']) => {
  const fake = memoryUpload(options);
  const saved: string[] = [];
  const opened: string[] = [];
  const view = render(<Upload api={fake.api} topics={async () => topics} userId="u-1" subjects={subjects} onOpenMine={(id) => opened.push(id)} saveAs={(_blob, name) => void saved.push(name)} />);
  return { ...fake, saved, opened, view };
};
const declare = async (user: ReturnType<typeof userEvent.setup>) => user.click(await screen.findByLabelText('My own work'));
const choose = async (user: ReturnType<typeof userEvent.setup>, file: File) => user.upload(screen.getByLabelText(/Drop your spreadsheet here/u), file);

describe('Upload', () => {
  it('says whose the questions are first, never preselected, and does not read a file before that is said', async () => {
    const user = userEvent.setup();
    setup();
    expect(screen.getByLabelText('My own work')).not.toBeChecked();
    expect(screen.getByLabelText('Licensed from someone else')).not.toBeChecked();
    await user.click(screen.getByLabelText(/Drop your spreadsheet here/u));
    expect(await screen.findByText('Say whose these questions are before you choose the file.')).toBeInTheDocument();
    await user.click(screen.getByLabelText('Licensed from someone else'));
    expect(screen.getByLabelText('The licence or permission that covers them')).toBeInTheDocument();
    expect(screen.queryByText(/past papers?/iu)).toBeNull();
  });

  it('lists every row before anything is kept: as a student will see it, or what is wrong and in which column', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await declare(user);
    await choose(user, csv(line({}), line({ Question: 'A second question.', 'Option 3': '' }), line({ Question: 'A third question.', Topic: 'Kinematic' })));
    expect(await screen.findByText('1 can be added, 2 need mending.')).toBeInTheDocument();
    const rows = screen.getAllByRole('row', { name: /^Row \d$/u });
    expect(rows.map((one) => within(one).getAllByRole('cell')[1]!.querySelector('strong')?.textContent)).toEqual(['Ready to add', 'Needs mending', 'Needs mending']);
    const good = within(rows[0]!).getByRole('region', { name: 'Row 2 as a student will see it' });
    expect(good).toHaveTextContent('A ball falls.');
    // the option the answer column named is the one marked
    expect(within(good).getAllByRole('listitem').map((one) => one.textContent?.includes('✓ The right answer'))).toEqual([false, true, false, false]);
    expect(within(rows[0]!).getByText('Solution of row 2')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Option 3:')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Option 3 is empty.')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Topic:')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Needs mending (2)' }));
    expect(screen.getAllByRole('row', { name: /^Row \d$/u }).map((one) => one.getAttribute('aria-label'))).toEqual(['Row 3', 'Row 4']);
    await user.click(screen.getByRole('button', { name: 'All rows (3)' }));
    expect(screen.getAllByRole('row', { name: /^Row \d$/u })).toHaveLength(3);
    await waitFor(() => expect(calls).toContain('check 1'));
    expect(calls.filter((one) => one.startsWith('keep'))).toEqual([]);
  });

  it('offers the nearest topics for one that matches none, and a topic picked makes the row good', async () => {
    const user = userEvent.setup();
    setup();
    await declare(user);
    await choose(user, csv(line({ Topic: 'Kinematic' })));
    await user.click(await screen.findByRole('button', { name: 'Use “Physics › Mechanics › Kinematics” for every “Kinematic”' }));
    expect(await screen.findByText('1 can be added.')).toBeInTheDocument();
  });

  it('names a question the bank already holds and one twice in the file, and leaves them out unless they are chosen', async () => {
    const user = userEvent.setup();
    setup({ holds: [3] });
    await declare(user);
    await choose(user, csv(line({}), line({ Question: 'Held already.' }), line({})));
    expect(await screen.findByText('The bank already has this question.')).toBeInTheDocument();
    expect(screen.getByText('Row 2 of this file is the same question.')).toBeInTheDocument();
    expect(screen.getByText('1 can be added.')).toBeInTheDocument();
    await user.click(screen.getByLabelText('Add row 3 anyway'));
    expect(screen.getByText('2 can be added.')).toBeInTheDocument();
    for (const button of screen.getAllByRole('button', { name: 'Add the 2 good ones' })) expect(button).toBeEnabled();
    expect(screen.getAllByRole('button', { name: 'Add the 2 good ones' })).toHaveLength(2);
  });

  it('adds the good ones, each on its own, with progress, and then goes to My questions for that upload', async () => {
    const user = userEvent.setup();
    const { calls, opened, kept } = setup({ refuse: { 3: 'The solution gives a different final answer from the one marked right. Change one so that they agree.' } });
    await declare(user);
    await choose(user, csv(line({}), line({ Question: 'Second.' }), line({ Question: 'Third.' })));
    expect(await screen.findByText('2 can be added, 1 needs mending.')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Add the 2 good ones' })[1]!);
    expect(await screen.findByText('Added 2.')).toBeInTheDocument();
    expect(calls.filter((one) => one.startsWith('keep'))).toEqual(['keep 2']);
    expect(kept.size).toBe(2);
    await user.click(screen.getByRole('button', { name: 'See them in My questions' }));
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('when the connection is lost, says how many were kept and adds only the rest', async () => {
    const user = userEvent.setup();
    const { kept } = setup({ loseOnKeep: 1 });
    await declare(user);
    await choose(user, csv(line({}), line({ Question: 'Second.' })));
    await user.click((await screen.findAllByRole('button', { name: 'Add the 2 good ones' }))[0]!);
    expect(await screen.findByRole('alert')).toHaveTextContent('The connection was lost after 0 were added.');
    await user.click(screen.getByRole('button', { name: 'Add the rest (2)' }));
    expect(await screen.findByText('Added 2.')).toBeInTheDocument();
    expect(kept.size).toBe(2);
  });

  it('hands back only the rows that need mending, with the reason beside each, and a template on request', async () => {
    const user = userEvent.setup();
    const { saved } = setup();
    await user.click(screen.getByRole('button', { name: 'Download the template' }));
    await waitFor(() => expect(saved).toContain('question-template.xlsx'));
    await declare(user);
    await choose(user, csv(line({}), line({ 'Option 1': '' })));
    await user.click(await screen.findByRole('button', { name: 'Download the rows to mend' }));
    await waitFor(() => expect(saved).toContain('rows-to-mend-questions.xlsx'));
  });

  it('asks the server about a long file a piece at a time, as many rows as are kept at once', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await declare(user);
    await choose(user, csv(...Array.from({ length: 45 }, (_, at) => line({ Question: `Question number ${at}.` }))));
    await screen.findByText('45 can be added.');
    await waitFor(() => expect(calls.filter((one) => one.startsWith('check'))).toEqual(['check 20', 'check 20', 'check 5']));
  });

  it('offers to add nothing when no row is good', async () => {
    const user = userEvent.setup();
    setup();
    await declare(user);
    await choose(user, csv(line({ 'Option 1': '' })));
    expect(await screen.findByText('0 can be added, 1 needs mending.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Add the/u })).toBeNull();
  });

  it('leaves out a row still marked as the template\'s example, and says so', async () => {
    const user = userEvent.setup();
    setup();
    await declare(user);
    const marked = `${line({ Question: 'An example.' })},"Example: delete this row"`;
    await choose(user, new File([[`${HEADINGS},Note`, marked, `${line({})},""`].join('\n')], 'questions.csv', { type: 'text/csv' }));
    expect(await screen.findByText('1 example row from the template was left out.')).toBeInTheDocument();
    expect(screen.getByText('1 can be added.')).toBeInTheDocument();
    expect(screen.getAllByRole('row', { name: /^Row \d$/u }).map((one) => one.getAttribute('aria-label'))).toEqual(['Row 3']);
    await choose(user, new File([[`${HEADINGS},Note`, marked].join('\n')], 'untouched.csv', { type: 'text/csv' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('only the template’s example rows');
    expect(screen.queryByRole('button', { name: /^Add the/u })).toBeNull();
  });

  it('takes a file dropped on the area, once it is said whose the questions are, and offers any topic of yours for a row whose topic matched none', async () => {
    const user = userEvent.setup();
    setup();
    const area = screen.getByText('Drop your spreadsheet here, or choose a file').closest('label')!;
    const file = csv(line({ Topic: 'Zebra' }));
    await screen.findByText('These questions are for JEE.');
    fireEvent.drop(area, { dataTransfer: { files: [file] } });
    expect(screen.getByText('Say whose these questions are before you choose the file.')).toBeInTheDocument();
    await declare(user);
    fireEvent.drop(area, { dataTransfer: { files: [file] } });
    await user.type(await screen.findByRole('combobox', { name: 'Another topic for row 2' }), 'kinem');
    await user.keyboard('{Enter}');
    expect(await screen.findByText('1 can be added.')).toBeInTheDocument();
  });

  it('says in a sentence when a file cannot be read, and offers nothing to add', async () => {
    const user = userEvent.setup({ applyAccept: false });
    setup();
    await declare(user);
    await choose(user, new File(['hello'], 'notes.pdf'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Upload an .xlsx file from Excel or Google Sheets, or a .csv file.');
    expect(screen.queryByRole('button', { name: /^Add the/u })).toBeNull();
  });

  it('has nothing an accessibility scan finds, with the rows listed', async () => {
    const user = userEvent.setup();
    const { view } = setup();
    await declare(user);
    await choose(user, csv(line({}), line({ 'Option 1': '' })));
    await screen.findByText('1 can be added, 1 needs mending.');
    expect(await accessibilityViolations(view.container)).toEqual([]);
  });

  describe('with two syllabi that share names', () => {
    const both = (options: Parameters<typeof memoryUpload>[0] = {}, subjects: readonly string[] = ['physics']) => setup(options, BOTH_SYLLABI, subjects);

    it('asks which exam the file is for, never preselected, before the file can be read and before the template can be downloaded', async () => {
      const user = userEvent.setup();
      both();
      const jee = await screen.findByLabelText('JEE');
      expect(jee).not.toBeChecked();
      expect(screen.getByLabelText('NEET')).not.toBeChecked();
      expect(screen.getByRole('button', { name: 'Download the template' })).toBeDisabled();
      await user.click(screen.getByLabelText('My own work'));
      await user.click(screen.getByLabelText(/Drop your spreadsheet here/u));
      expect(await screen.findByText('Choose the exam and say whose these questions are before you choose the file.')).toBeInTheDocument();
      await user.click(jee);
      expect(screen.getByRole('button', { name: 'Download the template' })).toBeEnabled();
    });

    it('finds "Kinematics" in the syllabus of the exam chosen, and the same word in the other when that is chosen', async () => {
      const user = userEvent.setup();
      both();
      await user.click(await screen.findByLabelText('NEET'));
      await declare(user);
      await choose(user, csv(line({ Topic: 'Kinematics' })));
      expect(await screen.findByText('1 can be added.')).toBeInTheDocument();
      await user.click(screen.getByLabelText('JEE'));
      expect(await screen.findByText('1 can be added.')).toBeInTheDocument();
    });

    it('one choice of place fixes every row with that name, and the places are named', async () => {
      const user = userEvent.setup();
      both({}, ['physics', 'chemistry']);
      await user.click(await screen.findByLabelText('JEE'));
      await declare(user);
      await choose(user, csv(line({ Topic: 'First law of thermodynamics' }), line({ Topic: 'first law of thermodynamics', Question: 'A second question.' }), line({ Topic: 'First law of thermodynamics', Question: 'A third question.' })));
      expect(await screen.findByText('0 can be added, 3 need mending.')).toBeInTheDocument();
      expect(screen.getAllByText(/is in 2 places in the JEE syllabus/u)).toHaveLength(3);
      await user.click(screen.getAllByRole('button', { name: 'Use “Chemistry › Chemical Thermodynamics › First law of thermodynamics” for every “First law of thermodynamics”' })[0]!);
      expect(await screen.findByText('3 can be added.')).toBeInTheDocument();
    });

    it('says of a topic in a subject the author is not given which subject it is', async () => {
      const user = userEvent.setup();
      both();
      await user.click(await screen.findByLabelText('JEE'));
      await declare(user);
      await choose(user, csv(line({ Topic: 'Chemical Thermodynamics' })));
      expect(await screen.findByText(/is a chemistry topic, and you have not been given chemistry/u)).toBeInTheDocument();
    });

    it('names an unclosed dollar sign beside its column, and does not refuse the row for it', async () => {
      const user = userEvent.setup();
      both();
      await user.click(await screen.findByLabelText('JEE'));
      await declare(user);
      await choose(user, csv(line({ Topic: 'Kinematics', Question: 'It costs $5 and moves how fast?' })));
      expect(await screen.findByText('1 can be added.')).toBeInTheDocument();
      expect(screen.getByText(/A dollar sign is opened and never closed/u)).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Add the 1 good one' })[0]).toBeEnabled();
    });
  });
});
