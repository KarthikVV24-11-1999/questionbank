import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { accessibilityViolations } from '../testing/accessibility.js';
import { REVIEWER_SAID, memoryWrite, myQuestion } from '../testing/write-fakes.js';
import { parseQuestionText } from '@questionbank/question-text';
import { MyQuestions, PAGE_SIZE } from './MyQuestions.js';
import { blankDraft } from './write-model.js';

const show = (items: Parameters<typeof memoryWrite>[0] = {}, handlers: { onOpen?: (id: string) => void; onWrite?: () => void; upload?: string | null; onOpenUnfinished?: (id: string) => void } = {}) => {
  const fake = memoryWrite(items);
  const view = render(<MyQuestions api={fake.api} userId="u-1" upload={handlers.upload ?? null} onOpen={handlers.onOpen ?? (() => undefined)} onWrite={handlers.onWrite ?? (() => undefined)} onOpenUnfinished={handlers.onOpenUnfinished ?? (() => undefined)} />);
  return { ...fake, view };
};

describe('the list of a teacher\'s own questions', () => {
  it('says where each question stands, in words, and offers each the one thing that can be done with it', async () => {
    show({ items: [myQuestion('draft', undefined, 'q1', 'A draft'), myQuestion('in_review', undefined, 'q2', 'Waiting one'), myQuestion('changes_requested', REVIEWER_SAID, 'q3', 'Sent back'), myQuestion('approved', undefined, 'q4', 'Approved one'), myQuestion('published', undefined, 'q5', 'Live one')] });
    await screen.findByRole("table");
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows).toHaveLength(5);
    expect(within(rows[0] as HTMLElement).getByText('Draft')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('Waiting for review')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText('Changes asked for')).toBeInTheDocument();
    expect(within(rows[3] as HTMLElement).getByText('Approved')).toBeInTheDocument();
    expect(within(rows[4] as HTMLElement).getByText('Published')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByRole('button', { name: /Keep writing/u })).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByRole('button', { name: /Take it back/u })).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByRole('button', { name: /Fix it/u })).toBeInTheDocument();
    expect(within(rows[3] as HTMLElement).queryByRole('button')).toBeNull();
    expect(within(rows[4] as HTMLElement).queryByRole('button')).toBeNull();
  });

  it('shows the reviewer\'s comment on its question, in words and with no code', async () => {
    show({ items: [myQuestion('changes_requested', REVIEWER_SAID)] });
    const note = await screen.findByRole('note', { name: 'What the reviewer said' });
    expect(note).toHaveTextContent('Make the second line clearer.');
    expect(note.textContent).not.toMatch(/[A-Z]{3,}_[A-Z]{3,}/u);
  });

  it('shows why a question was not accepted, as it does for changes asked for', async () => {
    show({ items: [myQuestion('rejected', { outcome: 'reject', reasonCode: 'OUT_OF_SYLLABUS', justification: 'This is a topic for class 12.', decidedAt: '2026-01-02T00:00:00.000Z' } as never)] });
    expect(await screen.findByText('It is outside the syllabus.')).toBeInTheDocument();
    expect(screen.getByText('This is a topic for class 12.')).toBeInTheDocument();
  });

  it('opens the question to fix, by its own id', async () => {
    const onOpen = vi.fn();
    const user = userEvent.setup();
    show({ items: [myQuestion('changes_requested', REVIEWER_SAID, 'q9')] }, { onOpen });
    await user.click(await screen.findByRole('button', { name: /Fix it/u }));
    expect(onOpen).toHaveBeenCalledWith('q9');
  });

  it('takes a question back and then shows it as a draft again', async () => {
    const user = userEvent.setup();
    const fake = show({ items: [myQuestion('in_review', undefined, 'q2')] });
    fake.api.withdraw = async (id) => {
      fake.calls.push(`withdraw ${id}`);
      fake.mine.splice(0, 1, myQuestion('draft', undefined, 'q2'));
    };
    await user.click(await screen.findByRole('button', { name: /Take it back/u }));
    expect(await screen.findByText(/Taken back/u)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Draft')).toBeInTheDocument());
    expect(fake.calls).toContain('withdraw q2');
  });

  it('says why when it cannot be taken back, and keeps it where it was', async () => {
    const user = userEvent.setup();
    const fake = show({ items: [myQuestion('in_review', undefined, 'q2')] });
    fake.api.withdraw = async () => {
      throw new Error('A reviewer has already started on it, so it cannot be taken back now.');
    };
    await user.click(await screen.findByRole('button', { name: /Take it back/u }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already started on it');
    expect(screen.getByText('Waiting for review')).toBeInTheDocument();
  });

  it('invites a first question rather than showing an empty table', async () => {
    const onWrite = vi.fn();
    const user = userEvent.setup();
    show({}, { onWrite });
    await user.click(await screen.findByRole('button', { name: 'Write a question' }));
    expect(onWrite).toHaveBeenCalled();
  });

  it('says so when the list cannot be had', async () => {
    const fake = memoryWrite();
    fake.api.mine = async () => {
      throw new Error('The Studio could not reach the service.');
    };
    render(<MyQuestions api={fake.api} userId="u-1" onOpen={() => undefined} onWrite={() => undefined} onOpenUnfinished={() => undefined} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not reach');
  });

  it('has nothing an accessibility check can find', async () => {
    const { view } = show({ items: [myQuestion('changes_requested', REVIEWER_SAID), myQuestion('in_review', undefined, 'q2')] });
    await screen.findByRole('table');
    expect(await accessibilityViolations(view.container)).toEqual([]);
  });

  describe('what was uploaded', () => {
    const fromUpload = (state: Parameters<typeof myQuestion>[0], itemId: string, stem: string, batch: string | null) => {
      const entry = myQuestion(state, undefined, itemId, stem);
      const [version] = entry.question.versions;
      return batch === null ? entry : { ...entry, question: { ...entry.question, versions: [{ ...version!, provenance: { sourceType: 'original' as const, importBatchId: batch } }] } };
    };

    it('can be shown one upload at a time, and one state at a time, beside what was written here', async () => {
      const user = userEvent.setup();
      show({ items: [fromUpload('draft', 'a1', 'Uploaded first', 'batch-1'), fromUpload('in_review', 'a2', 'Uploaded second', 'batch-1'), fromUpload('draft', 'b1', 'From another file', 'batch-2'), fromUpload('draft', 'w1', 'Written here', null)] });
      await screen.findByText('Written here');
      expect(screen.getAllByRole('rowheader')).toHaveLength(4);
      await user.selectOptions(screen.getByLabelText('Which questions'), screen.getByRole('option', { name: /^Upload, .*\(2 questions\)/u }));
      expect(screen.getAllByRole('rowheader').map((one) => one.textContent)).toEqual(['Uploaded first', 'Uploaded second']);
      await user.selectOptions(screen.getByLabelText('Where they stand'), 'in_review');
      expect(screen.getAllByRole('rowheader').map((one) => one.textContent)).toEqual(['Uploaded second']);
      await user.selectOptions(screen.getByLabelText('Which questions'), 'none');
      expect(screen.queryAllByRole('rowheader')).toEqual([]);
      expect(screen.getByRole('status')).toHaveTextContent('0 questions');
      // a choice that leaves nothing shows no headings over nothing
      expect(screen.queryByRole('table')).toBeNull();
    });

    it('opens on the upload it is asked to', async () => {
      show({ items: [fromUpload('draft', 'a1', 'Uploaded first', 'batch-1'), fromUpload('draft', 'w1', 'Written here', null)] }, { upload: 'batch-1' });
      await screen.findByText('Uploaded first');
      expect(screen.queryByText('Written here')).toBeNull();
    });

    it(`is shown ${PAGE_SIZE} to a page, with the way to the others`, async () => {
      const user = userEvent.setup();
      show({ items: Array.from({ length: PAGE_SIZE + 5 }, (_, at) => fromUpload('draft', `q${at}`, `Question ${at}`, 'batch-1')) });
      await screen.findByText('Question 0');
      expect(screen.getAllByRole('rowheader')).toHaveLength(PAGE_SIZE);
      expect(screen.getByRole('status')).toHaveTextContent(`${PAGE_SIZE + 5} questions, 1 to ${PAGE_SIZE} shown`);
      expect(screen.getByRole('button', { name: 'Earlier ones' })).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'Later ones' }));
      expect(screen.getAllByRole('rowheader')).toHaveLength(5);
      expect(screen.getByRole('button', { name: 'Later ones' })).toBeDisabled();
    });

    it('can all be sent for review at once: the ready ones go, and those that are not are named with why', async () => {
      const user = userEvent.setup();
      const fake = memoryWrite({ items: [fromUpload('draft', 'a1', 'Ready one', 'batch-1'), fromUpload('draft', 'a2', 'Not ready one', 'batch-1'), fromUpload('in_review', 'a3', 'Already sent', 'batch-1'), fromUpload('draft', 'b1', 'Another file', 'batch-2')] });
      const api = { ...fake.api, send: async (itemId: string) => (fake.calls.push(`send ${itemId}`), itemId === 'a2' ? Promise.reject(new Error('The question needs its worked solution before it can be sent.')) : undefined) };
      render(<MyQuestions api={api} userId="u-1" upload="batch-1" onOpen={() => undefined} onWrite={() => undefined} onOpenUnfinished={() => undefined} />);
      await user.click(await screen.findByRole('button', { name: 'Send all for review (2)' }));
      expect(await screen.findByText(/1 sent for review\. 1 not ready: Not ready one — The question needs its worked solution/u)).toBeInTheDocument();
      expect(fake.calls.filter((one) => one.startsWith('send'))).toEqual(['send a1', 'send a2']);
    });

    it('offers no choice of upload when nothing was uploaded', async () => {
      show({ items: [myQuestion('draft', undefined, 'q1', 'Only mine')] });
      await screen.findByText('Only mine');
      expect(screen.queryByLabelText('Which questions')).toBeNull();
    });
  });
});

