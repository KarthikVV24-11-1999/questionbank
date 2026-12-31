import type { JSX, ReactNode } from 'react';
import type { IdentityApi } from '../api/identity-api.js';
import { authHref, type AuthFlags, type AuthScreen, type MessageLink } from './auth-links.js';
import { CheckMailScreen, RecoverScreen, RegisterScreen, ResetScreen, SignInScreen, VerifyScreen, type WaitFor } from './AuthScreens.js';
import { AppHeader } from './AppHeader.js';
import { useAction, useRemote } from './use-remote.js';

/**
 * Who may see the product (M8-43). A person with a session sees the app; a person without one sees the way in; a link from a message opens the screen it was sent for, session or none.
 *
 * **Being signed out is only ever the server's word.** The question is asked of the server, and only its "who are you" (401) sends a person to sign in. A connection that is down, or a server
 * that is failing, shows the app, which already says plainly what it cannot do offline: a learner part-way through a paper on a poor line must not be turned out of it because a check could not
 * be made.
 */
export interface AuthGateProps {
  readonly identity: IdentityApi;
  /** What a link in a message asked for, if the page was opened from one. */
  readonly link: MessageLink | null;
  /** Which way-in screen the address names, and what it says has just happened. */
  readonly auth: { readonly screen: AuthScreen | null; readonly flags: AuthFlags };
  /** Where a person goes once signed in: the address they came to. */
  readonly returnTo: string;
  /** Whether the sign-out control is offered: not while a paper is being sat. */
  readonly offerSignOut: boolean;
  readonly onOpen: (href: string) => void;
  /** The host's timer, for saying that a sign-in is taking a moment. */
  readonly waitFor: WaitFor;
  readonly children: ReactNode;
}

export function AuthGate(props: AuthGateProps): JSX.Element {
  const { identity, link, auth, returnTo, onOpen, waitFor } = props;
  if (link !== null) return link.kind === 'verify' ? <VerifyScreen identity={identity} code={link.code} /> : <ResetScreen identity={identity} code={link.code} waitFor={waitFor} onOpen={onOpen} />;
  if (auth.screen === 'sent') return <CheckMailScreen identity={identity} again={auth.flags.again === true} onOpen={onOpen} />;
  return <Checked {...props} returnTo={returnTo} />;
}

function Checked({ identity, auth, returnTo, offerSignOut, onOpen, waitFor, children }: AuthGateProps): JSX.Element {
  const signedIn = useRemote(async () => {
    const session = await identity.signedIn();
    // where it cannot be asked, the app is shown as before: every screen says for itself what it cannot read
    return { ...session, staffOnly: session.signedIn && (await identity.staffOnly().catch(() => false)) };
  });
  if (signedIn.status === 'loading') return <p role="status" className="qb-page">Opening…</p>;
  if (signedIn.status === 'loaded' && !signedIn.value.signedIn) {
    if (auth.screen === 'register') return <RegisterScreen identity={identity} waitFor={waitFor} onOpen={onOpen} />;
    if (auth.screen === 'recover') return <RecoverScreen identity={identity} asked={auth.flags.asked === true} onOpen={onOpen} />;
    return <SignInScreen identity={identity} returnTo={returnTo} changed={auth.flags.changed === true} deleted={auth.flags.deleted === true} ended={signedIn.value.endedBy === 'another_sign_in'} waitFor={waitFor} onOpen={onOpen} />;
  }
  // a member of staff's account is not a student's: it is never asked a student's questions, and none of a student's screens would open for it
  if (signedIn.status === 'loaded' && signedIn.value.staffOnly) return <StaffAccount identity={identity} onOpen={onOpen} />;
  return (
    <>
      {signedIn.status === 'loaded' && offerSignOut ? <AppHeader identity={identity} address={returnTo} onOpen={onOpen} /> : null}
      {children}
    </>
  );
}

function StaffAccount({ identity, onOpen }: { readonly identity: IdentityApi; readonly onOpen: (href: string) => void }): JSX.Element {
  const out = useAction(() => identity.logout(), () => onOpen('/'));
  return (
    <main className="qb-page">
      <h1>This account is for Studio</h1>
      <p>It was made for a member of staff, so there is nothing for it to practise here. Sign in to Studio with it, or sign out and use a student account.</p>
      {out.failure === null ? null : <p role="alert">{out.failure}</p>}
      <button type="button" className="qb-button" disabled={out.busy} onClick={out.go}>
        Sign out
      </button>
    </main>
  );
}
