import { useId, useState, type FormEvent, type JSX } from 'react';
import { Dialog } from '../shell/Dialog.js';

/** Asks for the password before something that is not undone lightly, then does it. It stands over the page, so that it is seen wherever the person had scrolled to. */
export function PasswordCheck({ saying, stepUp, onDone, onCancel }: { readonly saying: string; readonly stepUp: (password: string) => Promise<void>; readonly onDone: () => void; readonly onCancel: () => void }): JSX.Element {
  const [refused, setRefused] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const id = useId();

  const check = (event: FormEvent): void => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setRefused(null);
    stepUp(password).then(
      () => {
        setPassword('');
        setBusy(false);
        onDone();
      },
      (error: unknown) => {
        setBusy(false);
        // said here, where the person is looking
        setRefused(error instanceof Error ? error.message : 'That password could not be checked.');
      },
    );
  };

  return (
    <Dialog label="Check it is you" onClose={onCancel}>
    <form onSubmit={check} aria-label="Password check">
      <p>{saying}</p>
      {refused === null ? null : <p role="alert" className="qb-note">{refused}</p>}
      <label htmlFor={id} className="qb-field">
        Your password
        <input id={id} type="password" autoComplete="current-password" required autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
      </label>
      <div className="qb-inline">
        <button type="submit" className="qb-button--main" disabled={busy}>
          Go on
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
    </Dialog>
  );
}