describe('getting rid of a question', () => {
  it('deletes a draft only after a second press, and keeps it when the first answer is taken', async () => {
    const user = userEvent.setup();
    const fake = show({ items: [myQuestion('draft', undefined, 'q1', 'A draft')] });
    await user.click(await screen.findByRole('button', { name: 'Delete: A draft' }));
    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(fake.calls).not.toContain('delete q1');
    await user.click(screen.getByRole('button', { name: 'Delete: A draft' }));
    await user.click(screen.getByRole('button', { name: 'Delete it' }));
    expect(await screen.findByText('Deleted.')).toBeInTheDocument();
    expect(fake.calls).toContain('delete q1');
    expect(await screen.findByText('You have not written a question yet.')).toBeInTheDocument();
  });

  it('removes a question that was not accepted or was sent back from the list, and offers it for neither a draft nor one in review', async () => {
    const user = userEvent.setup();
    const fake = show({ items: [myQuestion('rejected', undefined, 'q1', 'Turned down'), myQuestion('changes_requested', REVIEWER_SAID, 'q2', 'Sent back'), myQuestion('draft', undefined, 'q3', 'A draft'), myQuestion('in_review', undefined, 'q4', 'Waiting one')] });
    expect(await screen.findAllByRole('button', { name: /^Remove from my list/u })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /^Delete:/u })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Remove from my list: Turned down' }));
    await user.click(screen.getByRole('button', { name: 'Remove it' }));
    expect(await screen.findByText('Removed from your list.')).toBeInTheDocument();
    expect(fake.calls).toContain('remove q1');
    await waitFor(() => expect(screen.queryByRole('row', { name: 'Turned down' })).toBeNull());
  });

  it('deletes every draft of one upload at once, and nothing that has been sent', async () => {
    const user = userEvent.setup();
    const from = (entry: ReturnType<typeof myQuestion>) => ({ ...entry, question: { ...entry.question, versions: entry.question.versions.map((version) => ({ ...version, provenance: { ...version.provenance, importBatchId: 'batch-1' } })) } });
    const fake = show({ items: [from(myQuestion('draft', undefined, 'q1', 'First')), from(myQuestion('draft', undefined, 'q2', 'Second')), from(myQuestion('in_review', undefined, 'q3', 'Sent')), myQuestion('draft', undefined, 'q4', 'Written here')] }, { upload: 'batch-1' });
    await user.click(await screen.findByRole('button', { name: 'Delete all from this upload (2)' }));
    await user.click(screen.getByRole('button', { name: 'Delete them' }));
    expect(await screen.findByText('2 deleted.')).toBeInTheDocument();
    expect(fake.calls.filter((call) => call.startsWith('delete'))).toEqual(['delete q1', 'delete q2']);
  });
});

