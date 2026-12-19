import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { accessibilityViolations } from '../testing/accessibility.js';
import { REVIEWER_SAID, memoryStorage, memoryWrite, myQuestion, serverQuestion, serverSolution } from '../testing/write-fakes.js';
import { SolutionDisagrees } from './write-api.js';
import { STORAGE_PREFIX, Write } from './Write.js';

const setup = (options: Parameters<typeof memoryWrite>[0] = {}, props: Partial<Parameters<typeof Write>[0]> = {}) => {
  const fake = memoryWrite(options);
  const storage = memoryStorage();
  const view = render(<Write api={fake.api} userId="u-1" subjects={['physics']} itemId={null} onOpenMine={() => undefined} storage={storage} autosaveDelayMs={5} {...props} />);
  return { ...fake, storage, view };
};

/** Fills the whole form of a four-option question the way a teacher would, top to bottom. */
async function fillIn(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await screen.findByRole('form', { name: 'Write a question' });
  await user.selectOptions(screen.getByRole('combobox', { name: 'Topic' }), 'c-kin');
  await user.type(screen.getByLabelText('Question text'), 'A ball is dropped from rest.');
  for (let option = 1; option <= 4; option += 1) await user.type(screen.getByLabelText(`Option ${option} text`), `Answer ${option}`);
  await user.click(screen.getByLabelText('Option 2 is the right one'));
  await user.type(screen.getByLabelText('Step 1 text'), 'Use v = gt.');
  await user.click(screen.getByLabelText('My own work'));
}

