import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { accessibilityViolations } from '../testing/accessibility.js';
import { approvedQuestion, memoryPublish } from '../testing/review-fakes.js';
import { serverSolution, TOPICS } from '../testing/write-fakes.js';
import { Publish } from './Publish.js';

const two = [approvedQuestion('a', 'The oldest question.'), approvedQuestion('b', 'The newer question.')];

describe('Publish', () => {
  it('lists what is approved, oldest first, drawn, with its topic, who approved it and how long ago, and says plainly when nothing is', async () => {
    const { api, stepUp } = memoryPublish({ items: two });
    const { unmount } = render(<Publish api={api} stepUp={stepUp} topics={async () => TOPICS} />);
    const rows = await screen.findAllByRole('row', { name: /question\.$/u });
    expect(rows.map((one) => one.getAttribute('aria-label'))).toEqual(['1. The oldest question.', '2. The newer question.']);
    await waitFor(() => expect(within(rows[0]!).getAllByRole('cell')[1]).toHaveTextContent('JEE: Physics'));
    expect(within(rows[0]!).getByRole('rowheader')).toHaveTextContent('The oldest question.');
    expect(within(rows[0]!).getByText('ravi@school.test')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('2 hours ago')).toBeInTheDocument();
    unmount();
    render(<Publish api={memoryPublish().api} stepUp={stepUp} />);
    expect(await screen.findByText('Nothing is waiting to be published.')).toBeInTheDocument();
  });

  it('opens a question as a student sees it, with its answer and solution', async () => {
    const user = userEvent.setup();
    const { api, stepUp } = memoryPublish({ items: two });
    render(<Publish api={api} stepUp={stepUp} />);
    await user.click(await screen.findByRole('button', { name: 'Open: 1. The oldest question.' }));
    const student = await screen.findByRole('region', { name: 'As a student sees it: 1. The oldest question.' });
    expect(student).toHaveTextContent('The oldest question.');
    expect(await screen.findByText('Use v = gt.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'The right answer' }).nextElementSibling).toHaveTextContent('Option 2');
  });

  it('asks for the password when it is needed, and then publishes the same question', async () => {
    const user = userEvent.setup();
    const fake = memoryPublish({ items: two, needPassword: true });
    render(<Publish api={fake.api} stepUp={fake.stepUp} />);
    await user.click(await screen.findByRole('button', { name: 'Publish: 2. The newer question.' }));
    const check = await screen.findByRole('form', { name: 'Password check' });
    await user.type(within(check).getByLabelText('Your password'), 'wrong');
    await user.click(within(check).getByRole('button', { name: 'Go on' }));
    expect(await screen.findByText('That password is not right.')).toBeInTheDocument();
    await user.clear(within(check).getByLabelText('Your password'));
    await user.type(within(check).getByLabelText('Your password'), 'right');
    await user.click(within(check).getByRole('button', { name: 'Go on' }));
    expect(await screen.findByText('Published: The newer question.')).toBeInTheDocument();
    expect(fake.calls.filter((call) => call.startsWith('publish'))).toEqual(['publish b', 'publish b']);
    expect(screen.queryByRole('form', { name: 'Password check' })).toBeNull();
    expect(screen.queryByRole('row', { name: '2. The newer question.' })).toBeNull();
  });

  it('says a refusal as a sentence and keeps the question in the list', async () => {
    const user = userEvent.setup();
    const fake = memoryPublish({ items: two, refuseWith: new Error('The solution gives a different final answer from the one marked right, so it cannot be published.') });
    render(<Publish api={fake.api} stepUp={fake.stepUp} />);
    await user.click(await screen.findByRole('button', { name: 'Publish: 1. The oldest question.' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('cannot be published');
    expect(screen.getByRole('row', { name: '1. The oldest question.' })).toBeInTheDocument();
  });

  it('lets Content operations send an approved question back with a reason and a comment, so that none is left that can neither be published nor changed', async () => {
    const user = userEvent.setup();
    const fake = memoryPublish({ items: two });
    render(<Publish api={fake.api} stepUp={fake.stepUp} />);
    await user.click(await screen.findByRole('button', { name: 'Send back to the author: 1. The oldest question.' }));
    const form = screen.getByRole('form', { name: 'Send back: 1. The oldest question.' });
    expect(within(form).queryByRole('option', { name: 'It is outside the syllabus.' })).toBeNull();
    await user.click(within(form).getByRole('button', { name: 'Send it back' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose the reason and write a comment');
    await user.selectOptions(within(form).getByLabelText('Why?'), 'KEY_WRONG');
    await user.type(within(form).getByLabelText('Your comment for the author'), 'Option 3 is right.');
    await user.click(within(form).getByRole('button', { name: 'Send it back' }));
    expect(await screen.findByText('Sent back to the author: The oldest question.')).toBeInTheDocument();
    expect(fake.calls).toContain('sendBack a KEY_WRONG Option 3 is right.');
  });

  it('has nothing an accessibility check can find, with a question open and with the password asked for', async () => {
    const user = userEvent.setup();
    const fake = memoryPublish({ items: two, needPassword: true });
    const { container } = render(<Publish api={fake.api} stepUp={fake.stepUp} />);
    await user.click(await screen.findByRole('button', { name: 'Open: 1. The oldest question.' }));
    await user.click(screen.getByRole('button', { name: 'Publish: 1. The oldest question.' }));
    await screen.findByRole('form', { name: 'Password check' });
    expect(await accessibilityViolations(container)).toEqual([]);
  });

  it('publishes once however many times Publish is pressed, and checks the password once', async () => {
    const user = userEvent.setup();
    const fake = memoryPublish({ items: two });
    let letGo: () => void = () => undefined;
    const slow = { ...fake.api, publish: (...args: Parameters<typeof fake.api.publish>) => new Promise<void>((done) => { letGo = () => void fake.api.publish(...args).then(done); }) };
    render(<Publish api={slow} stepUp={fake.stepUp} />);
    await user.dblClick(await screen.findByRole('button', { name: 'Publish: 1. The oldest question.' }));
    letGo();
    expect(await screen.findByText('Published: The oldest question.')).toBeInTheDocument();
    expect(fake.calls.filter((one) => one.startsWith('publish'))).toHaveLength(1);
  });

  it('checks the password once when Go on is pressed twice', async () => {
    const user = userEvent.setup();
    const fake = memoryPublish({ items: two, needPassword: true });
    let checks = 0;
    let letGo: () => void = () => undefined;
    const stepUp = (password: string) => new Promise<void>((done) => { checks += 1; letGo = () => void fake.stepUp(password).then(done); });
    render(<Publish api={fake.api} stepUp={stepUp} />);
    await user.click(await screen.findByRole('button', { name: 'Publish: 1. The oldest question.' }));
    await user.type(await screen.findByLabelText('Your password'), 'right');
    await user.dblClick(screen.getByRole('button', { name: 'Go on' }));
    letGo();
    await waitFor(() => expect(checks).toBe(1));
  });

  it('shows each question only its own solution, however late an answer arrives', async () => {
    const user = userEvent.setup();
    const fake = memoryPublish({ items: two });
    const waiting = new Map<string, (text: string) => void>();
    const solutionSaying = (text: string) => {
      const base = serverSolution();
      return { ...base, content: { ...base.content, steps: [{ ...base.content.steps[0]!, body: { schemaVersion: 1, blocks: [{ kind: 'PARAGRAPH', inlines: [{ kind: 'TEXT', value: text, marks: [] }] }] } as never }] } };
    };
    const slow = { ...fake.api, solution: (itemId: string) => new Promise<ReturnType<typeof solutionSaying>>((done) => waiting.set(itemId, (text) => done(solutionSaying(text)))) };
    render(<Publish api={slow} stepUp={fake.stepUp} />);
    await user.click(await screen.findByRole('button', { name: 'Open: 1. The oldest question.' }));
    await user.click(screen.getByRole('button', { name: 'Open: 2. The newer question.' }));
    waiting.get('b')!('Solution of the newer one.');
    expect(await screen.findByText('Solution of the newer one.')).toBeInTheDocument();
    waiting.get('a')!('Solution of the oldest one.');
    await waitFor(() => expect(screen.queryByText('Loading the solution…')).toBeNull());
    expect(screen.queryByText('Solution of the oldest one.')).toBeNull();
    expect(screen.getByText('Solution of the newer one.')).toBeInTheDocument();
  });

  it('shows the topic and the difficulty of an opened question', async () => {
    const user = userEvent.setup();
    const { api, stepUp } = memoryPublish({ items: two });
    render(<Publish api={api} stepUp={stepUp} topics={async () => TOPICS} />);
    await user.click(await screen.findByRole('button', { name: 'Open: 1. The oldest question.' }));
    const about = await screen.findByLabelText('About this question');
    await waitFor(() => expect(about).toHaveTextContent('Physics › Mechanics › Kinematics'));
    expect(about).toHaveTextContent('Medium');
  });

  it('publishes the ticked ones behind one password, and says which were published', async () => {
    const user = userEvent.setup();
    const { api, calls, stepUp } = memoryPublish({ items: [...two, approvedQuestion('c', 'A third question.')], needPassword: true });
    render(<Publish api={api} stepUp={stepUp} />);
    await user.click(await screen.findByLabelText('Tick: 1. The oldest question.'));
    await user.click(screen.getByLabelText('Tick: 3. A third question.'));
    await user.click(screen.getByRole('button', { name: 'Publish the 2 ticked' }));
    await user.type(await screen.findByLabelText('Your password'), 'right');
    await user.click(screen.getByRole('button', { name: 'Go on' }));
    expect(await screen.findByText('Published 2.')).toBeInTheDocument();
    expect(calls.filter((one) => one.startsWith('stepUp'))).toHaveLength(1);
    expect(calls.filter((one) => one.startsWith('publish'))).toEqual(['publish a', 'publish a', 'publish c']);
    expect(screen.queryByRole('row', { name: /The oldest question/u })).toBeNull();
    expect(screen.getByRole('row', { name: /The newer question/u })).toBeInTheDocument();
  });

  it('names a ticked question that could not be published and publishes the rest', async () => {
    const user = userEvent.setup();
    const fake = memoryPublish({ items: two });
    const api = { ...fake.api, publish: async (itemId: string, versionId: string) => (itemId === 'a' ? Promise.reject(new Error('This question has no worked solution, so it cannot be published.')) : fake.api.publish(itemId, versionId)) };
    render(<Publish api={api} stepUp={fake.stepUp} />);
    await user.click(await screen.findByRole('button', { name: 'Tick all' }));
    await user.click(screen.getByRole('button', { name: 'Publish the 2 ticked' }));
    expect(await screen.findByText(/Published 1\. 1 not published: The oldest question\. — This question has no worked solution/u)).toBeInTheDocument();
  });

  it('publishes nothing when nothing is ticked, and unticks all when all are ticked', async () => {
    const user = userEvent.setup();
    const { api, calls, stepUp } = memoryPublish({ items: two });
    render(<Publish api={api} stepUp={stepUp} />);
    expect(await screen.findByRole('button', { name: 'Publish the 0 ticked' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Tick all' }));
    await user.click(screen.getByRole('button', { name: 'Untick all' }));
    expect(screen.getByRole('button', { name: 'Publish the 0 ticked' })).toBeDisabled();
    expect(calls.filter((one) => one.startsWith('publish'))).toEqual([]);
  });
});

describe('what is already live', () => {
  const live = [{ ...approvedQuestion('a', 'A ball is thrown up.'), lifecycleState: 'published' as const }, { ...approvedQuestion('b', 'A gas is heated.'), lifecycleState: 'published' as const }];
  const openTab = async (fake: ReturnType<typeof memoryPublish>) => {
    const user = userEvent.setup();
    render(<Publish api={fake.api} stepUp={fake.stepUp} />);
    await user.click(await screen.findByRole('button', { name: 'Published' }));
    await screen.findByText('2 questions');
    return user;
  };

  it('finds a live question by its words', async () => {
    const fake = memoryPublish({ live });
    const user = await openTab(fake);
    await user.type(screen.getByRole('searchbox', { name: 'Find by words in the question' }), 'gas{Enter}');
    expect(await screen.findByText('1 question')).toBeInTheDocument();
    expect(screen.getAllByRole('rowheader').map((one) => one.textContent)).toEqual(['A gas is heated.']);
    await user.clear(screen.getByRole('searchbox'));
    await user.type(screen.getByRole('searchbox'), 'nothing like it{Enter}');
    expect(await screen.findByText('No published question holds those words.')).toBeInTheDocument();
  });

  it('narrows to a subject, then to a chapter with every topic under it', async () => {
    const fake = memoryPublish({ live });
    const user = userEvent.setup();
    render(<Publish api={fake.api} stepUp={fake.stepUp} topics={async () => TOPICS} />);
    await user.click(await screen.findByRole('button', { name: 'Published' }));
    const chapter = await screen.findByRole('combobox', { name: 'Chapter or topic' });
    expect(chapter).toBeDisabled();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Subject' }), 'physics');
    await waitFor(() => expect(fake.calls.at(-1)).toBe('live |0|physics'));
    await user.selectOptions(chapter, 'c-mech');
    await waitFor(() => expect(fake.calls.at(-1)).toBe('live |0|physics|c-mech c-kin'));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Subject' }), '');
    await waitFor(() => expect(fake.calls.at(-1)).toBe('live |0'));
  });

  it('asks for the password over the page: Tab stays in it, Escape puts it away, and nothing is done', async () => {
    const fake = memoryPublish({ live, needPassword: true });
    const user = await openTab(fake);
    await user.click(screen.getByRole('button', { name: 'Retire: A gas is heated.' }));
    await user.type(screen.getByLabelText('Why is it being retired? It will not be shown again.'), 'Wrong.');
    await user.click(screen.getByRole('button', { name: 'Retire it' }));
    const dialog = await screen.findByRole('dialog', { name: 'Check it is you' });
    expect(within(dialog).getByLabelText('Your password')).toHaveFocus();
    await user.tab({ shift: true });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.tab();
    expect(within(dialog).getByLabelText('Your password')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fake.calls.filter((one) => one.startsWith('stepUp'))).toEqual([]);
    expect(screen.getByRole('button', { name: 'Retire it' })).toBeInTheDocument();
  });

  it('stops one only with a reason and the password, and then offers to show it again', async () => {
    const fake = memoryPublish({ live, needPassword: true });
    const user = await openTab(fake);
    await user.click(screen.getByRole('button', { name: 'Stop showing to students: A ball is thrown up.' }));
    const form = screen.getByRole('form', { name: 'Stop showing to students: A ball is thrown up.' });
    await user.click(within(form).getByRole('button', { name: 'Stop showing it' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Write the reason first.');
    expect(fake.calls.filter((call) => call.startsWith('stop'))).toEqual([]);
    await user.type(within(form).getByRole('textbox'), 'The key is wrong.');
    await user.click(within(form).getByRole('button', { name: 'Stop showing it' }));
    const check = await screen.findByRole('form', { name: 'Password check' });
    await user.type(within(check).getByLabelText('Your password'), 'right{Enter}');
    expect(await screen.findByText('Students are no longer shown it: A ball is thrown up.')).toBeInTheDocument();
    expect(fake.calls).toContain('stop a The key is wrong.');
    expect(await screen.findByRole('button', { name: 'Show to students again: A ball is thrown up.' })).toBeInTheDocument();
    expect(screen.getByText('Stopped: students are not shown it')).toBeInTheDocument();
  });

  it('retires one, which then leaves the list', async () => {
    const fake = memoryPublish({ live });
    const user = await openTab(fake);
    await user.click(screen.getByRole('button', { name: 'Retire: A gas is heated.' }));
    await user.type(screen.getByRole('textbox'), 'Replaced.');
    await user.click(screen.getByRole('button', { name: 'Retire it' }));
    expect(await screen.findByText('Retired: A gas is heated.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('row', { name: 'A gas is heated.' })).toBeNull());
    expect(await accessibilityViolations(document.body)).toEqual([]);
  });
});
