import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { accessibilityViolations } from '../testing/accessibility.js';
import { GONE, memoryReview, toReview } from '../testing/review-fakes.js';
import { ClaimGone } from './review-api.js';
import { TOPICS } from '../testing/write-fakes.js';
import { Review } from './Review.js';

const NO_CODES = /[A-Z]{3,}_[A-Z]{3,}|DUPLICATE\b|\bR-\d+/u;

describe('Review', () => {
  it('has one button, and asks which subject only of a person who has more than one', async () => {
    const user = userEvent.setup();
    const one = memoryReview();
    const { unmount } = render(<Review api={one.api} subjects={['physics']} />);
    expect(screen.getByRole('button', { name: 'Review the next question' })).toBeEnabled();
    expect(screen.queryByLabelText('Which subject?')).toBeNull();
    unmount();

    const two = memoryReview();
    render(<Review api={two.api} subjects={['physics', 'chemistry']} />);
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    expect(screen.getByText('Choose the subject first.')).toBeInTheDocument();
    expect(two.calls).toEqual([]);
    await user.selectOptions(screen.getByLabelText('Which subject?'), 'chemistry');
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    await screen.findByRole('region', { name: 'The question as a student sees it' });
    expect(two.calls[0]).toBe('claim chemistry');
  });

  it('says in a plain sentence when nothing is waiting', async () => {
    const user = userEvent.setup();
    render(<Review api={memoryReview({ nothing: true }).api} subjects={['physics']} />);
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    expect(await screen.findByText('Nothing is waiting for review in physics right now.')).toBeInTheDocument();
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
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    const student = await screen.findByRole('region', { name: 'The question as a student sees it' });
    expect(student).toHaveTextContent('A ball is dropped from rest.');
    expect(within(student).getAllByRole('listitem')).toHaveLength(4);
    expect(screen.getByRole('heading', { name: 'The right answer' }).nextElementSibling).toHaveTextContent('Option 2');
    expect(screen.getByText('Use v = gt.')).toBeInTheDocument();
    expect(screen.getByText('Forgot the ball starts at rest.')).toBeInTheDocument();
    expect(screen.getByText('The author’s own work.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Possible copy 1, as a student sees it' })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(NO_CODES);
  });

  it('offers only the reasons the decision allows, in words, and keeps DUPLICATE and OUT_OF_SYLLABUS to not accepting', async () => {
    const user = userEvent.setup();
    const copy = { itemId: 'other', itemVersionId: 'ov', version: null };
    render(<Review api={memoryReview({ held: toReview([copy]) }).api} subjects={['physics']} />);
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    await user.click(await screen.findByLabelText('Ask the author for changes'));
    const asked = within(screen.getByLabelText('Why?')).getAllByRole('option').map((option) => option.textContent);
    expect(asked).toContain('The question can be read two ways.');
    expect(asked).not.toContain('It is outside the syllabus.');
    expect(asked).not.toContain('It is too like a question already in the bank.');
    await user.click(screen.getByLabelText('Do not accept it'));
    const refused = within(screen.getByLabelText('Why?')).getAllByRole('option').map((option) => option.textContent);
    expect(refused).toEqual(expect.arrayContaining(['It is outside the syllabus.', 'It is too like a question already in the bank.']));
    expect(refused).not.toContain('The question can be read two ways.');
  });

  it('does not offer "too like another" when nothing like it was found', async () => {
    const user = userEvent.setup();
    render(<Review api={memoryReview().api} subjects={['physics']} />);
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    await user.click(await screen.findByLabelText('Do not accept it'));
    expect(within(screen.getByLabelText('Why?')).queryByRole('option', { name: 'It is too like a question already in the bank.' })).toBeNull();
  });

  it('asks for the reason and a comment before sending a question back, then offers the next one', async () => {
    const user = userEvent.setup();
    const fake = memoryReview();
    render(<Review api={fake.api} subjects={['physics']} />);
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    await user.click(await screen.findByLabelText('Ask the author for changes'));
    await user.click(screen.getByRole('button', { name: 'Send back to the author' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose the reason.');
    expect(screen.getByRole('alert')).toHaveTextContent('Write a comment for the author.');
    expect(fake.decisions).toEqual([]);
    await user.selectOptions(screen.getByLabelText('Why?'), 'AMBIGUOUS_STEM');
    await user.type(screen.getByLabelText('Your comment for the author'), 'Say which way the ramp slopes.');
    await user.click(screen.getByRole('button', { name: 'Send back to the author' }));
    expect(await screen.findByText('Sent back to the author with your reason and comment.')).toBeInTheDocument();
    expect(fake.decisions).toEqual([{ outcome: 'request_changes', reasonCode: 'AMBIGUOUS_STEM', justification: 'Say which way the ramp slopes.' }]);
    expect(screen.getByRole('button', { name: 'Review the next question' })).toBeEnabled();
  });

  it('names the question it is a copy of when it is not accepted as a duplicate', async () => {
    const user = userEvent.setup();
    const fake = memoryReview({ held: toReview([{ itemId: 'other', itemVersionId: 'ov', version: null }]) });
    render(<Review api={fake.api} subjects={['physics']} />);
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    await user.click(await screen.findByLabelText('Do not accept it'));
    await user.selectOptions(screen.getByLabelText('Why?'), 'DUPLICATE');
    await user.type(screen.getByLabelText('Your comment for the author'), 'It is the same question.');
    await user.click(screen.getByRole('button', { name: 'Do not accept' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Say which question it is a copy of.');
    await user.click(screen.getByLabelText('Possible copy 1'));
    await user.click(screen.getByRole('button', { name: 'Do not accept' }));
    await screen.findByText(/Not accepted/u);
    expect(fake.decisions[0]).toMatchObject({ outcome: 'reject', reasonCode: 'DUPLICATE', duplicateOfItemId: 'other' });
  });

  it('approves with no reason, and has no approving with edits', async () => {
    const user = userEvent.setup();
    const fake = memoryReview();
    render(<Review api={fake.api} subjects={['physics']} />);
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    await user.click(await screen.findByLabelText('Approve it'));
    expect(screen.queryByLabelText('Why?')).toBeNull();
    expect(screen.queryByText(/edits/iu)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await screen.findByText(/Approved\./u);
    expect(fake.decisions).toEqual([{ outcome: 'approve' }]);
  });

  it('gives a question back', async () => {
    const user = userEvent.setup();
    const fake = memoryReview();
    render(<Review api={fake.api} subjects={['physics']} />);
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    await user.click(await screen.findByRole('button', { name: 'Give it back' }));
    expect(await screen.findByText(/Given back/u)).toBeInTheDocument();
    expect(fake.calls).toContain('release');
  });

  it('shows the topic and the difficulty beside the question, because a reviewer is asked to judge both', async () => {
    const user = userEvent.setup();
    render(<Review api={memoryReview().api} subjects={['physics']} topics={async () => TOPICS} />);
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    const about = await screen.findByLabelText('About this question');
    await waitFor(() => expect(about).toHaveTextContent('Physics › Mechanics › Kinematics'));
    expect(about).toHaveTextContent('Moderate');
  });

  it('reads Someone else has decided this one, with the next question offered', async () => {
    const user = userEvent.setup();
    const someone = new ClaimGone('Someone else has decided this one. Ask for the next question.');
    render(<Review api={memoryReview({ refuseDecisionWith: someone }).api} subjects={['physics']} />);
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    await user.click(await screen.findByLabelText('Approve it'));
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else has decided this one.');
    expect(screen.queryByText('You are not allowed to do that.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Review the next question' })).toBeEnabled();
  });

  it('says so, and offers the next question, when the claim ran out or someone else decided', async () => {
    const user = userEvent.setup();
    render(<Review api={memoryReview({ refuseDecisionWith: GONE }).api} subjects={['physics']} />);
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    await user.click(await screen.findByLabelText('Approve it'));
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('run out, or someone else has already decided it');
    expect(screen.getByRole('button', { name: 'Review the next question' })).toBeEnabled();
  });

  it('shows another refusal as a sentence and keeps the question in front of the reviewer', async () => {
    const user = userEvent.setup();
    render(<Review api={memoryReview({ refuseDecisionWith: new Error('You wrote this question, so someone else must review it.') }).api} subjects={['physics']} />);
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    await user.click(await screen.findByLabelText('Approve it'));
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('someone else must review it');
    expect(screen.getByRole('region', { name: 'The question as a student sees it' })).toBeInTheDocument();
  });

  it('asks the server once for a double press', async () => {
    const user = userEvent.setup();
    const fake = memoryReview();
    render(<Review api={fake.api} subjects={['physics']} />);
    await user.dblClick(screen.getByRole('button', { name: 'Review the next question' }));
    await screen.findByRole('region', { name: 'The question as a student sees it' });
    expect(fake.calls.filter((call) => call.startsWith('claim'))).toHaveLength(1);
  });

  it('has nothing an accessibility check can find, before and while deciding', async () => {
    const user = userEvent.setup();
    const { container } = render(<Review api={memoryReview().api} subjects={['physics', 'chemistry']} />);
    expect(await accessibilityViolations(container)).toEqual([]);
    await user.selectOptions(screen.getByLabelText('Which subject?'), 'physics');
    await user.click(screen.getByRole('button', { name: 'Review the next question' }));
    await user.click(await screen.findByLabelText('Do not accept it'));
    await waitFor(async () => expect(await accessibilityViolations(container)).toEqual([]));
  });

  it('asks the service once however many times the button is pressed while it waits', async () => {
    const user = userEvent.setup();
    const fake = memoryReview();
    let release: () => void = () => undefined;
    const held = fake.api.claim;
    const slow = { ...fake.api, claim: (subject: string) => new Promise<Awaited<ReturnType<typeof held>>>((done) => { release = () => void held(subject).then(done); }) };
    render(<Review api={slow} subjects={['physics']} />);
    const button = screen.getByRole('button', { name: 'Review the next question' });
    await user.dblClick(button);
    release();
    await screen.findByRole('region', { name: 'The question as a student sees it' });
    expect(fake.calls.filter((one) => one.startsWith('claim'))).toHaveLength(1);
  });
});
