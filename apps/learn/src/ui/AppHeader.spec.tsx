import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { IdentityApi } from '../api/identity-api.js';
import { ago } from './ago.js';
import userEvent from '@testing-library/user-event';
import { FakeIdentityApi } from '../testing/identity-fakes.js';
import { AppHeader } from './AppHeader.js';
import { inPaperOrder } from './subjects.js';

afterEach(cleanup);

const at = (address: string) => {
  render(<AppHeader identity={{} as IdentityApi} address={address} onOpen={() => undefined} />);
  const main = screen.getByRole('navigation', { name: 'Main' });
  return { main, current: within(main).getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page').map((link) => link.textContent) };
};

describe('the top of every page', () => {
  it('names the product and the three places, and marks the one the person is in', () => {
    const { main, current } = at('?');
    expect(screen.getByRole('link', { name: 'Question Bank' })).toHaveAttribute('href', '?');
    expect(within(main).getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')])).toEqual([['Home', '?'], ['Practice', '?map=chapters'], ['Where you stand', '?map=1']]);
    expect(current).toEqual(['Home']);
    cleanup();
    expect(at('?map=chapters').current).toEqual(['Practice']);
    cleanup();
    expect(at('?map=1&subject=s').current).toEqual(['Where you stand']);
    cleanup();
    expect(at('?topic=t').current).toEqual(['Where you stand']);
    cleanup();
    expect(at('?onboarding=exam').current).toEqual([]);
  });
});

describe('a student deleting their own account', () => {
  const open = async () => {
    const identity = new FakeIdentityApi();
    identity.session = true;
    const opened: string[] = [];
    const user = userEvent.setup();
    render(<AppHeader identity={identity} address="?" onOpen={(href) => opened.push(href)} />);
    await user.click(screen.getByText('Account'));
    await user.click(screen.getByText('Delete my account'));
    const panel = screen.getByRole('region', { name: 'Delete your account' });
    return { identity, opened, user, form: within(panel), panel };
  };

  it('says what goes, asks for the password, and then leaves for the sign-in screen', async () => {
    const { identity, opened, user, form, panel } = await open();
    expect(panel).toHaveTextContent('This cannot be undone.');
    expect(identity.calls).toEqual([]);
    await user.type(form.getByLabelText('Your password'), 'my long password');
    await user.click(form.getByRole('button', { name: 'Delete it for good' }));
    expect(identity.calls).toEqual(['deleteAccount my long password']);
    expect(opened).toEqual(['?auth=signin&deleted=1']);
  });

  it('says why when it is refused, and can be put away with nothing done', async () => {
    const { identity, opened, user, form } = await open();
    identity.refuse.deleteAccount = new Error('That password is not right.');
    await user.type(form.getByLabelText('Your password'), 'not it');
    await user.click(form.getByRole('button', { name: 'Delete it for good' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That password is not right.');
    expect(opened).toEqual([]);
    await user.click(form.getByRole('button', { name: 'Keep it' }));
    expect(screen.getByText('Delete my account').closest('details')!.open).toBe(false);
    expect(form.getByLabelText('Your password')).toHaveValue('');
  });
});

describe('how long ago, and the order of the subjects', () => {
  const now = Date.UTC(2026, 11, 29, 12, 0, 0);
  const before = (seconds: number): string => new Date(now - seconds * 1_000).toISOString();

  it('says it as a person does, and gives the date once it is more than a month back', () => {
    expect([ago(before(20), now), ago(before(60), now), ago(before(2 * 3_600), now), ago(before(3 * 86_400), now)]).toEqual(['just now', '1 minute ago', '2 hours ago', '3 days ago']);
    expect(ago(before(40 * 86_400), now)).toMatch(/2026/u);
  });

  it('puts Physics, Chemistry and then Mathematics or Biology, and keeps any other where it was, after them', () => {
    expect(inPaperOrder(['Botany', 'Biology', 'Chemistry', 'Mathematics', 'Physics'], (name) => name)).toEqual(['Physics', 'Chemistry', 'Mathematics', 'Biology', 'Botany']);
  });
});
