import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SittableSlot } from '../package/types.js';
import { Palette, type PaletteEntry } from './Palette.js';
import { standingKind } from './standing-words.js';

afterEach(cleanup);

const slot = (ordinal: number) => ({ slotId: `slot-${ordinal}`, ordinal }) as unknown as SittableSlot;
const entry = (ordinal: number, rest: Partial<PaletteEntry> = {}): PaletteEntry => ({ slot: slot(ordinal), answered: false, flagged: false, current: false, ...rest });
const show = (entries: PaletteEntry[], extra: { legend?: boolean; onGo?: (id: string) => void } = {}) => render(<Palette entries={entries} onGo={extra.onGo ?? (() => undefined)} {...(extra.legend === undefined ? {} : { legend: extra.legend })} />);

/** What the stylesheet draws from `data-mark`; a button that has a mark has a shape as well as a colour (Track Q). */
const mark = (name: RegExp) => screen.getByRole('button', { name }).getAttribute('data-mark');

describe('the palette says how each question stands in words and in a mark, never in colour alone (Track Q)', () => {
  it('names a paper question by whether it is answered and flagged, with a mark only for an answer', () => {
    show([entry(1), entry(2, { answered: true }), entry(3, { flagged: true, current: true })]);
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Question 1, not answered', 'Question 2, answered', 'Question 3, not answered, flagged for review']);
    expect(mark(/Question 1/u)).toBeNull();
    expect(mark(/Question 2/u)).toBe('\u25CF');
    expect(screen.getByRole('button', { name: /Question 3/u })).toHaveAttribute('aria-current', 'step');
  });

  it('adds right, wrong and answer shown to a checked question, each with its own mark and result', () => {
    show([
      entry(1, { answered: true, outcome: 'correct' }),
      entry(2, { answered: true, outcome: 'incorrect' }),
      entry(3, { outcome: 'unattempted' }),
      entry(4, { answered: true, outcome: 'indeterminate' }),
    ]);
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([
      'Question 1, answered, right',
      'Question 2, answered, wrong',
      'Question 3, not answered, answer shown',
      'Question 4, answered, checked',
    ]);
    expect(['correct', 'incorrect', 'unattempted', 'indeterminate'].map((_, index) => screen.getAllByRole('button')[index]!.getAttribute('data-mark'))).toEqual(['\u2713', '\u2715', '\u2013', '\u2013']);
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('data-result'))).toEqual(['right', 'wrong', 'other', 'other']);
  });

  it('draws the legend only when asked, and hides it from a screen reader, which has the words', () => {
    const { container, rerender } = show([entry(1)]);
    expect(container.querySelector('.qb-legend')).toBeNull();
    rerender(<Palette entries={[entry(1)]} onGo={() => undefined} legend />);
    const legend = container.querySelector('.qb-legend');
    expect(legend).toHaveAttribute('aria-hidden', 'true');
    expect(legend).toHaveTextContent(/answered.*flagged.*right.*wrong/u);
  });

  it('goes to the question that is pressed', async () => {
    const onGo = vi.fn();
    show([entry(1), entry(2)], { onGo });
    await userEvent.click(screen.getByRole('button', { name: /Question 2/u }));
    expect(onGo).toHaveBeenCalledWith('slot-2');
  });
});

describe('standingKind: which shape a topic is drawn with', () => {
  it('is the state when it is stated, early when it is only a lean, and none when it is not assessed', () => {
    expect(standingKind({ kind: 'asserted', state: 'weak', confidence: 0.9 })).toBe('weak');
    expect(standingKind({ kind: 'asserted', state: 'developing', confidence: 0.6 })).toBe('developing');
    expect(standingKind({ kind: 'asserted', state: 'strong', confidence: 0.8 })).toBe('strong');
    expect(standingKind({ kind: 'tentative', leaning: 'weak' })).toBe('early');
    expect(standingKind({ kind: 'unassessed' })).toBe('none');
  });
});
