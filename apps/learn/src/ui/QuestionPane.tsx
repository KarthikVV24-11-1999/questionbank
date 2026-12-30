import type { JSX } from 'react';
import { ContentRenderer } from '@questionbank/content-renderer';
import type { SlotCheckDto } from '../api/schemas.js';
import type { SittableSlot } from '../package/types.js';

/**
 * One question. It reads the answer it shows from the engine's projection (handed in) and reports a choice by calling `onAnswer`: it keeps
 * nothing of its own, so the control it draws is checked or not because the log says so.
 */
type Answer = string | number | readonly (string | number)[] | null;

const body = (value: unknown) => value as Parameters<typeof ContentRenderer>[0]['body'];

export interface QuestionPaneProps {
  readonly slot: SittableSlot;
  readonly stimulus: unknown;
  readonly answer: Answer;
  readonly onAnswer: (answer: string | readonly string[]) => void;
  readonly onClear: () => void;
  /** The question is checked: its controls are locked, because a checked answer is final (ADR-0066). */
  readonly locked?: boolean;
  /** The screen puts its own way to clear the answer somewhere else. */
  readonly withoutClear?: boolean;
  /** The right answer, once the question is checked and the server has said it; marked beside the learner's own, in words as well as colour. Never given for a paper. */
  readonly correct?: SlotCheckDto['correct'];
}

/** How an option stands once its question is checked: in words first, so that colour is never the only way to tell. */
function markOf(chosen: boolean, right: boolean): string | null {
  if (chosen && right) return 'Your answer, and correct';
  if (right) return 'The correct answer';
  if (chosen) return 'Your answer';
  return null;
}

export function QuestionPane({ slot, stimulus, answer, onAnswer, onClear, locked = false, withoutClear = false, correct }: QuestionPaneProps): JSX.Element {
  const item = slot.item;
  const chosen = new Set(Array.isArray(answer) ? answer.map(String) : answer === null ? [] : [String(answer)]);
  const options = [...(item.options ?? [])].sort((a, b) => a.ordinal - b.ordinal);

  return (
    <section aria-label={`Question ${slot.ordinal}`} className="qb-question">
      {stimulus === undefined ? null : (
        <aside aria-label="Passage" className="qb-passage">
          <ContentRenderer body={body(stimulus)} surface="offline" />
        </aside>
      )}
      <div>
        <ContentRenderer body={body(item.stem)} surface="offline" />
      </div>

      {item.itemType === 'SINGLE_CORRECT_MCQ' || item.itemType === 'MULTIPLE_CORRECT_MCQ' ? (
        <fieldset className="qb-options">
          <legend>{item.itemType === 'MULTIPLE_CORRECT_MCQ' ? 'Choose every option that is correct' : 'Choose one option'}</legend>
          {options.map((option) => {
            const single = item.itemType === 'SINGLE_CORRECT_MCQ';
            const mark = correct?.kind === 'options' ? markOf(chosen.has(option.optionId), correct.optionIds.includes(option.optionId)) : null;
            const right = correct?.kind === 'options' && correct.optionIds.includes(option.optionId);
            return (
              <label key={option.optionId} className="qb-option" {...(mark === null ? {} : { 'data-mark': right ? 'right' : 'wrong' })} {...(locked ? { 'data-locked': '' } : {})}>
                <input
                  type={single ? 'radio' : 'checkbox'}
                  name={`q-${slot.slotId}`}
                  disabled={locked}
                  checked={chosen.has(option.optionId)}
                  onChange={() => {
                    if (single) onAnswer(option.optionId);
                    else {
                      const next = new Set(chosen);
                      if (next.has(option.optionId)) next.delete(option.optionId);
                      else next.add(option.optionId);
                      if (next.size === 0) onClear();
                      else onAnswer([...next].sort());
                    }
                  }}
                />
                <span className="qb-option__body">
                  <ContentRenderer body={body(option.body)} surface="offline" />
                  {mark === null ? null : <strong className="qb-option__mark">{mark}</strong>}
                </span>
              </label>
            );
          })}
        </fieldset>
      ) : null}

      {item.itemType === 'NUMERIC' ? (
        <label className="qb-field">
          Your answer{item.numericInput?.unitCanonical === undefined ? '' : ` (in ${item.numericInput.unitCanonical})`}
          <input
            type="text"
            inputMode="decimal"
            value={answer === null || Array.isArray(answer) ? '' : String(answer)}
            disabled={locked}
            onChange={(event) => (event.target.value.trim().length === 0 ? onClear() : onAnswer(event.target.value))}
          />
        </label>
      ) : null}

      {item.itemType === 'MATCHING' ? (
        <MatchingControls slot={slot} chosen={[...chosen]} onAnswer={onAnswer} onClear={onClear} locked={locked} />
      ) : null}

      {correct?.kind === 'value' ? (
        <p>
          <strong>The correct answer:</strong> {correct.value}
          {correct.unit === undefined ? '' : ` ${correct.unit}`}
        </p>
      ) : null}
      {correct?.kind === 'matches' ? (
        <div>
          <strong>The correct matches:</strong>
          <ul>
            {correct.matches.map((pair) => (
              <li key={pair.left}>
                {pair.left} goes with {pair.right}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {locked || withoutClear ? null : (
        <button type="button" onClick={onClear} disabled={answer === null}>
          Clear my answer
        </button>
      )}
    </section>
  );
}

/** Matching is answered as a list of `left:right` pairs, which is how scoring reads it. */
function MatchingControls({ slot, chosen, onAnswer, onClear, locked }: { readonly slot: SittableSlot; readonly chosen: readonly string[]; readonly onAnswer: QuestionPaneProps['onAnswer']; readonly onClear: () => void; readonly locked: boolean }): JSX.Element {
  const left = slot.item.matchingLeft ?? [];
  const right = slot.item.matchingRight ?? [];
  const pairs = new Map(chosen.map((pair) => pair.split(':') as [string, string]));
  return (
    <div role="group" aria-label="Match each item">
      {left.map((member) => (
        <label key={member.memberId} className="qb-field">
          <ContentRenderer body={body(member.body)} surface="offline" />
          <select
            disabled={locked}
            value={pairs.get(member.memberId) ?? ''}
            onChange={(event) => {
              const next = new Map(pairs);
              if (event.target.value === '') next.delete(member.memberId);
              else next.set(member.memberId, event.target.value);
              if (next.size === 0) onClear();
              else onAnswer([...next].map(([l, r]) => `${l}:${r}`).sort());
            }}
          >
            <option value="">Choose…</option>
            {right.map((candidate) => (
              <option key={candidate.memberId} value={candidate.memberId}>
                {candidate.memberId}
              </option>
            ))}
          </select>
        </label>
      ))}
    </div>
  );
}
