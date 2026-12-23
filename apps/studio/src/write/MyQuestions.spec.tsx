import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { accessibilityViolations } from '../testing/accessibility.js';
import { REVIEWER_SAID, memoryWrite, myQuestion } from '../testing/write-fakes.js';
import { MyQuestions, PAGE_SIZE } from './MyQuestions.js';

const show = (items: Parameters<typeof memoryWrite>[0] = {}, handlers: { onOpen?: (id: string) => void; onWrite?: () => void; upload?: string | null } = {}) => {
  const fake = memoryWrite(items);
  const view = render(<MyQuestions api={fake.api} userId="u-1" upload={handlers.upload ?? null} onOpen={handlers.onOpen ?? (() => undefined)} onWrite={handlers.onWrite ?? (() => undefined)} />);
  return { ...fake, view };
};

describe('the list of a teacher\'s own questions', () => {
  it('says where each question stands, in words, and offers each the one thing that can be done with it', async () => {
    show({ items: [myQuestion('draft', undefined, 'q1', 'A draft'), myQuestion('in_review', undefined, 'q2', 'Waiting one'), myQuestion('changes_requested', REVIEWER_SAID, 'q3', 'Sent back'), myQuestion('approved', undefined, 'q4', 'Approved one'), myQuestion('published', undefined, 'q5', 'Live one')] });
    const rows = await screen.findAllByRole('listitem');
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
    render(<MyQuestions api={fake.api} userId="u-1" onOpen={() => undefined} onWrite={() => undefined} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not reach');
  });

  it('has nothing an accessibility check can find', async () => {
    const { view } = show({ items: [myQuestion('changes_requested', REVIEWER_SAID), myQuestion('in_review', undefined, 'q2')] });
    await screen.findAllByRole('listitem');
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
      expect(screen.getAllByRole('listitem')).toHaveLength(4);
      await user.selectOptions(screen.getByLabelText('Which questions'), screen.getByRole('option', { name: /Upload of .* \(2 questions\)/u }));
      expect(screen.getAllByRole('listitem').map((one) => within(one).getByRole('heading').textContent)).toEqual(['Uploaded first', 'Uploaded second']);
      await user.selectOptions(screen.getByLabelText('Where they stand'), 'in_review');
      expect(screen.getAllByRole('listitem').map((one) => within(one).getByRole('heading').textContent)).toEqual(['Uploaded second']);
      await user.selectOptions(screen.getByLabelText('Which questions'), 'none');
      expect(screen.queryAllByRole('listitem')).toEqual([]);
      expect(screen.getByRole('status')).toHaveTextContent('0 questions');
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
      expect(screen.getAllByRole('listitem')).toHaveLength(PAGE_SIZE);
      expect(screen.getByRole('status')).toHaveTextContent(`${PAGE_SIZE + 5} questions, 1 to ${PAGE_SIZE} shown`);
      expect(screen.getByRole('button', { name: 'Earlier ones' })).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'Later ones' }));
      expect(screen.getAllByRole('listitem')).toHaveLength(5);
      expect(screen.getByRole('button', { name: 'Later ones' })).toBeDisabled();
    });

    it('can all be sent for review at once: the ready ones go, and those that are not are named with why', async () => {
      const user = userEvent.setup();
      const fake = memoryWrite({ items: [fromUpload('draft', 'a1', 'Ready one', 'batch-1'), fromUpload('draft', 'a2', 'Not ready one', 'batch-1'), fromUpload('in_review', 'a3', 'Already sent', 'batch-1'), fromUpload('draft', 'b1', 'Another file', 'batch-2')] });
      const api = { ...fake.api, send: async (itemId: string) => (fake.calls.push(`send ${itemId}`), itemId === 'a2' ? Promise.reject(new Error('The question needs its worked solution before it can be sent.')) : undefined) };
      render(<MyQuestions api={api} userId="u-1" upload="batch-1" onOpen={() => undefined} onWrite={() => undefined} />);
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
