import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { accessibilityViolations } from '../testing/accessibility.js';
import { ME, memoryStaff } from '../testing/staff-fakes.js';
import { Access, NO_STAFF_ROLE } from './Access.js';


describe('who may open the Studio', () => {
  it('asks for an email and a password when nobody is signed in, and lets the person in when they are right', async () => {
    const { api, calls } = memoryStaff({ me: null, password: 'right' });
    render(<Access api={api}>{(me) => <p>Welcome {me.userId}</p>}</Access>);
    await userEvent.type(await screen.findByLabelText('Email'), 'a@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That email and password do not match.');
    await userEvent.clear(screen.getByLabelText('Password'));
    await userEvent.type(screen.getByLabelText('Password'), 'right');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Welcome u-me')).toBeInTheDocument();
    expect(calls.filter((call) => call.startsWith('signIn'))).toEqual(['signIn a@example.com', 'signIn a@example.com']);
  });

  it('shows one sentence, and no screen, to someone who is signed in with no role in the Studio, and lets them sign out', async () => {
    const { api, calls } = memoryStaff({ me: ME(['learner']) });
    render(<Access api={api}>{() => <p>the studio</p>}</Access>);
    expect(await screen.findByText(NO_STAFF_ROLE)).toBeInTheDocument();
    expect(screen.queryByText('the studio')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in to the Studio' })).toBeInTheDocument();
    expect(calls).toContain('signOut');
  });

  it('opens the Studio, handing it who the person is, for any one staff role', async () => {
    for (const role of ['author', 'reviewer', 'content_ops', 'curriculum_curator', 'exam_owner', 'ops', 'admin']) {
      const { api } = memoryStaff({ me: ME(['learner', role]) });
      const view = render(<Access api={api}>{(me) => <p>in as {me.roles.join(',')}</p>}</Access>);
      expect(await screen.findByText(`in as learner,${role}`), role).toBeInTheDocument();
      view.unmount();
    }
  });

  it('does not show a sign-in form to someone who may be signed in when the service cannot be reached, and tries again when asked', async () => {
    const { api, state } = memoryStaff({ me: ME(['author']) });
    let reachable = false;
    const flaky = { ...api, me: async () => { if (!reachable) throw new Error('The Studio could not reach the service. Check your connection and try again.'); return state.me; } };
    render(<Access api={flaky}>{() => <p>the studio</p>}</Access>);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not reach the service');
    expect(screen.queryByLabelText('Email')).toBeNull();
    reachable = true;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('the studio')).toBeInTheDocument();
  });

  it('does not say the person is signed out until the server has ended the session', async () => {
    const { api } = memoryStaff({ me: ME(['author']) });
    const stuck = { ...api, signOut: async () => { throw new Error('You could not be signed out.'); } };
    render(<Access api={stuck}>{(_me, signOut) => <button type="button" onClick={signOut}>leave</button>}</Access>);
    await userEvent.click(await screen.findByRole('button', { name: 'leave' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You could not be signed out.');
    expect(screen.queryByLabelText('Email')).toBeNull();
  });

  it('sends a link to someone who has forgotten their password, from the sign-in, without saying whether the address has an account', async () => {
    const { api, calls } = memoryStaff({ me: null });
    render(<Access api={api}>{() => null}</Access>);
    await userEvent.click(await screen.findByRole('button', { name: 'Forgotten your password?' }));
    await userEvent.type(screen.getByLabelText('Email'), 'a@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send the link' }));
    expect(await screen.findByRole('status')).toHaveTextContent('If that address has an account, a message is on its way.');
    expect(calls).toContain('requestRecovery a@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(screen.getByRole('heading', { name: 'Sign in to the Studio' })).toBeInTheDocument();
  });

  it('opens a link to choose a new password as that, changes it, and takes the code out of the address', async () => {
    window.history.replaceState(null, '', '/#reset=abcdefgh12345678');
    const { api, calls } = memoryStaff({ me: null });
    render(<Access api={api}>{() => null}</Access>);
    await userEvent.type(await screen.findByLabelText(/New password/u), 'a long new password');
    await userEvent.click(screen.getByRole('button', { name: 'Change my password' }));
    // the page says it is opening before it says this, so the words are waited for and not the first thing that reports
    expect(await screen.findByText(/Your password is changed\./u)).toBeInTheDocument();
    expect(calls).toContain('resetPassword abcdefgh12345678 a long new password');
    expect(window.location.hash).toBe('');
  });

  it('welcomes an invited person, sets their password, signs them in and opens the Studio as somebody who has just arrived', async () => {
    window.history.replaceState(null, '', '/#invite=abcdefgh12345678');
    const { api, calls } = memoryStaff({ me: null, password: 'a long new password' });
    render(<Access api={api}>{(_me, _signOut, here) => <p>{here ? 'Just arrived' : 'Was already here'}</p>}</Access>);
    expect(await screen.findByRole('heading', { name: 'Welcome to the Studio' })).toBeInTheDocument();
    expect(await screen.findByText('new@school.test')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/^Password/u), 'a long new password');
    await userEvent.click(screen.getByRole('button', { name: 'Set my password' }));
    expect(await screen.findByText('Just arrived')).toBeInTheDocument();
    expect(calls.slice(0, 4)).toEqual(expect.arrayContaining(['invitation abcdefgh12345678', 'acceptInvitation abcdefgh12345678 a long new password', 'signIn new@school.test']));
    expect(window.location.hash).toBe('');
  });

  it('says at once that a link no longer holds, and asks for no password', async () => {
    window.history.replaceState(null, '', '/#invite=abcdefgh12345678');
    const { api } = memoryStaff({ me: null });
    api.invitation = async () => Promise.reject(new Error('That link has been used or is out of date. Ask for a new one.'));
    render(<Access api={api}>{() => null}</Access>);
    expect(await screen.findByRole('alert')).toHaveTextContent('used or is out of date');
    expect(screen.queryByLabelText(/^Password/u)).toBeNull();
  });

  it('says why an invitation could not be used, and leaves the way to sign in', async () => {
    window.history.replaceState(null, '', '/#invite=abcdefgh12345678');
    const { api } = memoryStaff({ me: null });
    api.acceptInvitation = async () => Promise.reject(new Error('That link has been used or is out of date. Ask for a new one.'));
    render(<Access api={api}>{() => null}</Access>);
    await userEvent.type(await screen.findByLabelText(/^Password/u), 'a long new password');
    await userEvent.click(screen.getByRole('button', { name: 'Set my password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('used or is out of date');
    await userEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(await screen.findByRole('heading', { name: 'Sign in to the Studio' })).toBeInTheDocument();
  });

  it('puts the address back to the front when a person signs out, so the next one does not start on their page', async () => {
    window.history.replaceState(null, '', '/people');
    const { api } = memoryStaff({ me: ME(['admin']) });
    render(<Access api={api}>{(_me, signOut) => <button type="button" onClick={signOut}>leave</button>}</Access>);
    await userEvent.click(await screen.findByRole('button', { name: 'leave' }));
    await screen.findByRole('heading', { name: 'Sign in to the Studio' });
    expect(window.location.pathname).toBe('/');
  });

  it('scans clean at the sign-in, and at the sentence for someone with no role', async () => {
    const out = render(<Access api={memoryStaff({ me: null }).api}>{() => null}</Access>);
    await screen.findByRole('heading', { name: 'Sign in to the Studio' });
    expect(await accessibilityViolations(out.container)).toEqual([]);
    out.unmount();
    const none = render(<Access api={memoryStaff({ me: ME(['learner']) }).api}>{() => null}</Access>);
    await screen.findByText(NO_STAFF_ROLE);
    expect(await accessibilityViolations(none.container)).toEqual([]);
  });
});
