import type { JSX } from 'react';
import type { SlotCheckDto } from '../api/schemas.js';
import type { SittableSlot } from '../package/types.js';

export interface PaletteEntry {
  readonly slot: SittableSlot;
  readonly answered: boolean;
  readonly flagged: boolean;
  readonly current: boolean;
  /** How the question came out, once it is checked (a practice run). Absent for a paper, whose answers are not judged while it is open. */
  readonly outcome?: SlotCheckDto['outcome'];
}

/** What a checked question is called to a screen reader, and the mark it wears on screen: a word and a shape, so that colour is never the only way to tell. */
const CHECKED = {
  correct: { words: ', right', mark: '\u2713', result: 'right' },
  incorrect: { words: ', wrong', mark: '\u2715', result: 'wrong' },
  unattempted: { words: ', answer shown', mark: '\u2013', result: 'other' },
  indeterminate: { words: ', checked', mark: '\u2013', result: 'other' },
} as const;

/** The questions as a compact grid: the one open, the ones answered, the ones flagged and, once checked, right or wrong. The marks are drawn from `data-mark` by the stylesheet, so the words the buttons carry are the ones they always had. */
export function Palette({ entries, onGo, legend = false }: { readonly entries: readonly PaletteEntry[]; readonly onGo: (slotId: string) => void; readonly legend?: boolean }): JSX.Element {
  return (
    <>
      <nav aria-label="Questions" className="qb-palette">
        {entries.map(({ slot, answered, flagged, current, outcome }) => {
          const checked = outcome === undefined ? null : CHECKED[outcome];
          return (
            <button
              key={slot.slotId}
              type="button"
              onClick={() => onGo(slot.slotId)}
              aria-current={current ? 'step' : undefined}
              aria-label={`Question ${slot.ordinal}${answered ? ', answered' : ', not answered'}${flagged ? ', flagged for review' : ''}${checked === null ? '' : checked.words}`}
              {...(answered ? { 'data-answered': '' } : {})}
              {...(checked === null ? (answered ? { 'data-mark': '\u25CF' } : {}) : { 'data-mark': checked.mark, 'data-result': checked.result })}
            >
              {slot.ordinal}
              {flagged ? ' ⚑' : ''}
            </button>
          );
        })}
      </nav>
      {legend ? (
        <p className="qb-legend" aria-hidden="true">
          {'\u25CF'} answered · ⚑ flagged · {'\u2713'} right · {'\u2715'} wrong
        </p>
      ) : null}
    </>
  );
}
