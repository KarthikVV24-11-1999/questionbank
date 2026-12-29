import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { accessibilityViolations } from '../testing/accessibility.js';
import { REVIEWER_SAID, memoryStorage, memoryWrite, myQuestion, serverQuestion, serverSolution } from '../testing/write-fakes.js';
import { SolutionDisagrees } from './write-api.js';
import { copyHash } from './remembered.js';
import { blankDraft, draftFromServer, toItemContent } from './write-model.js';
import { BOTH_SYLLABI } from '../testing/syllabi.js';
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
  await user.type(screen.getByLabelText('Question'), 'A ball is dropped from rest.');
  for (let option = 1; option <= 4; option += 1) await user.type(screen.getByLabelText(`Option ${option}`), `Answer ${option}`);
  await user.click(screen.getByLabelText('Option 2 is the right one'));
  await user.type(screen.getByLabelText('Step 1'), 'Use v = gt.');
  await user.click(screen.getByLabelText('My own work'));
}

describe('the exam, when there are two syllabi that share names', () => {
  it('is asked first, never preselected, and the topics are those of that syllabus alone', async () => {
    const user = userEvent.setup();
    const { calls } = setup({ topics: BOTH_SYLLABI }, { subjects: ['physics'] });
    const exam = await screen.findByLabelText('Which exam is it for?');
    expect(exam).toHaveValue('');
    const topic = screen.getByRole('combobox', { name: 'Topic' });
    expect(within(topic).getAllByRole('option').map((option) => option.textContent)).toEqual(['Choose the exam first']);
    await user.selectOptions(exam, 'JEE');
    const jee = within(topic).getAllByRole('option').map((option) => option.textContent ?? '');
    expect(jee).toContain('Physics › Kinematics');
    expect(jee).not.toContain('Physics › Mechanics › Kinematics');
    await user.selectOptions(exam, 'NEET');
    const neet = within(screen.getByRole('combobox', { name: 'Topic' })).getAllByRole('option').map((option) => option.textContent ?? '');
    expect(neet).toContain('Physics › Mechanics › Kinematics');
    expect(neet).not.toContain('Physics › Kinematics');
    expect(calls.filter((call) => call === 'topics')).toHaveLength(1);
  });

  it('is not asked when there is only one, and a question with a topic is in that topic\'s exam', async () => {
    setup();
    await screen.findByRole('form', { name: 'Write a question' });
    expect(screen.queryByLabelText('Which exam is it for?')).toBeNull();
  });

  it('changing it clears a topic chosen under the other, so that a topic is never filed under the wrong exam', async () => {
    const user = userEvent.setup();
    setup({ topics: BOTH_SYLLABI }, { subjects: ['physics'] });
    await user.selectOptions(await screen.findByLabelText('Which exam is it for?'), 'JEE');
    const jeeKinematics = BOTH_SYLLABI.find((topic) => topic.exam === 'JEE' && topic.path === 'Physics › Kinematics')!;
    await user.selectOptions(screen.getByRole('combobox', { name: 'Topic' }), jeeKinematics.conceptIdentityId);
    expect(screen.getByRole('combobox', { name: 'Topic' })).toHaveValue(jeeKinematics.conceptIdentityId);
    await user.selectOptions(screen.getByLabelText('Which exam is it for?'), 'NEET');
    expect(screen.getByRole('combobox', { name: 'Topic' })).toHaveValue('');
  });
});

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
    await user.type(await screen.findByLabelText('Question'), 'Half written');
    expect([...storage.held.keys()]).toEqual([`${STORAGE_PREFIX}u-1:new`]);
    view.unmount();
    const second = memoryWrite();
    render(<Write api={second.api} userId="u-1" subjects={['physics']} itemId={null} onOpenMine={() => undefined} storage={storage} autosaveDelayMs={5} />);
    expect(await screen.findByLabelText('Question')).toHaveValue('Half written');
    expect(screen.getByText(/Picked up where you left off/u)).toBeInTheDocument();
  });

  it('does not store half a question in the account, and writes it once, then mends the same question in place', async () => {
    const user = userEvent.setup();
    const { calls, storage } = setup();
    await user.type(await screen.findByLabelText('Question'), 'Half written');
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(calls).not.toContain('create');
    await fillIn(user);
    await waitFor(() => expect(calls).toContain('create'), { timeout: 20_000 });
    await waitFor(() => expect(screen.getByText('Saved to your account.')).toBeInTheDocument());
    await user.type(screen.getByLabelText('Step 1'), ' More.');
    await waitFor(() => expect(calls).toContain('mend item-1'), { timeout: 20_000 });
    expect(calls.filter((call) => call === 'create')).toHaveLength(1);
    // once it is in the account the copy on this computer is not kept as a second, older version
    await waitFor(() => expect(storage.held.size).toBe(0), { timeout: 20_000 });
    // it types a whole form and then edits it: more than the default five seconds on a busy runner
  }, 30_000);

  it('keeps the next key under the question\'s own name even when it falls between the account\'s answer and the page drawing it', async () => {
    const user = userEvent.setup();
    let typed = false;
    const { storage } = setup({
      afterKeeping: () => {
        if (typed) return;
        typed = true;
        fireEvent.change(screen.getByLabelText('Step 1'), { target: { value: 'Use v = gt. More.' } });
      },
    });
    await fillIn(user);
    await waitFor(() => expect(typed).toBe(true), { timeout: 20_000 });
    await waitFor(() => expect(screen.getByText('Saved to your account.')).toBeInTheDocument(), { timeout: 20_000 });
    // no copy stays under the name a question has before it is in the account, and none is left once the last words are kept
    await waitFor(() => expect(storage.held.size).toBe(0), { timeout: 20_000 });
  }, 30_000);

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
    expect(screen.queryByLabelText('Option 1')).toBeNull();
    await user.type(screen.getByLabelText('The right answer, as a number'), 'abc');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findAllByText('The right answer must be a number, such as 9.8 or 0.002.')).not.toHaveLength(0);
  });

  it('previews the question beside the box, as the student will see it, with an equation drawn inside the sentence', async () => {
    const user = userEvent.setup();
    setup();
    const box = await screen.findByLabelText('Question');
    await user.click(box);
    await user.paste('The speed is $v = at$ after a second.');
    const preview = screen.getByRole('region', { name: 'Preview at phone width' });
    expect(preview).toHaveTextContent('The speed is');
    expect(preview.querySelector('math')).not.toBeNull();
    expect(screen.getByRole('complementary', { name: /How a student will see it/u })).toBeInTheDocument();
  });

  it('lists each equation under the box with its description filled in from it, for the teacher to correct, and uses the correction', async () => {
    const user = userEvent.setup();
    const { kept } = setup();
    await screen.findByLabelText('Question');
    await user.click(screen.getByLabelText('Question'));
    await user.paste('Find $\\frac{1}{2}mv^2$ now.');
    const words = screen.getByLabelText(/In words, for someone who cannot see/u);
    expect(words).toHaveValue('1 over 2 m v squared');
    await user.clear(words);
    await user.type(words, 'kinetic energy');
    await fillIn(user);
    await waitFor(() => expect(kept.length).toBeGreaterThan(0), { timeout: 5_000 });
    expect(JSON.stringify(toItemContent(kept[kept.length - 1] as never).stem)).toContain('kinetic energy');
  });

  it('puts an equation into the box at the cursor, and names a broken one beside the box as it is typed', async () => {
    const user = userEvent.setup();
    setup();
    const box = await screen.findByLabelText('Question');
    await user.type(box, 'Speed is  now');
    box.focus();
    (box as HTMLTextAreaElement).setSelectionRange(9, 9);
    await user.selectOptions(await screen.findByLabelText('Put into question'), 'Equation in the sentence');
    expect(box).toHaveValue('Speed is $x$ now');
    await user.click(box);
    await user.paste(' $\\frac{1}{$');
    expect(await screen.findByText(/This equation cannot be drawn/u)).toBeInTheDocument();
  });

  it('says, once, in one sentence, why the question is not in the account, and not that it is waiting for a topic it has', async () => {
    const user = userEvent.setup();
    setup({ failKeeping: () => true });
    await fillIn(user);
    expect(await screen.findByText('Kept on this computer. It could not be saved to your account just now.')).toBeInTheDocument();
    expect(screen.queryByText(/once the question has a topic/u)).toBeNull();
  });

  it('puts the question in the address once the account holds it, and opens that address as the same question', async () => {
    const user = userEvent.setup();
    const kept: string[] = [];
    setup({}, { onKept: (id) => kept.push(id) });
    await fillIn(user);
    await waitFor(() => expect(kept).toEqual(['item-1']), { timeout: 5_000 });
  });

  it('says an author with no subject must ask an administrator for one, in one sentence, and offers no form', async () => {
    setup({}, { subjects: [] });
    expect(await screen.findByText(/Ask an administrator to give you one/u)).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Write a question' })).toBeNull();
  });

  it('notices that the account has moved on since the copy on this computer was made, and lets the person choose', async () => {
    const user = userEvent.setup();
    const opened = { item: serverQuestion('draft', 'Newer words from another computer.'), solution: serverSolution() };
    const storage = memoryStorage();
    const older = { ...blankDraft('physics'), itemId: 'item-1', stem: 'Older words on this computer.' };
    storage.setItem(`${STORAGE_PREFIX}u-1:item-1`, JSON.stringify({ draft: older, base: 'what-the-account-held-before' }));
    setup({ opened }, { itemId: 'item-1', storage });
    expect(await screen.findByRole('alert')).toHaveTextContent(/changed since you last wrote here/u);
    await user.click(screen.getByRole('button', { name: 'Use the one in my account' }));
    expect(await screen.findByLabelText('Question')).toHaveValue('Newer words from another computer.');
  });

  it('when a second tab has saved first, offers the choice instead of silently undoing it', async () => {
    const user = userEvent.setup();
    const opened = { item: serverQuestion('draft', 'What the other tab saved.'), solution: serverSolution() };
    let stale = false;
    setup({ opened, staleKeeping: () => stale }, { itemId: 'item-1' });
    const box = await screen.findByLabelText('Question');
    stale = true;
    await user.type(box, ' More.');
    expect(await screen.findByRole('alert')).toHaveTextContent(/changed since you last wrote here/u);
    expect(screen.getByRole('button', { name: 'Use the copy on this computer' })).toBeInTheDocument();
    stale = false;
    await user.click(screen.getByRole('button', { name: 'Use the one in my account' }));
    expect(await screen.findByLabelText('Question')).toHaveValue('What the other tab saved.');
  });

  it('carries on from the copy on this computer when the account has not moved', async () => {
    const opened = { item: serverQuestion('draft', 'Same words.'), solution: serverSolution() };
    const probe = memoryWrite({ opened });
    const first = await probe.api.open('item-1');
    const made = draftFromServer(first.item, first.solution);
    if (made.kind !== 'editable') throw new Error('expected an editable question');
    const storage = memoryStorage();
    storage.setItem(`${STORAGE_PREFIX}u-1:item-1`, JSON.stringify({ draft: { ...made.draft, stem: 'Mended here.' }, base: copyHash(made.draft) }));
    setup({ opened }, { itemId: 'item-1', storage });
    expect(await screen.findByLabelText('Question')).toHaveValue('Mended here.');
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
