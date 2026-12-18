import { useCallback, useEffect, useId, useState, type FormEvent, type JSX, type ReactNode } from 'react';
import { STAFF_ROLES, type Me } from '@questionbank/contracts/staff-identity';
import type { StaffApi } from './staff-api.js';

/**
 * Who may open the Studio (Track R). Three answers and no more: nobody is signed in (a form), someone is signed in with no role in the Studio (one sentence), or someone is
 * signed in with one (the Studio, handed who they are). The decision is the server's: `me()` is read from the session on every load, and a role taken away is gone at the next
 * one. The page keeps nothing of its own about who a person is.
 */
export interface AccessProps {
  readonly api: StaffApi;
  readonly children: (me: Me, signOut: () => void) => ReactNode;
}

type State =
  | { readonly kind: 'opening' }
  | { readonly kind: 'out' }
  | { readonly kind: 'in'; readonly me: Me }
  | { readonly kind: 'failed'; readonly message: string };

export const NO_STAFF_ROLE = 'You are signed in, but this account has no role in the Studio. Ask an administrator to give you one.';

export function Access({ api, children }: AccessProps): JSX.Element {
  const [state, setState] = useState<State>({ kind: 'opening' });
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let current = true;
    api.me().then(
      (me) => current && setState(me === null ? { kind: 'out' } : { kind: 'in', me }),
      (error: unknown) => current && setState({ kind: 'failed', message: error instanceof Error ? error.message : 'The Studio could not be opened.' }),
    );
    return () => {
      current = false;
    };
  }, [api, tries]);

  const signOut = useCallback((): void => {
    // signed out on the server first: the page does not claim it before it is true
    void api.signOut().then(
      () => setState({ kind: 'out' }),
      (error: unknown) => setState({ kind: 'failed', message: error instanceof Error ? error.message : 'You could not be signed out.' }),
    );
  }, [api]);

  if (state.kind === 'opening') return <p role="status">Opening the Studio…</p>;
  if (state.kind === 'failed') {
    return (
      <main className="qb-studio-access">
        <p role="alert">{state.message}</p>
        <button type="button" onClick={() => { setState({ kind: 'opening' }); setTries(tries + 1); }}>
          Try again
        </button>
      </main>
    );
  }
  if (state.kind === 'out') return <SignIn api={api} onSignedIn={() => { setState({ kind: 'opening' }); setTries(tries + 1); }} />;
  if (!state.me.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role))) {
    return (
      <main className="qb-studio-access">
        <p>{NO_STAFF_ROLE}</p>
        <button type="button" onClick={signOut}>
          Sign out
        </button>
      </main>
    );
  }
  return <>{children(state.me, signOut)}</>;
}

function SignIn({ api, onSignedIn }: { readonly api: StaffApi; readonly onSignedIn: () => void }): JSX.Element {
  const emailId = useId();
  const passwordId = useId();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    api.signIn(email, password).then(
      () => {
        setPassword('');
        onSignedIn();
      },
      (error: unknown) => {
        setBusy(false);
        setProblem(error instanceof Error ? error.message : 'You could not be signed in.');
      },
    );
  };

  return (
    <main className="qb-studio-access">
      <h1>Sign in to the Studio</h1>
      <form onSubmit={submit}>
        <label htmlFor={emailId}>Email</label>
        <input id={emailId} type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} />
        <label htmlFor={passwordId}>Password</label>
        <input id={passwordId} type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
        {problem === null ? null : <p role="alert">{problem}</p>}
        <button type="submit" className="qb-button--main" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </main>
  );
}
