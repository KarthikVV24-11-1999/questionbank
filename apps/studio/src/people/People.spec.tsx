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
  it('lists staff first, in plain words and with no buttons among the words, and only Edit on the administrator\'s own row', async () => {
    await open();
    expect(rows()).toEqual(['boss@example.com (you)', 'priya@example.com', 'ravi@example.com', 'new@example.com']);
    expect(screen.getByText('4 people')).toBeInTheDocument();
    expect(cells(/priya@example.com/u).slice(0, 4)).toEqual(['Author', 'Chemistry', 'Active', '20 Dec 2026, ' + new Date('2026-12-20T09:30:00.000Z').toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })]);
    expect(cells(/ravi@example.com/u).slice(0, 4)).toEqual(['Student, Publisher, Syllabus editor', '', 'Blocked', 'Never']);
    expect(cells(/new@example.com/u)[2]).toBe('Invited, not accepted yet');
    expect(within(screen.getByRole('row', { name: /boss@example.com/u })).getAllByRole('button').map((one) => one.getAttribute('aria-label'))).toEqual(['Edit boss@example.com']);
    expect(await accessibilityViolations(document.body)).toEqual([]);
  });

  it('says until when an invitation\'s link works, and that it has run out, apart from a student who has not confirmed', async () => {
    await open({
      people: [
        people[0]!,
        { ...PERSON('open@example.com', ['author']), invited: true, confirmed: false, invitationExpiresAt: '2099-03-05T12:00:00.000Z' },
        { ...PERSON('lapsed@example.com', ['author']), invited: true, confirmed: false, invitationExpiresAt: '2020-03-05T12:00:00.000Z' },
        { ...PERSON('unproved@example.com', ['author']), confirmed: false },
      ],
    });
    expect(cells(/open@example.com/u)[2]).toBe('Invited, not accepted yet. The link works until 5 Mar 2099');
    expect(cells(/lapsed@example.com/u)[2]).toBe('Invited, not accepted yet. The link ran out on 5 Mar 2020');
    expect(cells(/unproved@example.com/u)[2]).toBe('Not confirmed');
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

  it('lets an administrator add to their own account and take nothing from it, and reads the page again afterwards', async () => {
    const user = userEvent.setup();
    const fake = memoryStaff({ people });
    let reread = 0;
    render(<People api={fake.api} myUserId="u-me" onOwnChanged={() => (reread += 1)} />);
    await user.click(await screen.findByRole('button', { name: 'Edit boss@example.com' }));
    const panel = screen.getByRole('dialog', { name: 'Edit boss@example.com' });
    expect(within(panel).getByRole('checkbox', { name: 'Administrator' })).toBeDisabled();
    expect(within(panel).getByRole('checkbox', { name: 'Administrator' })).toBeChecked();
    expect(within(panel).getByText(/This is your own account/u)).toBeInTheDocument();
    await user.click(within(panel).getByRole('checkbox', { name: 'Publisher' }));
    expect(await accessibilityViolations(document.body)).toEqual([]);
    await user.click(within(panel).getByRole('button', { name: 'Save' }));
    await typePassword(user);
    expect(await screen.findByRole('status')).toHaveTextContent('Saved. boss@example.com: + Publisher');
    expect(reread).toBe(1);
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
    expect(cells(/teacher@school.test/u)[2]).toBe('Invited, not accepted yet');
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

describe('what is done to a whole account', () => {
  const more = async (user: User, email: string) => {
    await user.click(screen.getByLabelText(`More for ${email}`));
    return within(screen.getByLabelText(`More for ${email}`).closest('details')!).getAllByRole('button').map((one) => one.textContent);
  };
  const press = async (user: User, email: string, name: string) => {
    await more(user, email);
    await user.click(screen.getByRole('button', { name }));
  };

  it('offers what fits the person, with Delete last and in the colour of a warning', async () => {
    const { user } = await open();
    expect(await more(user, 'priya@example.com')).toEqual(['Block', 'Sign out everywhere', 'Send password reset', 'Delete']);
    expect(await more(user, 'new@example.com')).toEqual(['Send the invitation again', 'Block', 'Delete']);
    expect(await more(user, 'ravi@example.com')).toEqual(['Unblock', 'Delete']);
    expect(screen.getByRole('button', { name: 'Delete ravi@example.com' })).toHaveClass('qb-grave');
  });

  it('blocks and unblocks, asking the password first, and says what happened', async () => {
    const { user, calls } = await open({ needsStepUp: true });
    await press(user, 'priya@example.com', 'Block priya@example.com');
    await typePassword(user);
    expect(await screen.findByText('priya@example.com is blocked and has been signed out.')).toBeInTheDocument();
    expect(cells(/priya@example.com/u)[2]).toBe('Blocked');
    await press(user, 'priya@example.com', 'Unblock priya@example.com');
    expect(await screen.findByText('priya@example.com can sign in again.')).toBeInTheDocument();
    expect(cells(/priya@example.com/u)[2]).toBe('Active');
    expect(calls.filter((one) => /block|stepUp/u.test(one))).toEqual(['block u-priya@example.com', 'stepUp', 'block u-priya@example.com', 'unblock u-priya@example.com']);
  });

  it('signs a person out everywhere, and sends a password reset, saying when the message did not go', async () => {
    const { user, calls } = await open({ mailDown: true });
    await press(user, 'priya@example.com', 'Sign priya@example.com out everywhere');
    expect(await screen.findByText('priya@example.com has been signed out everywhere.')).toBeInTheDocument();
    await press(user, 'priya@example.com', 'Send priya@example.com a password reset');
    expect(await screen.findByRole('alert')).toHaveTextContent('The message could not be sent.');
    expect(calls).toContain('signOutPerson u-priya@example.com');
    expect(calls).toContain('sendPasswordReset u-priya@example.com');
  });

  it('deletes only once the address is typed, having said what goes and what stays', async () => {
    const { user, calls } = await open();
    await press(user, 'priya@example.com', 'Delete priya@example.com');
    const dialog = screen.getByRole('dialog', { name: 'Delete priya@example.com' });
    expect(dialog).toHaveTextContent('This cannot be undone.');
    expect(dialog).toHaveTextContent('stay, shown as by a former staff member');
    const confirm = within(dialog).getByRole('button', { name: 'Delete the account' });
    const field = within(dialog).getByLabelText('Type priya@example.com to confirm');
    await user.type(field, 'priya@example.co');
    expect(confirm).toBeDisabled();
    await user.type(field, 'm');
    expect(await accessibilityViolations(document.body)).toEqual([]);
    await user.click(confirm);
    expect(await screen.findByText('priya@example.com has been deleted.')).toBeInTheDocument();
    expect(calls).toContain('deletePerson u-priya@example.com priya@example.com');
    expect(screen.queryByRole('row', { name: /priya@example.com/u })).toBeNull();
  });

  it('says of a student that the counts stay, and of a change to an account who made it', async () => {
    const at = '2026-12-30T08:00:00.000Z';
    const change = (action: string) => ({ at, action, value: null, by: 'boss@example.com', bySystem: false, person: action === 'AccountDeleted' ? null : 'priya@example.com' });
    const { user } = await open({ changes: ['AccountBlocked', 'AccountUnblocked', 'SignedOutByAdministrator', 'PasswordResetSent', 'AccountDeleted'].map(change) });
    const list = within(screen.getByRole('region', { name: 'Recent changes' })).getAllByRole('listitem').map((one) => one.textContent!.replace(/ \d{1,2} \w{3} \d{4}.*$/u, ''));
    expect(list).toEqual([
      'boss@example.com blocked priya@example.com',
      'boss@example.com unblocked priya@example.com',
      'boss@example.com signed priya@example.com out everywhere',
      'boss@example.com sent priya@example.com a password reset',
      'boss@example.com deleted an account',
    ]);
    await user.click(screen.getByRole('button', { name: 'Students' }));
    await press(user, 'asha@example.com', 'Delete asha@example.com');
    const dialog = screen.getByRole('dialog', { name: 'Delete asha@example.com' });
    expect(dialog).toHaveTextContent('How often each question has been shown is still counted');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