describe('the table of questions', () => {
  it('draws each question with its topic, how hard it is and how long ago it was written', async () => {
    const made = myQuestion('draft', undefined, 'q1', 'A speed.');
    const version = made.question.versions.at(-1)!;
    show({ items: [{ ...made, question: { ...made.question, versions: [{ ...version, stem: parseQuestionText('A speed $v = 2$ is given.') as never }] } }] });
    const row = await screen.findByRole('row', { name: /^A speed/u });
    expect(within(row).getByRole('rowheader').querySelector('math')).not.toBeNull();
    await waitFor(() => expect(within(row).getByText('JEE: Physics › Mechanics › Kinematics')).toBeInTheDocument());
    expect(within(row).getByText('Medium')).toBeInTheDocument();
    expect(within(row).getByText(/ago$|^\d+ \w+ \d{4}$|^yesterday$/u)).toBeInTheDocument();
  });

  it('ticks drafts in any view, and sends or deletes only those ticked', async () => {
    const user = userEvent.setup();
    const { calls } = show({ items: [myQuestion('draft', undefined, 'q1', 'First draft'), myQuestion('draft', undefined, 'q2', 'Second draft'), myQuestion('in_review', undefined, 'q3', 'Waiting one')] });
    expect(await screen.findByRole('row', { name: 'Waiting one' })).not.toContainElement(screen.queryByRole('checkbox', { name: 'Tick: Waiting one' }));
    expect(screen.queryByRole('button', { name: /ticked/u })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Tick: Second draft' }));
    await user.click(screen.getByRole('button', { name: 'Send the 1 ticked for review' }));
    await screen.findByText('1 sent for review.');
    expect(calls.filter((one) => one.startsWith('send'))).toEqual(['send q2']);
    await user.click(screen.getByRole('checkbox', { name: 'Tick every draft on this page' }));
    await user.click(screen.getByRole('button', { name: /^Delete the \d ticked$/u }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete them' }));
    await screen.findByText(/deleted\./u);
    expect(screen.queryByRole('row', { name: 'First draft' })).toBeNull();
  });

  it('names an upload by its file and the time, so that two of one day are told apart', async () => {
    const uploaded = (itemId: string, batch: string, file: string, at: string) => {
      const made = myQuestion('draft', undefined, itemId, `Question ${itemId}`);
      const version = made.question.versions.at(-1)!;
      return { ...made, question: { ...made.question, versions: [{ ...version, createdAt: at, provenance: { ...version.provenance, importBatchId: batch, importSource: file } }] } };
    };
    show({ items: [uploaded('a', 'b1', 'week-one.xlsx', '2026-12-30T09:00:00.000Z'), uploaded('b', 'b2', 'week-two.xlsx', '2026-12-30T11:00:00.000Z')] });
    const choice = await screen.findByLabelText('Which questions');
    const named = within(choice).getAllByRole('option').map((one) => one.textContent ?? '');
    expect(named.slice(2)).toEqual([expect.stringMatching(/^week-one\.xlsx, 30 Dec.*\(1 question\)$/u), expect.stringMatching(/^week-two\.xlsx, 30 Dec.*\(1 question\)$/u)]);
  });
});

describe('questions not yet finished', () => {
  const half = (unfinishedId: string, stem: string, itemId: string | null = null) => ({ unfinishedId, itemId, draft: { ...blankDraft('physics'), unfinishedId, stem }, updatedAt: '2026-01-01T00:00:00.000Z' });

  it('are listed apart, opened again, and deleted only after a second press; a change to a listed question is not listed twice', async () => {
    const user = userEvent.setup();
    const onOpenUnfinished = vi.fn();
    const { halves } = show({ unfinished: [half('h-1', 'Half a question'), half('h-2', 'A change', 'q1')] }, { onOpenUnfinished });
    const list = await screen.findByRole('region', { name: 'Not finished' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByText('You have not written a question yet.')).toBeNull();
    // the change is to a question this list does not have, so there are no rows, and no headings over none
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('0 questions')).toBeNull();
    await user.click(within(list).getByRole('button', { name: 'Keep writing: Half a question' }));
    expect(onOpenUnfinished).toHaveBeenCalledWith('h-1');
    await user.click(within(list).getByRole('button', { name: 'Delete: Half a question' }));
    expect(halves).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Delete it' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Not finished' })).toBeNull());
    expect(halves.map((one) => one.unfinishedId)).toEqual(['h-2']);
  });
});
