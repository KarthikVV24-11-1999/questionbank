import { useRef, type JSX, type KeyboardEvent } from 'react';

export interface MenuItem {
  readonly label: string;
  /** What a screen reader is told, where the label alone does not say which row it is of. */
  readonly name: string;
  readonly run: () => void;
  /** For what cannot be taken back: drawn apart and in the colour of a warning. */
  readonly grave?: boolean;
}

/** The things done less often to one row, behind one button. It closes when one is chosen, on Escape, and when the focus leaves it. */
export function Menu({ name, items }: { readonly name: string; readonly items: readonly MenuItem[] }): JSX.Element {
  const box = useRef<HTMLDetailsElement>(null);
  const close = (): void => {
    if (box.current !== null) box.current.open = false;
  };
  const key = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    close();
    box.current?.querySelector('summary')?.focus();
  };

  return (
    <details ref={box} className="qb-more" onKeyDown={key} onBlur={(event) => (event.currentTarget.contains(event.relatedTarget) ? undefined : close())}>
      <summary className="qb-button" aria-label={name}>
        More
      </summary>
      <ul className="qb-plain">
        {items.map((item) => (
          <li key={item.label}>
            <button
              type="button"
              aria-label={item.name}
              {...(item.grave === true ? { className: 'qb-grave' } : {})}
              onClick={() => {
                close();
                item.run();
              }}
            >
              {item.label}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
