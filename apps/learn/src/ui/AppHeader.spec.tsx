import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { IdentityApi } from '../api/identity-api.js';
import { ago } from './ago.js';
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
