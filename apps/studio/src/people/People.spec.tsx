import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { accessibilityViolations } from '../testing/accessibility.js';
import { PERSON, memoryStaff } from '../testing/staff-fakes.js';
import { People } from './People.js';

const people = [PERSON('boss@example.com', ['learner', 'admin'], 'u-me'), PERSON('asha@example.com', ['learner']), PERSON('ravi@example.com', ['learner', 'author'])];

describe('the page an administrator keeps people on (Track R)', () => {
  it('lists everyone with their roles in plain words, and offers no way to change the administrator\'s own', async () => {
    const { api } = memoryStaff({ people });
    render(<People api={api} myUserId="u-me" />);
    const row = (await screen.findByRole('row', { name: /ravi@example.com/u }));
    expect(within(row).getByText('Author')).toBeInTheDocument();
    const mine = screen.getByRole('row', { name: /boss@example.com/u });
    expect(within(mine).getByText(/\(you\)/u)).toBeInTheDocument();
    expect(within(mine).queryByRole('button')).toBeNull();
  });

  it('asks for the password when the server says so, then makes the change, with the person typing it once', async () => {
    const { api, calls } = memoryStaff({ people, password: 'right', needsStepUp: true });
    render(<People api={api} myUserId="u-me" />);
    await screen.findByText('asha@example.com');
    await userEvent.type(screen.getByLabelText('Email of the person'), 'asha@example.com');
    await userEvent.selectOptions(screen.getByLabelText('Role'), 'reviewer');
    await userEvent.click(screen.getByRole('button', { name: 'Give the role' }));
    expect(await screen.findByText(/type your password again/u)).toHaveTextContent('give the reviewer role');
    await userEvent.type(screen.getByLabelText('Your password'), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Go on' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That password is not right.');
    await userEvent.clear(screen.getByLabelText('Your password'));
    await userEvent.type(screen.getByLabelText('Your password'), 'right');
    await userEvent.click(screen.getByRole('button', { name: 'Go on' }));
    expect(await within(await screen.findByRole('row', { name: /asha@example.com/u })).findByText('Reviewer')).toBeInTheDocument();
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
    await userEvent.click(screen.getByRole('button', { name: 'Give the role' }));
    await screen.findByLabelText('Your password');
    expect(await accessibilityViolations(view.container)).toEqual([]);
  });
});
