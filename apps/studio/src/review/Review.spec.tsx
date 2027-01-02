import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { accessibilityViolations } from '../testing/accessibility.js';
import { GONE, memoryReview, toReview } from '../testing/review-fakes.js';
import { ClaimGone } from './review-api.js';
import { TOPICS } from '../testing/write-fakes.js';
import { Review } from './Review.js';
import { whereFrom } from '../questions/QuestionView.js';

const NO_CODES = /[A-Z]{3,}_[A-Z]{3,}|DUPLICATE\b|\bR-\d+/u;

describe('Review', () => {
  const main = () => screen.findByRole('button', { name: 'Review the next question' });

  it('says how many wait, by subject, before anything is pressed, and takes the oldest across them with one button', async () => {
    const user = userEvent.setup();
    const fake = memoryReview({
      waiting: { total: 6, subjects: [{ subject: 'physics', waiting: 4, held: false, oldestSince: '2026-02-02T00:00:00.000Z' }, { subject: 'chemistry', waiting: 2, held: false, oldestSince: '2026-01-01T00:00:00.000Z' }] },
    });
    render(<Review api={fake.api} subjects={['physics', 'chemistry']} />);
    expect(await screen.findByText('6 questions are waiting for you: Physics 4, Chemistry 2.')).toBeInTheDocument();
    expect(fake.calls).toEqual([]);
    await user.click(await main());
    await screen.findByRole('region', { name: 'The question as a student sees it' });
    expect(fake.calls[0]).toBe('claim chemistry');
  });

  it('keeps to one subject when that is chosen, and prefers a question already held', async () => {
    const user = userEvent.setup();
    const counts = { total: 3, subjects: [{ subject: 'physics', waiting: 2, held: false, oldestSince: '2026-01-01T00:00:00.000Z' }, { subject: 'chemistry', waiting: 1, held: true, oldestSince: '2026-02-01T00:00:00.000Z' }] };
    const held = memoryReview({ waiting: counts });
    const { unmount } = render(<Review api={held.api} subjects={['physics', 'chemistry']} />);
    await user.click(await main());
    await screen.findByRole('region', { name: 'The question as a student sees it' });
    expect(held.calls[0]).toBe('claim chemistry');
    unmount();
    const chosen = memoryReview({ waiting: counts });
    render(<Review api={chosen.api} subjects={['physics', 'chemistry']} />);
    await user.click(await screen.findByRole('button', { name: 'Physics (2)' }));
    await user.click(await main());
    await screen.findByRole('region', { name: 'The question as a student sees it' });
    expect(chosen.calls[0]).toBe('claim physics');
  });

  it('says when nothing is waiting, and that new ones appear when teachers send them', async () => {
    render(<Review api={memoryReview({ nothing: true }).api} subjects={['physics']} />);
    expect(await screen.findByText('Nothing is waiting for you to review. New questions appear here when teachers send them.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Review the next question' })).toBeNull();
  });

  it('can still be used when the counts cannot be read', async () => {
    const user = userEvent.setup();
    const fake = memoryReview({ waiting: new Error('down') });
    render(<Review api={fake.api} subjects={['physics']} />);
    expect(await screen.findByText('How many are waiting could not be read.')).toBeInTheDocument();
    await user.click(await main());
    expect(await screen.findByRole('region', { name: 'The question as a student sees it' })).toBeInTheDocument();
  });

  it('opens the next question by itself after a decision, with what was done said above it', async () => {
    const user = userEvent.setup();
    const second = toReview([], 'A second question.');
    const fake = memoryReview({ queue: [toReview(), { ...second, claim: { ...second.claim, assignmentId: 'as-2', itemVersionId: 'ver-2' } }] });
    const onPublish = vi.fn();
    const onWaiting = vi.fn();
    render(<Review api={fake.api} subjects={['physics']} onPublish={onPublish} onWaiting={onWaiting} />);
    await user.click(await main());
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('A second question.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'The question, with the right answer marked' })).toHaveFocus();
    expect(screen.getByText('Approved. It’s ready to publish.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Go to Publish' }));
    expect(onPublish).toHaveBeenCalled();
    expect(onWaiting.mock.calls.at(-1)).toEqual([1]);
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(/Nothing is waiting for you to review/u)).toBeInTheDocument();
  });

  it('skips a question without being handed it again, and offers to look again when all were skipped', async () => {
    const user = userEvent.setup();
    const fake = memoryReview();
    render(<Review api={fake.api} subjects={['physics']} />);
    await user.click(await main());
    await user.click(await screen.findByRole('button', { name: 'Skip this one' }));
    expect(await screen.findByText('You have skipped everything waiting here.')).toBeInTheDocument();
    expect(fake.calls).toEqual(['claim physics', 'read', 'release', 'claim physics without ver-1']);
    await user.click(screen.getByRole('button', { name: 'Look at them again' }));
    expect(await screen.findByRole('region', { name: 'The question as a student sees it' })).toBeInTheDocument();
  });

  it('says how much longer the question is held', async () => {
    const user = userEvent.setup();
    const item = toReview();
    render(<Review api={memoryReview({ held: { ...item, claim: { ...item.claim, leaseExpiresAt: new Date(Date.now() + 29.5 * 60_000).toISOString() } } }).api} subjects={['physics']} />);
    await user.click(await main());
    expect(await screen.findByText('Held for you for the next 30 minutes.')).toBeInTheDocument();
  });

  it('tells a reviewer with no subject to ask an administrator, and offers no button', () => {
    render(<Review api={memoryReview().api} subjects={[]} />);
    expect(screen.getByText(/Ask an administrator to give you one/u)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the question as a student sees it, the answer, the solution, why a wrong option tempts, where it came from, and the likely copies beside it', async () => {
    const user = userEvent.setup();
    const copy = { itemId: 'other', itemVersionId: 'ov', version: toReview().version };
    render(<Review api={memoryReview({ held: toReview([copy]) }).api} subjects={['physics']} />);
    await user.click(await main());
    const student = await screen.findByRole('region', { name: 'The question as a student sees it' });
    expect(student).toHaveTextContent('A ball is dropped from rest.');
    expect(within(student).getAllByRole('listitem')).toHaveLength(4);
    const options = within(student).getAllByRole('listitem');
    expect(options[1]).toHaveTextContent('The right answer');
    expect(options[0]).toHaveTextContent('Why it tempts: Forgot the ball starts at rest.');
    expect(options[0]).not.toHaveTextContent('The right answer');
    expect(screen.queryByRole('heading', { name: 'The right answer' })).toBeNull();
    expect(screen.getByText('Use v = gt.')).toBeInTheDocument();
    expect(screen.getByText('The author’s own work.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Possible copy 1, as a student sees it' })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(NO_CODES);
  });

  it('offers only the reasons the decision allows, in words, and keeps DUPLICATE and OUT_OF_SYLLABUS to not accepting', async () => {
    const user = userEvent.setup();
    const copy = { itemId: 'other', itemVersionId: 'ov', version: null };
    render(<Review api={memoryReview({ held: toReview([copy]) }).api} subjects={['physics']} />);
    await user.click(await main());
    await user.click(await screen.findByRole('button', { name: 'Ask for changes' }));
    const asked = within(screen.getByLabelText('Why?')).getAllByRole('option').map((option) => option.textContent);
    expect(asked).toContain('The question can be read two ways.');
    expect(asked).not.toContain('It is outside the syllabus.');
    expect(asked).not.toContain('It is too like a question already in the bank.');
    await user.click(screen.getByRole('button', { name: 'Do not accept' }));
    const refused = within(screen.getByLabelText('Why?')).getAllByRole('option').map((option) => option.textContent);
    expect(refused).toEqual(expect.arrayContaining(['It is outside the syllabus.', 'It is too like a question already in the bank.']));
    expect(refused).not.toContain('The question can be read two ways.');
  });

  it('does not offer "too like another" when nothing like it was found', async () => {
    const user = userEvent.setup();
    render(<Review api={memoryReview().api} subjects={['physics']} />);
    await user.click(await main());
    await user.click(await screen.findByRole('button', { name: 'Do not accept' }));
    expect(within(screen.getByLabelText('Why?')).queryByRole('option', { name: 'It is too like a question already in the bank.' })).toBeNull();
  });

  it('asks for the reason and a comment before sending a question back, then offers the next one', async () => {
    const user = userEvent.setup();
    const fake = memoryReview();
    render(<Review api={fake.api} subjects={['physics']} />);
    await user.click(await main());
    await user.click(await screen.findByRole('button', { name: 'Ask for changes' }));
    await user.click(screen.getByRole('button', { name: 'Send it back to the author' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose the reason.');
    expect(screen.getByRole('alert')).toHaveTextContent('Write a comment for the author.');
    expect(fake.decisions).toEqual([]);
    await user.selectOptions(screen.getByLabelText('Why?'), 'AMBIGUOUS_STEM');
    await user.type(screen.getByLabelText('Your comment for the author'), 'Say which way the ramp slopes.');
    await user.click(screen.getByRole('button', { name: 'Send it back to the author' }));
    expect(await screen.findByText('Sent back to the author with your reason and comment.')).toBeInTheDocument();
    expect(fake.decisions).toEqual([{ outcome: 'request_changes', reasonCode: 'AMBIGUOUS_STEM', justification: 'Say which way the ramp slopes.' }]);
    expect(await screen.findByText(/Nothing is waiting for you/u)).toBeInTheDocument();
  });

  it('names the question it is a copy of when it is not accepted as a duplicate', async () => {
    const user = userEvent.setup();
    const fake = memoryReview({ held: toReview([{ itemId: 'other', itemVersionId: 'ov', version: null }]) });
    render(<Review api={fake.api} subjects={['physics']} />);
    await user.click(await main());
    await user.click(await screen.findByRole('button', { name: 'Do not accept' }));
    await user.selectOptions(screen.getByLabelText('Why?'), 'DUPLICATE');
    await user.type(screen.getByLabelText('Your comment for the author'), 'It is the same question.');
    await user.click(screen.getByRole('button', { name: 'Turn it down' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Say which question it is a copy of.');
    await user.click(screen.getByLabelText('Possible copy 1'));
    await user.click(screen.getByRole('button', { name: 'Turn it down' }));
    await screen.findByText(/Not accepted/u);
    expect(fake.decisions[0]).toMatchObject({ outcome: 'reject', reasonCode: 'DUPLICATE', duplicateOfItemId: 'other' });
  });

  it('approves with no reason, and has no approving with edits', async () => {
    const user = userEvent.setup();
    const fake = memoryReview();
    render(<Review api={fake.api} subjects={['physics']} />);
    await user.click(await main());
    await screen.findByRole('button', { name: 'Approve' });
    expect(screen.queryByLabelText('Why?')).toBeNull();
    expect(screen.queryByText(/edits/iu)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await screen.findByText(/Approved\./u);
    expect(fake.decisions).toEqual([{ outcome: 'approve' }]);
  });

  it('shows the topic and the difficulty beside the question, because a reviewer is asked to judge both', async () => {
    const user = userEvent.setup();
    render(<Review api={memoryReview().api} subjects={['physics']} topics={async () => TOPICS} />);
    await user.click(await main());
    const about = await screen.findByLabelText('About this question');
    await waitFor(() => expect(about).toHaveTextContent('Physics › Mechanics › Kinematics'));
    expect(about).toHaveTextContent('Medium');
  });

  it('reads Someone else has decided this one, with the next question offered', async () => {
    const user = userEvent.setup();
    const someone = new ClaimGone('Someone else has decided this one. Ask for the next question.');
    render(<Review api={memoryReview({ refuseDecisionWith: someone }).api} subjects={['physics']} />);
    await user.click(await main());
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else has decided this one.');
    expect(screen.queryByText('You are not allowed to do that.')).toBeNull();
    expect(await main()).toBeEnabled();
  });

  it('says so, and offers the next question, when the claim ran out or someone else decided', async () => {
    const user = userEvent.setup();
    render(<Review api={memoryReview({ refuseDecisionWith: GONE }).api} subjects={['physics']} />);
    await user.click(await main());
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('run out, or someone else has already decided it');
    expect(await main()).toBeEnabled();
  });

  it('shows another refusal as a sentence and keeps the question in front of the reviewer', async () => {
    const user = userEvent.setup();
    render(<Review api={memoryReview({ refuseDecisionWith: new Error('You wrote this question, so someone else must review it.') }).api} subjects={['physics']} />);
    await user.click(await main());
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('someone else must review it');
    expect(screen.getByRole('region', { name: 'The question as a student sees it' })).toBeInTheDocument();
  });

  it('asks the server once for a double press', async () => {
    const user = userEvent.setup();
    const fake = memoryReview();
    render(<Review api={fake.api} subjects={['physics']} />);
    await user.dblClick(await main());
    await screen.findByRole('region', { name: 'The question as a student sees it' });
    expect(fake.calls.filter((call) => call.startsWith('claim'))).toHaveLength(1);
  });

  it('has nothing an accessibility check can find, before and while deciding', async () => {
    const user = userEvent.setup();
    const { container } = render(<Review api={memoryReview().api} subjects={['physics', 'chemistry']} />);
    expect(await accessibilityViolations(container)).toEqual([]);
    await user.click(await main());
    await user.click(await screen.findByRole('button', { name: 'Do not accept' }));
    await waitFor(async () => expect(await accessibilityViolations(container)).toEqual([]));
  });

  it('asks the service once however many times the button is pressed while it waits', async () => {
    const user = userEvent.setup();
    const fake = memoryReview();
    let release: () => void = () => undefined;
    const held = fake.api.claim;
    const slow = { ...fake.api, claim: (subject: string) => new Promise<Awaited<ReturnType<typeof held>>>((done) => { release = () => void held(subject).then(done); }) };
    render(<Review api={slow} subjects={['physics']} />);
    const button = await main();
    await user.dblClick(button);
    release();
    await screen.findByRole('region', { name: 'The question as a student sees it' });
    expect(fake.calls.filter((one) => one.startsWith('claim'))).toHaveLength(1);
  });
});

describe('a question a model wrote', () => {
  it('is said to be written with AI, with what the checks said, and a teacher’s is not', async () => {
    const user = userEvent.setup();
    const written = { model: 'claude', checks: [{ check: 'syllabus_scope', outcome: 'pass' as const, blocking: true }] };
    const { unmount } = render(<Review api={memoryReview({ held: { ...toReview(), writtenBy: written } }).api} subjects={['physics']} />);
    await user.click(await screen.findByRole('button', { name: 'Review the next question' }));
    expect(await screen.findByRole('heading', { name: 'Written with AI' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'What the checks said' })).toHaveTextContent('✓ Passed: It is inside the syllabus');
    expect(await accessibilityViolations(document.body)).toEqual([]);
    unmount();
    render(<Review api={memoryReview().api} subjects={['physics']} />);
    await user.click(await screen.findByRole('button', { name: 'Review the next question' }));
    await screen.findByRole('region', { name: 'The question as a student sees it' });
    expect(screen.queryByText('Written with AI')).toBeNull();
  });
});

describe('where a question a model wrote is said to have come from', () => {
  it('is said to be AI’s, never a licence from someone else', () => {
    const version = { ...toReview().version, provenance: { sourceType: 'ai_generated' as const }, licensing: { status: 'owned' as const } };
    expect(whereFrom(version as never)).toBe('Written with AI, and chosen by a Publisher to be sent for review.');
  });
});
