import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { accessibilityViolations } from '../testing/accessibility.js';
import { PERSON, memoryStaff } from '../testing/staff-fakes.js';
import { People } from './People.js';

const people = [
  PERSON('boss@example.com', ['learner', 'admin'], 'u-me'),
  PERSON('asha@example.com', ['learner']),
  PERSON('ravi@example.com', ['learner', 'author'], undefined, ['physics']),
];

describe('the page an administrator keeps people on', () => {
  it('lists everyone with their roles and subjects in plain words, and offers no way to change the administrator\'s own', async () => {
    const { api } = memoryStaff({ people });
    render(<People api={api} myUserId="u-me" />);
    const row = await screen.findByRole('row', { name: /ravi@example.com/u });
    expect(within(row).getByText('Author')).toBeInTheDocument();
    expect(within(within(row).getByRole('list', { name: /Subjects of ravi/u })).getByText('Physics')).toBeInTheDocument();
    const mine = screen.getByRole('row', { name: /boss@example.com/u });
    expect(within(mine).getByText(/\(you\)/u)).toBeInTheDocument();
    expect(within(mine).queryByRole('button')).toBeNull();
    // a person whose roles need no subject is not asked for one
    expect(within(screen.getByRole('row', { name: /asha@example.com/u })).getByText('None needed')).toBeInTheDocument();
  });

  it('does not offer to take the student role from a member of staff, and still offers it for someone who is only a student', async () => {
    const { api } = memoryStaff({ people });
    render(<People api={api} myUserId="u-me" />);
    await screen.findByText('asha@example.com');
    expect(screen.queryByRole('button', { name: 'Take the learner role from ravi@example.com' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Take the author role from ravi@example.com' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take the learner role from asha@example.com' })).toBeInTheDocument();
  });

  it('says what each of the five roles can do, and offers those five', async () => {
    const { api } = memoryStaff({ people });
    render(<People api={api} myUserId="u-me" />);
    await screen.findByText('asha@example.com');
    const help = screen.getByRole('heading', { name: 'What each role can do' }).parentElement as HTMLElement;
    for (const role of ['Author', 'Reviewer', 'Content operations', 'Curriculum curator', 'Administrator']) expect(within(help).getByText(role)).toBeInTheDocument();
    const offered = within(screen.getByLabelText('Role')).getAllByRole('option').map((option) => option.textContent);
    expect(offered).toEqual(['Author', 'Reviewer', 'Content operations', 'Curriculum curator', 'Administrator']);
  });

  it('asks for the subjects when giving Author or Reviewer, and refuses to give either with none', async () => {
    const { api, calls } = memoryStaff({ people });
    render(<People api={api} myUserId="u-me" />);
    await screen.findByText('asha@example.com');
    await userEvent.type(screen.getByLabelText('Email of the person'), 'asha@example.com');
    expect(screen.getByRole('group', { name: 'Subjects they write in' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Give the role' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose at least one subject for author.');
    expect(calls.filter((call) => call.startsWith('assign'))).toEqual([]);

    await userEvent.selectOptions(screen.getByLabelText('Role'), 'reviewer');
    expect(screen.getByRole('group', { name: 'Subjects they review in' })).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText('Chemistry'));
    await userEvent.click(screen.getByLabelText('Physics'));
    await userEvent.click(screen.getByRole('button', { name: 'Give the role' }));
    const row = await screen.findByRole('row', { name: /asha@example.com/u });
    expect(await within(row).findByText('Reviewer')).toBeInTheDocument();
    expect(within(row).getByText('Chemistry')).toBeInTheDocument();
    expect(calls.filter((call) => call.startsWith('assign'))).toEqual(['assign asha@example.com reviewer', 'assignSubject asha@example.com chemistry', 'assignSubject asha@example.com physics']);
  });

  it('gives a role that needs no subject without asking for one', async () => {
    const { api, calls } = memoryStaff({ people });
    render(<People api={api} myUserId="u-me" />);
    await screen.findByText('asha@example.com');
    await userEvent.type(screen.getByLabelText('Email of the person'), 'asha@example.com');
    await userEvent.selectOptions(screen.getByLabelText('Role'), 'content_ops');
    expect(screen.queryByRole('group', { name: /Subjects they/u })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Give the role' }));
    expect(await within(await screen.findByRole('row', { name: /asha@example.com/u })).findByText('Content operations')).toBeInTheDocument();
    expect(calls.filter((call) => call.startsWith('assign'))).toEqual(['assign asha@example.com content_ops']);
  });

  it('gives a subject to someone who has the role, and takes one away', async () => {
    const { api, calls } = memoryStaff({ people });
    render(<People api={api} myUserId="u-me" />);
    const row = await screen.findByRole('row', { name: /ravi@example.com/u });
    const give = within(row).getByRole('button', { name: 'Give the subject' });
    expect(give).toBeDisabled();
    await userEvent.selectOptions(within(row).getByLabelText('Subject to give ravi@example.com'), 'mathematics');
    await userEvent.click(give);
    expect(await within(await screen.findByRole('row', { name: /ravi@example.com/u })).findByText('Mathematics')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Take the subject physics from ravi@example.com' }));
    await within(await screen.findByRole('row', { name: /ravi@example.com/u })).findByText('Mathematics');
    expect(within(within(screen.getByRole('row', { name: /ravi@example.com/u })).getByRole('list', { name: /Subjects of ravi/u })).queryByText('Physics')).toBeNull();
    expect(calls.filter((call) => /Subject/u.test(call))).toEqual(['assignSubject ravi@example.com mathematics', 'removeSubject ravi@example.com physics']);
  });

  it('asks for the password when the server says so, then makes the whole change, with the person typing it once', async () => {
    const { api, calls } = memoryStaff({ people, password: 'right', needsStepUp: true });
    render(<People api={api} myUserId="u-me" />);
    await screen.findByText('asha@example.com');
    await userEvent.type(screen.getByLabelText('Email of the person'), 'asha@example.com');
    await userEvent.click(screen.getByLabelText('Physics'));
    await userEvent.click(screen.getByRole('button', { name: 'Give the role' }));
    expect(await screen.findByText(/type your password again/u)).toHaveTextContent('give the author role');
    await userEvent.type(screen.getByLabelText('Your password'), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Go on' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That password is not right.');
    await userEvent.clear(screen.getByLabelText('Your password'));
    await userEvent.type(screen.getByLabelText('Your password'), 'right');
    await userEvent.click(screen.getByRole('button', { name: 'Go on' }));
    const row = await screen.findByRole('row', { name: /asha@example.com/u });
    expect(await within(row).findByText('Author')).toBeInTheDocument();
    expect(await within(row).findByText('Physics')).toBeInTheDocument();
    expect(screen.queryByLabelText('Your password')).toBeNull();
    // a second change is made with no second password
    await userEvent.click(screen.getByRole('button', { name: 'Take the author role from ravi@example.com' }));
    await screen.findByRole('row', { name: /ravi@example.com/u }).then((rowElement) => expect(within(rowElement).queryByText('Author')).toBeNull());
    expect(calls.filter((call) => call === 'stepUp')).toHaveLength(2);
  });

  it('says in words why a change was refused, never a code', async () => {
    const { api } = memoryStaff({ people });
    const refusing = { ...api, assign: async () => { throw new Error('There is no one with that address.'); } };
    render(<People api={refusing} myUserId="u-me" />);
    await screen.findByText('asha@example.com');
    await userEvent.type(screen.getByLabelText('Email of the person'), 'nobody@example.com');
    await userEvent.selectOptions(screen.getByLabelText('Role'), 'admin');
    await userEvent.click(screen.getByRole('button', { name: 'Give the role' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('There is no one with that address.');
  });

  it('says so when the list cannot be read', async () => {
    const { api } = memoryStaff({ people });
    render(<People api={{ ...api, people: async () => { throw new Error('You are not allowed to do that.'); } }} myUserId="u-me" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('not allowed');
  });

  it('scans clean, with the password step open', async () => {
    const { api } = memoryStaff({ people, needsStepUp: true });
    const view = render(<People api={api} myUserId="u-me" />);
    await screen.findByText('asha@example.com');
    await userEvent.type(screen.getByLabelText('Email of the person'), 'asha@example.com');
    await userEvent.click(screen.getByLabelText('Physics'));
    await userEvent.click(screen.getByRole('button', { name: 'Give the role' }));
    await screen.findByLabelText('Your password');
    expect(await accessibilityViolations(view.container)).toEqual([]);
  });
});

describe('adding a person', () => {
  const form = () => screen.getByRole('form', { name: 'Add a person' });
  const fill = async (user: ReturnType<typeof userEvent.setup>, email: string) => {
    await user.type(within(form()).getByLabelText('Their email address'), email);
    await user.click(within(form()).getByRole('checkbox', { name: 'Author' }));
    await user.click(within(form()).getByRole('checkbox', { name: 'Physics' }));
    await user.click(within(form()).getByRole('button', { name: 'Send the invitation' }));
  };

  it('invites them with their roles and subjects, and lists them as not yet having a password', async () => {
    const user = userEvent.setup();
    const { api, calls } = memoryStaff({ people });
    render(<People api={api} myUserId="u-me" />);
    await screen.findByText('asha@example.com');
    await fill(user, 'new@school.test');
    expect(await within(form()).findByRole('status')).toHaveTextContent('new@school.test is added and has been sent a link to choose a password.');
    expect(calls).toContain('invite new@school.test author physics');
    const row = await screen.findByRole('row', { name: /new@school.test/u });
    expect(within(row).getByText('Invited, no password yet')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Send the invitation again to new@school.test' }));
    expect(await screen.findByText('Done: send new@school.test the invitation again.')).toBeInTheDocument();
    expect(calls).toContain('inviteAgain u-new@school.test');
  });

  it('asks what they will do, and in which subjects where the work needs one', async () => {
    const user = userEvent.setup();
    const { api, calls } = memoryStaff({ people });
    render(<People api={api} myUserId="u-me" />);
    await screen.findByText('asha@example.com');
    await user.type(within(form()).getByLabelText('Their email address'), 'new@school.test');
    const send = within(form()).getByRole('button', { name: 'Send the invitation' });
    await user.click(send);
    expect(within(form()).getByRole('alert')).toHaveTextContent('Choose what they will do.');
    expect(within(form()).queryByRole('checkbox', { name: 'Physics' })).toBeNull();
    await user.click(within(form()).getByRole('checkbox', { name: 'Reviewer' }));
    await user.click(send);
    expect(within(form()).getByRole('alert')).toHaveTextContent('Choose at least one subject');
    // a publisher needs none, and none chosen earlier is sent for them
    await user.click(within(form()).getByRole('checkbox', { name: 'Physics' }));
    await user.click(within(form()).getByRole('checkbox', { name: 'Reviewer' }));
    await user.click(within(form()).getByRole('checkbox', { name: 'Publisher' }));
    await user.click(send);
    await within(form()).findByRole('status');
    expect(calls).toContain('invite new@school.test content_ops ');
    expect(await accessibilityViolations(document.body)).toEqual([]);
  });

  it('asks for the password first, says an address is taken, and says when the message did not go', async () => {
    const user = userEvent.setup();
    const { api, calls } = memoryStaff({ people, needsStepUp: true, mailDown: true });
    render(<People api={api} myUserId="u-me" />);
    await screen.findByText('asha@example.com');
    await fill(user, 'asha@example.com');
    const dialog = await screen.findByRole('dialog', { name: 'Check it is you' });
    await user.type(within(dialog).getByLabelText('Your password'), 'right');
    await user.click(within(dialog).getByRole('button', { name: 'Go on' }));
    expect(await within(form()).findByRole('alert')).toHaveTextContent('That address already has an account.');
    await user.clear(within(form()).getByLabelText('Their email address'));
    await user.type(within(form()).getByLabelText('Their email address'), 'new@school.test');
    await user.click(within(form()).getByRole('button', { name: 'Send the invitation' }));
    expect(await within(form()).findByRole('status')).toHaveTextContent('the message could not be sent');
    await user.click(await screen.findByRole('button', { name: 'Send the invitation again to new@school.test' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The message could not be sent.');
    expect(calls.filter((one) => one === 'stepUp')).toHaveLength(1);
  });
});