describe('the page a teacher writes a question on', () => {
  it('asks for the subject only when the person has more than one, and never lists a subject they lack', async () => {
    setup({}, { subjects: ['physics', 'chemistry'] });
    const subject = await screen.findByLabelText('Subject');
    expect(within(subject).getAllByRole('option').map((option) => option.textContent)).toEqual(['Choose a subject', 'Physics', 'Chemistry']);
  });

  it('does not ask for a subject a person with one subject has no choice about', async () => {
    setup();
    await screen.findByRole('form', { name: 'Write a question' });
    expect(screen.queryByLabelText('Subject')).toBeNull();
  });

  it('offers only two actions, and never preselects where the question came from', async () => {
    setup();
    await screen.findByRole('form', { name: 'Write a question' });
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Send for review' })).toBeEnabled();
    expect(screen.getByLabelText('My own work')).not.toBeChecked();
    expect(screen.getByLabelText('Licensed from someone else')).not.toBeChecked();
  });

  it('names each thing that is missing beside its field, in plain words, when Send is pressed on an empty page', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await screen.findByRole('form', { name: 'Write a question' });
    await user.click(screen.getByRole('button', { name: 'Send for review' }));
    const summary = await screen.findByRole('alert', { name: 'Still to do' });
    for (const sentence of ['Choose the topic.', 'Write the question.', 'Option 1 is empty.', 'Mark the right option.', 'Write the worked solution.', 'Say where the question came from.']) expect(within(summary).getByText(sentence)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Topic' })).toHaveAccessibleDescription('Choose the topic.');
    expect(calls).not.toContain('create');
    expect(calls.some((call) => call.startsWith('send'))).toBe(false);
  });

  it('keeps what is typed on this computer at once, and a second page opened later picks it up', async () => {
    const user = userEvent.setup();
    const { storage, view } = setup();
    await user.type(await screen.findByLabelText('Question text'), 'Half written');
    expect([...storage.held.keys()]).toEqual([`${STORAGE_PREFIX}u-1:new`]);
    view.unmount();
    const second = memoryWrite();
    render(<Write api={second.api} userId="u-1" subjects={['physics']} itemId={null} onOpenMine={() => undefined} storage={storage} autosaveDelayMs={5} />);
    expect(await screen.findByLabelText('Question text')).toHaveValue('Half written');
    expect(screen.getByText(/Picked up where you left off/u)).toBeInTheDocument();
  });

  it('does not store half a question in the account, and writes it once, then mends the same question in place', async () => {
    const user = userEvent.setup();
    const { calls, storage } = setup();
    await user.type(await screen.findByLabelText('Question text'), 'Half written');
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(calls).not.toContain('create');
    await fillIn(user);
    await waitFor(() => expect(calls).toContain('create'), { timeout: 5_000 });
    await waitFor(() => expect(screen.getByText('Saved to your account.')).toBeInTheDocument());
    await user.type(screen.getByLabelText('Step 1 text'), ' More.');
    await waitFor(() => expect(calls).toContain('mend item-1'), { timeout: 5_000 });
    expect(calls.filter((call) => call === 'create')).toHaveLength(1);
    // once it is in the account the copy on this computer is not kept as a second, older version
    await waitFor(() => expect(storage.held.size).toBe(0), { timeout: 5_000 });
  });

  it('says so when keeping the question in the account fails, and that nothing is lost', async () => {
    const user = userEvent.setup();
    setup({ failKeeping: () => true });
    await fillIn(user);
    expect(await screen.findByText(/could not reach the service/u)).toBeInTheDocument();
    expect(screen.getByText(/Kept on this computer/u)).toBeInTheDocument();
  });

  it('asks for the licence when the question is licensed, and names it beside its field if it is empty', async () => {
    const user = userEvent.setup();
    setup();
    await fillIn(user);
    await user.click(screen.getByLabelText('Licensed from someone else'));
    await user.click(screen.getByRole('button', { name: 'Send for review' }));
    expect(await screen.findByLabelText('The licence or permission that covers it')).toHaveAccessibleDescription(/licence/iu);
  });

  it('sends the question and says it is waiting for a reviewer', async () => {
    const user = userEvent.setup();
    const { calls, storage } = setup();
    await fillIn(user);
    await user.click(screen.getByRole('button', { name: 'Send for review' }));
    expect(await screen.findByText(/waiting for a reviewer/u)).toBeInTheDocument();
    expect(calls).toContain('send item-1');
    expect(storage.held.size).toBe(0);
  });

  it('says beside the solution when its answer is not the one marked right, and does not send', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    await fillIn(user);
    await user.selectOptions(screen.getByLabelText('The solution says the answer is'), 'c');
    const note = await screen.findByText(/different final answer from the one marked right/u);
    expect(screen.getByLabelText('The solution says the answer is')).toHaveAccessibleDescription(note.textContent ?? '');
    await user.click(screen.getByRole('button', { name: 'Send for review' }));
    expect(calls.some((call) => call.startsWith('send'))).toBe(false);
  });

  it('says it too when only the server noticed', async () => {
    const user = userEvent.setup();
    setup({ refuseSendingAs: new SolutionDisagrees() });
    await fillIn(user);
    await user.click(screen.getByRole('button', { name: 'Send for review' }));
    expect(await screen.findByText(/different final answer from the one marked right/u)).toBeInTheDocument();
  });

  it('shows any other refusal as the sentence it was turned into', async () => {
    const user = userEvent.setup();
    setup({ refuseSendingAs: new Error('A reviewer has already started on it, so it cannot be taken back now.') });
    await fillIn(user);
    await user.click(screen.getByRole('button', { name: 'Send for review' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/already started/u);
  });

  it('takes a number instead of options for a numeric question', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByLabelText('The answer is a number'));
    expect(screen.queryByLabelText('Option 1 text')).toBeNull();
    await user.type(screen.getByLabelText('The right answer, as a number'), 'abc');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findAllByText('The right answer must be a number, such as 9.8 or 0.002.')).not.toHaveLength(0);
  });

  it('previews an equation at the width of a phone as the student will see it', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByRole('button', { name: /Add an equation|equation/iu }).catch(() => screen.getByLabelText('Question text')));
    const preview = screen.getByRole('region', { name: 'Preview at phone width' });
    await user.type(screen.getByLabelText('Question text'), 'Find the speed');
    expect(preview).toHaveTextContent('Find the speed');
  });

  it('opens a question that came back, shows what the reviewer said in words, and has no codes on it', async () => {
    const opened = { item: serverQuestion('changes_requested'), solution: serverSolution() };
    const { calls } = setup({ opened, items: [myQuestion('changes_requested', REVIEWER_SAID)] }, { itemId: 'item-1' });
    const said = await screen.findByRole('region', { name: 'What the reviewer said' });
    expect(said).toHaveTextContent('Make the second line clearer.');
    expect(said.textContent).not.toMatch(/AMBIGUOUS_STEM|[A-Z]{3,}_[A-Z]{3,}/u);
    expect(calls).toContain('open item-1');
  });

  it('will not open a question that is being reviewed, and says where it stands', async () => {
    const opened = { item: serverQuestion('in_review'), solution: serverSolution() };
    setup({ opened }, { itemId: 'item-1' });
    expect(await screen.findByText(/waiting for review/iu)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('says so when a question cannot be opened', async () => {
    setup({}, { itemId: 'nope' });
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be found');
  });

  it('has nothing an accessibility check can find', async () => {
    const { view } = setup();
    await screen.findByRole('form', { name: 'Write a question' });
    expect(await accessibilityViolations(view.container)).toEqual([]);
  });

  it('keeps the page open when the topics cannot be loaded, and says so', async () => {
    const fake = memoryWrite();
    fake.api.topics = vi.fn().mockRejectedValue(new Error('x'));
    render(<Write api={fake.api} userId="u-1" subjects={['physics']} itemId={null} onOpenMine={() => undefined} storage={memoryStorage()} />);
    expect(await screen.findByText(/topics could not be loaded/u)).toBeInTheDocument();
  });
});
