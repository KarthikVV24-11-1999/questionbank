import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { accessibilityViolations } from '../testing/accessibility.js';
import { PERSON, memoryStaff } from '../testing/staff-fakes.js';
import { People } from './People.js';

const people = [
  PERSON('boss@example.com', ['learner', 'admin'], 'u-me'),
  PERSON('asha@example.com', ['learner']),
  { ...PERSON('priya@example.com', ['author'], undefined, ['chemistry']), lastSignedInAt: '2026-12-20T09:30:00.000Z' },
  { ...PERSON('ravi@example.com', ['learner', 'content_ops', 'curriculum_curator']), disabled: true },
  { ...PERSON('new@example.com', ['reviewer'], 'u-new', ['physics']), invited: true, confirmed: false },
];

type User = ReturnType<typeof userEvent.setup>;
const open = async (options: Parameters<typeof memoryStaff>[0] = {}) => {
  const user = userEvent.setup();
  const fake = memoryStaff({ people, ...options });
  render(<People api={fake.api} myUserId="u-me" />);
  await screen.findByRole('table');
  return { user, ...fake };
};
const rows = () => screen.getAllByRole('rowheader').map((one) => one.textContent);
const cells = (email: RegExp) => within(screen.getByRole('row', { name: email })).getAllByRole('cell').map((one) => one.textContent);
const typePassword = async (user: User) => {
  const dialog = await screen.findByRole('dialog', { name: 'Check it is you' });
  await user.type(within(dialog).getByLabelText('Your password'), 'right');
  await user.click(within(dialog).getByRole('button', { name: 'Go on' }));
};

