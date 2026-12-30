import { useId, useMemo, useState, type JSX, type KeyboardEvent } from 'react';
import type { Topic } from '../write/write-api.js';

/**
 * One field to find a topic and choose it: typing narrows the list by the name or any part of the path, the arrows move through it and Enter chooses. Once chosen the field holds the whole
 * path, so that two topics of one name are told apart.
 */
export interface TopicFieldProps {
  readonly label: string;
  readonly topics: readonly Topic[];
  readonly chosen: Topic | undefined;
  readonly onChoose: (topic: Topic | null) => void;
  /** Listed first while nothing has been typed: the nearest to a word that matched none. */
  readonly first?: readonly Topic[];
  readonly disabled?: boolean;
  readonly id?: string;
  readonly describedBy?: string | undefined;
  readonly placeholder?: string;
}

/** More than this is not read, only scrolled past: the rest are a few letters away. */
const SHOWN = 30;

/** Every word typed must be somewhere in the path, in any order, so "kinem phys" finds Physics › Mechanics › Kinematics. */
export function narrowed(topics: readonly Topic[], typed: string): readonly Topic[] {
  const words = typed.toLowerCase().split(/[\s›>,]+/u).filter((word) => word !== '');
  return topics.filter((topic) => {
    const path = topic.path.toLowerCase();
    return words.every((word) => path.includes(word));
  });
}

export function TopicField({ label, topics, chosen, onChoose, first = [], disabled = false, id, describedBy, placeholder = 'Type part of a topic’s name' }: TopicFieldProps): JSX.Element {
  const own = useId();
  const inputId = id ?? own;
  const listId = `${own}-list`;
  /** What has been typed since the field was opened; `null` while it only shows the chosen topic. */
  const [typed, setTyped] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);

  const found = useMemo(() => {
    const matching = narrowed(topics, typed ?? '');
    if ((typed ?? '') !== '' || first.length === 0) return matching;
    return [...first, ...matching.filter((topic) => !first.some((one) => one.conceptIdentityId === topic.conceptIdentityId))];
  }, [topics, typed, first]);
  const shown = found.slice(0, SHOWN);
  const active = open ? shown[Math.min(at, shown.length - 1)] : undefined;

  const close = (): void => {
    setOpen(false);
    setTyped(null);
    setAt(0);
  };
  const choose = (topic: Topic): void => {
    onChoose(topic);
    close();
  };

  const move = (by: number): void => {
    if (!open) {
      setOpen(true);
      return;
    }
    const next = (Math.min(at, shown.length - 1) + by + shown.length) % Math.max(1, shown.length);
    setAt(next);
    document.getElementById(`${listId}-${next}`)?.scrollIntoView?.({ block: 'nearest' });
  };

  const key = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      move(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (active !== undefined) choose(active);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  return (
    <div className="qb-field qb-combobox">
      <label htmlFor={inputId}>{label}</label>
      <input
        id={inputId}
        role="combobox"
        type="text"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        {...(active === undefined ? {} : { 'aria-activedescendant': `${listId}-${shown.indexOf(active)}` })}
        {...(describedBy === undefined ? {} : { 'aria-describedby': describedBy })}
        disabled={disabled}
        placeholder={placeholder}
        value={typed ?? chosen?.path ?? ''}
        onChange={(event) => {
          setTyped(event.target.value);
          setOpen(true);
          setAt(0);
        }}
        onClick={() => setOpen(true)}
        onFocus={(event) => event.target.select()}
        onBlur={() => {
          // a field emptied and left is a topic taken away; anything else typed and not chosen is forgotten
          if (typed === '') onChoose(null);
          close();
        }}
        onKeyDown={key}
      />
      <ul id={listId} role="listbox" aria-label={label} className="qb-combobox__list" hidden={!open || shown.length === 0}>
        {open
          ? shown.map((topic, index) => (
              <li
                key={topic.conceptIdentityId}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={topic === active}
                // the press must not take the focus from the field, which would close the list before the click lands
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(topic)}
              >
                {topic.path}
              </li>
            ))
          : null}
      </ul>
      <p role="status" className="qb-hint">
        {!open ? '' : found.length === 0 ? 'No topic matches.' : found.length > shown.length ? `${shown.length} of ${found.length} topics shown. Keep typing to narrow them.` : `${found.length} ${found.length === 1 ? 'topic' : 'topics'}.`}
      </p>
    </div>
  );
}
