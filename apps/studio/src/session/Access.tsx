import { useCallback, useEffect, useId, useState, type FormEvent, type JSX, type ReactNode } from 'react';
import { STAFF_ROLES, type Me } from '@questionbank/contracts/staff-identity';
import type { StaffApi } from './staff-api.js';

/**
 * Who may open the Studio. Three answers and no more: nobody is signed in (a form), someone is signed in with no role in the Studio (one sentence), or someone is
 * signed in with one (the Studio, handed who they are). The decision is the server's: `me()` is read from the session on every load, and a role taken away is gone at the next
 * one. The page keeps nothing of its own about who a person is.
 */
export interface AccessProps {
  readonly api: StaffApi;
  /** `signedInHere` is true when this page has just taken the person's password, not when it found them already signed in. */
  readonly children: (me: Me, signOut: () => void, signedInHere: boolean) => ReactNode;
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
  const [signedInHere, setSignedInHere] = useState(false);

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
      () => {
        // the next person to sign in in this window starts at the front, not on the page the last one left open
        window.history.replaceState(null, '', '/');
        setState({ kind: 'out' });
      },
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
  if (state.kind === 'out') return <SignIn api={api} onSignedIn={() => { setSignedInHere(true); setState({ kind: 'opening' }); setTries(tries + 1); }} />;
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
  return <>{children(state.me, signOut, signedInHere)}</>;
}

function SignIn({ api, onSignedIn }: { readonly api: StaffApi; readonly onSignedIn: () => void }): JSX.Element {
  const emailId = useId();
  const passwordId = useId();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const [forgotten, setForgotten] = useState(false);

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

  if (forgotten) return <Recovery api={api} onBack={() => setForgotten(false)} />;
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
      <button type="button" className="qb-button--quiet" onClick={() => setForgotten(true)}>
        Forgotten your password?
      </button>
    </main>
  );
}

function Recovery({ api, onBack }: { readonly api: StaffApi; readonly onBack: () => void }): JSX.Element {
  const emailId = useId();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    api.requestRecovery(email).then(
      () => {
        setBusy(false);
        setAsked(true);
      },
      (error: unknown) => {
        setBusy(false);
        setProblem(error instanceof Error ? error.message : 'That could not be sent.');
      },
    );
  };

  return (
    <main className="qb-studio-access">
      <h1>Forgotten your password?</h1>
      <p>Type your email address and, if it has an account, we will send you a link to choose a new password.</p>
      {asked ? <p role="status">If that address has an account, a message is on its way.</p> : null}
      <form onSubmit={submit}>
        <label htmlFor={emailId}>Email</label>
        <input id={emailId} type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} />
        {problem === null ? null : <p role="alert">{problem}</p>}
        <button type="submit" className="qb-button--main" disabled={busy}>
          Send the link
        </button>
      </form>
      <button type="button" className="qb-button--quiet" onClick={onBack}>
        Back to sign in
      </button>
    </main>
  );
}
