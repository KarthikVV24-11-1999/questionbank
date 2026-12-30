import { describe, expect, it } from 'vitest';
import { ago, dayAndTime } from './when.js';

const now = Date.parse('2026-12-30T12:00:00.000Z');
const before = (minutes: number): string => new Date(now - minutes * 60_000).toISOString();

describe('how long ago', () => {
  it.each([
    [0, 'just now'],
    [1, '1 minute ago'],
    [59, '59 minutes ago'],
    [60, '1 hour ago'],
    [23 * 60, '23 hours ago'],
    [24 * 60, 'yesterday'],
    [6 * 24 * 60, '6 days ago'],
  ])('%i minutes is "%s"', (minutes, words) => expect(ago(before(minutes), now)).toBe(words));

  it('is the date past a week, and nothing for what is not a time', () => {
    expect(ago('2026-11-02T12:00:00.000Z', now)).toBe('2 Nov 2026');
    expect(ago('', now)).toBe('');
    expect(dayAndTime('')).toBe('');
    expect(dayAndTime(before(0))).toMatch(/30 Dec.*\d:\d\d/u);
  });
});
