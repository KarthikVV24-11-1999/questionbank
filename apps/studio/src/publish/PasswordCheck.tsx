import { useId, useState, type FormEvent, type JSX } from 'react';

/** Asks for the password before something that changes what students are given, then does it. */
export function PasswordCheck({ saying, stepUp, onDone, onProblem }: { readonly saying: string; readonly stepUp: (password: string) => Promise<void>; readonly onDone: () => void; readonly onProblem: (message: string) => void }): JSX.Element {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const id = useId();

  const check = (event: FormEvent): void => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    stepUp(password).then(
      () => {
        setPassword('');
        setBusy(false);
        onDone();
      },
      (error: unknown) => {
        setBusy(false);
        onProblem(error instanceof Error ? error.message : 'That password could not be checked.');
      },
    );
  };

  return (
    <form onSubmit={check} aria-label="Password check" className="qb-card">
      <p>{saying}</p>
      <label htmlFor={id} className="qb-field">
        Your password
        <input id={id} type="password" autoComplete="current-password" required autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
      </label>
      <button type="submit" className="qb-button--main" disabled={busy}>
        Go on
      </button>
    </form>
  );
}