describe('the page an administrator keeps people on', () => {
  it('lists staff first, in plain words and with no buttons among the words, and nothing to change on the administrator\'s own row', async () => {
    await open();
    expect(rows()).toEqual(['boss@example.com (you)', 'priya@example.com', 'ravi@example.com', 'new@example.com']);
    expect(screen.getByText('4 people')).toBeInTheDocument();
    expect(cells(/priya@example.com/u).slice(0, 4)).toEqual(['Author', 'Chemistry', 'Active', '20 Dec 2026, ' + new Date('2026-12-20T09:30:00.000Z').toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })]);
    expect(cells(/ravi@example.com/u).slice(0, 4)).toEqual(['Student, Publisher, Syllabus editor', '', 'Blocked', 'Never']);
    expect(cells(/new@example.com/u)[2]).toBe('Not confirmed');
    expect(within(screen.getByRole('row', { name: /boss@example.com/u })).queryByRole('button')).toBeNull();
    expect(await accessibilityViolations(document.body)).toEqual([]);
  });

  it('shows students or the blocked when asked, and finds by address among what is shown', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Students' }));
    expect(rows()).toEqual(['asha@example.com']);
    expect(screen.getByText('1 person')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Blocked' }));
    expect(rows()).toEqual(['ravi@example.com']);
    await user.click(screen.getByRole('button', { name: 'Staff' }));
    await user.type(screen.getByRole('searchbox', { name: 'Find by email' }), 'PRI');
    expect(rows()).toEqual(['priya@example.com']);
    await user.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByText('0 people')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('changes roles and subjects from the row, saying what Save would do and asking the password once for all of it', async () => {
    const { user, calls, state } = await open();
    await user.click(screen.getByRole('button', { name: 'Edit priya@example.com' }));
    const panel = screen.getByRole('dialog', { name: 'Edit priya@example.com' });
    expect(within(panel).getByRole('button', { name: 'Save' })).toBeDisabled();
    // the student role is nobody's to tick or untick, and a role with no screen is not offered to someone without it
    expect(within(panel).queryByRole('checkbox', { name: 'Student' })).toBeNull();
    expect(within(panel).queryByRole('checkbox', { name: 'Syllabus editor' })).toBeNull();
    expect(within(panel).queryByRole('checkbox', { name: 'Operations' })).toBeNull();
    await user.click(within(panel).getByRole('checkbox', { name: 'Reviewer' }));
    await user.click(within(panel).getByRole('checkbox', { name: 'Chemistry' }));
    await user.click(within(panel).getByRole('checkbox', { name: 'Physics' }));
    await user.click(within(panel).getByRole('checkbox', { name: 'Author' }));
    expect(within(panel).getByRole('status')).toHaveTextContent('priya@example.com: + Reviewer, + Physics, − Chemistry, − Author');
    await user.click(within(panel).getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('dialog', { name: 'Check it is you' })).toHaveTextContent('Save these changes? priya@example.com: + Reviewer, + Physics, − Chemistry, − Author');
    await typePassword(user);
    expect(await screen.findByText(/^Saved\. priya@example\.com:/u)).toBeInTheDocument();
    expect(calls.filter((one) => /^(stepUp|assign|remove)/u.test(one))).toEqual(['stepUp', 'assign priya@example.com reviewer', 'assignSubject priya@example.com physics', 'removeSubject priya@example.com chemistry', 'remove priya@example.com author']);
    expect(state.people.find((person) => person.email === 'priya@example.com')).toMatchObject({ roles: ['reviewer'], subjects: ['physics'] });
  });

  it('will not save a person down to no role, or a new writer with no subject, and says why', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('button', { name: 'Edit priya@example.com' }));
    await user.click(screen.getByRole('checkbox', { name: 'Author' }));
    expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent('A person must keep at least one role.');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Students' }));
    await user.click(screen.getByRole('button', { name: 'Edit asha@example.com' }));
    await user.click(screen.getByRole('checkbox', { name: 'Author' }));
    expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent('Choose at least one subject they write or review in.');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('says so when a change is refused part of the way', async () => {
    const { user, api } = await open();
    api.remove = async () => Promise.reject(new Error('The last administrator cannot be removed.'));
    await user.click(screen.getByRole('button', { name: 'Edit ravi@example.com' }));
    await user.click(screen.getByRole('checkbox', { name: 'Publisher' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await typePassword(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Not everything was saved. The last administrator cannot be removed.');
  });

  it('tells what has been changed, by whom and when, naming a person who is gone as such', async () => {
    const at = '2026-12-30T08:00:00.000Z';
    const change = (action: string, value: string | null, extra: object = {}) => ({ at, action, value, by: 'boss@example.com', bySystem: false, person: 'priya@example.com', ...extra });
    await open({
      changes: [
        change('PersonInvited', null),
        change('RoleAssigned', 'content_ops'),
        change('RoleRemoved', 'author', { by: null }),
        change('SubjectAssigned', 'physics', { person: null }),
        change('SubjectRemoved', 'biology'),
        change('FirstAdminGranted', null, { by: null, bySystem: true }),
      ],
    });
    const list = within(screen.getByRole('region', { name: 'Recent changes' })).getAllByRole('listitem').map((one) => one.textContent!.replace(/ \d{1,2} \w{3} \d{4}.*$/u, ''));
    expect(list).toEqual([
      'boss@example.com invited priya@example.com',
      'boss@example.com gave priya@example.com the Publisher role',
      'A former staff member removed the Author role from priya@example.com',
      'boss@example.com gave someone since deleted the subject Physics',
      'boss@example.com removed the subject Biology from priya@example.com',
      'The setup command made priya@example.com the first administrator',
    ]);
  });
});

describe('adding a person', () => {
  const form = () => screen.getByRole('form', { name: 'Add a person' });
  const start = async (options: Parameters<typeof memoryStaff>[0] = {}) => {
    const opened = await open(options);
    await opened.user.click(screen.getByRole('button', { name: 'Add a person' }));
    return opened;
  };
  const fill = async (user: User, email: string) => {
    await user.type(within(form()).getByLabelText('Their email address'), email);
    await user.click(within(form()).getByRole('checkbox', { name: 'Author' }));
    await user.click(within(form()).getByRole('checkbox', { name: 'Physics' }));
    await user.click(within(form()).getByRole('button', { name: 'Send the invitation' }));
  };
  const sendAgain = async (user: User, email: string) => {
    await user.click(screen.getByLabelText(`More for ${email}`));
    await user.click(screen.getByRole('button', { name: `Send the invitation again to ${email}` }));
  };

  it('invites them with their roles and subjects, lists them as not confirmed, and can send the invitation again', async () => {
    const { user, calls } = await start();
    await fill(user, 'teacher@school.test');
    expect(await within(form()).findByRole('status')).toHaveTextContent('teacher@school.test is added and has been sent a link to choose a password.');
    expect(calls).toContain('invite teacher@school.test author physics');
    expect(cells(/teacher@school.test/u)[2]).toBe('Not confirmed');
    await sendAgain(user, 'teacher@school.test');
    expect(await screen.findByText('The invitation has been sent to teacher@school.test again.')).toBeInTheDocument();
    expect(calls).toContain('inviteAgain u-teacher@school.test');
  });

  it('asks what they will do, and in which subjects where the work needs one', async () => {
    const { user, calls } = await start();
    await user.type(within(form()).getByLabelText('Their email address'), 'teacher@school.test');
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
    expect(calls).toContain('invite teacher@school.test content_ops ');
    expect(await accessibilityViolations(document.body)).toEqual([]);
  });

  it('asks for the password first, says an address is taken, and says when the message did not go', async () => {
    const { user, calls } = await start({ needsStepUp: true, mailDown: true });
    await fill(user, 'asha@example.com');
    await typePassword(user);
    expect(await within(form()).findByRole('alert')).toHaveTextContent('That address already has an account.');
    await user.clear(within(form()).getByLabelText('Their email address'));
    await user.type(within(form()).getByLabelText('Their email address'), 'teacher@school.test');
    await user.click(within(form()).getByRole('button', { name: 'Send the invitation' }));
    expect(await within(form()).findByRole('status')).toHaveTextContent('the message could not be sent');
    await sendAgain(user, 'teacher@school.test');
    expect(await screen.findByRole('alert')).toHaveTextContent('The message could not be sent.');
    expect(calls.filter((one) => one === 'stepUp')).toHaveLength(1);
  });
});
