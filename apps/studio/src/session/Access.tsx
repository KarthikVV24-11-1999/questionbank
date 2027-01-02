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

/** The code of a link to choose a new password, from the part of the address after `#`, which a browser sends to no server. */
const resetCodeOf = (hash: string): string | null => /^#reset=([A-Za-z0-9_-]{8,256})$/u.exec(hash)?.[1] ?? null;

const inviteCodeOf = (hash: string): string | null => /^#invite=([A-Za-z0-9_-]{8,256})$/u.exec(hash)?.[1] ?? null;

export function Access({ api, children }: AccessProps): JSX.Element {
  const [code, setCode] = useState(() => resetCodeOf(window.location.hash));
  const [invitation, setInvitation] = useState(() => inviteCodeOf(window.location.hash));
  const [changed, setChanged] = useState(false);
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

  if (invitation !== null) {
    const leave = (signedIn: boolean): void => {
      window.history.replaceState(null, '', '/');
      setInvitation(null);
      setSignedInHere(signedIn);
      setState({ kind: 'opening' });
      setTries(tries + 1);
    };
    return <Welcome api={api} code={invitation} onDone={() => leave(true)} onBack={() => leave(false)} />;
  }
  if (code !== null) {
    const leave = (done: boolean): void => {
      window.history.replaceState(null, '', '/');
      setChanged(done);
      setCode(null);
      setState({ kind: 'opening' });
      setTries(tries + 1);
    };
    return <NewPassword api={api} code={code} onDone={() => leave(true)} onBack={() => leave(false)} />;
  }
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
  if (state.kind === 'out') return <SignIn api={api} changed={changed} onSignedIn={() => { setSignedInHere(true); setState({ kind: 'opening' }); setTries(tries + 1); }} />;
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

function SignIn({ api, changed, onSignedIn }: { readonly api: StaffApi; readonly changed: boolean; readonly onSignedIn: () => void }): JSX.Element {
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
      {changed ? <p role="status">Your password is changed. Sign in with the new one.</p> : null}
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

function NewPassword({ api, code, onDone, onBack }: { readonly api: StaffApi; readonly code: string; readonly onDone: () => void; readonly onBack: () => void }): JSX.Element {
  const passwordId = useId();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    api.resetPassword(code, password).then(onDone, (error: unknown) => {
      setBusy(false);
      setProblem(error instanceof Error ? error.message : 'Your password could not be changed.');
    });
  };

  return (
    <main className="qb-studio-access">
      <h1>Choose a new password</h1>
      <form onSubmit={submit}>
        <label htmlFor={passwordId}>New password, at least 12 characters</label>
        <input id={passwordId} type="password" autoComplete="new-password" required minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} />
        {problem === null ? null : <p role="alert">{problem}</p>}
        <button type="submit" className="qb-button--main" disabled={busy}>
          Change my password
        </button>
      </form>
      <button type="button" className="qb-button--quiet" onClick={onBack}>
        Back to sign in
      </button>
    </main>
  );
}

/** Where an invitation's link lands: the person chooses a password and is signed in with it. */
function Welcome({ api, code, onDone, onBack }: { readonly api: StaffApi; readonly code: string; readonly onDone: () => void; readonly onBack: () => void }): JSX.Element {
  const passwordId = useId();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // whose account the link is for; a link that no longer holds is said before a password is typed for it
  const [account, setAccount] = useState<string | null>(null);
  const [dead, setDead] = useState<string | null>(null);
  useEffect(() => {
    api.invitation(code).then(
      ({ email }) => setAccount(email),
      (error: unknown) => setDead(error instanceof Error ? error.message : 'This link could not be opened.'),
    );
  }, [api, code]);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    api.acceptInvitation(code, password).then(
      // the password is chosen whether or not signing in with it now works: where it does not, the sign-in form is what comes next
      ({ email }) => api.signIn(email, password).then(onDone, onBack),
      (error: unknown) => {
        setBusy(false);
        setProblem(error instanceof Error ? error.message : 'Your password could not be set.');
      },
    );
  };

  return (
    <main className="qb-studio-access">
      <h1>Welcome to the Studio</h1>
      {dead !== null ? (
        <p role="alert">{dead}</p>
      ) : account === null ? (
        <p role="status">Opening your invitation…</p>
      ) : (
        <>
          <p>
            You are setting up <strong>{account}</strong>. Choose a password. You will sign in with it and that address.
          </p>
          <form onSubmit={submit}>
            <label htmlFor={passwordId}>Password, at least 12 characters</label>
            <input id={passwordId} type="password" autoComplete="new-password" required minLength={12} value={password} onChange={(event) => setPassword(event.target.value)} />
            {problem === null ? null : <p role="alert">{problem}</p>}
            <button type="submit" className="qb-button--main" disabled={busy}>
              Set my password
            </button>
          </form>
        </>
      )}
      <button type="button" className="qb-button--quiet" onClick={onBack}>
        Back to sign in
      </button>
    </main>
  );
}
