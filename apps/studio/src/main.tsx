import '@questionbank/theme/theme.css';
import './studio.css';
import { StrictMode, type JSX } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient } from '@questionbank/contracts/client';
import { StudioShell } from './shell/StudioShell.js';
import { useRoute } from './shell/use-route.js';
import { visibleDestinations } from './shell/navigation.js';
import { ItemBrowser } from './features/item-browser/ItemBrowser.js';
import { browserSearchParams } from './features/item-browser/item-browser-model.js';
import { createLiveItemBrowserApi } from './features/item-browser/item-browser-api.js';
import { Access } from './session/Access.js';
import { createStaffApi } from './session/staff-api.js';
import { People } from './people/People.js';

/**
 * The entry point. Mounts `StudioShell` behind `Access`, which asks the server who is signed in (Track R, ADR-0065).
 *
 * **The session is the learner app's: the same routes, the same cookie.** The cookie is `HttpOnly`, so nothing here can read it, and there is no token in `localStorage` for a script to
 * take. A cookie does not say which port it came from, so signing in here signs the learner app in on the same host, and signing out in either ends both. The second cookie, which the
 * page must echo on a change, is read from `document.cookie` for each request.
 *
 * **Only destinations that work, and that the person's roles allow, are listed.** The table in `shell/navigation.ts` says which have a screen behind them; the rest are not offered.
 */
const csrfEcho = (): Record<string, string> => {
  const kept = document.cookie.split('; ').find((part) => part.startsWith('qb_csrf='));
  return kept === undefined ? {} : { 'X-CSRF-Token': decodeURIComponent(kept.slice('qb_csrf='.length)) };
};
const client = createClient({ baseUrl: window.location.origin, getToken: () => null, credentials: 'include', extraHeaders: csrfEcho });
const staff = createStaffApi(client);

function App({ myUserId, roles, signOut }: { readonly myUserId: string; readonly roles: readonly string[]; readonly signOut: () => void }): JSX.Element {
  const { activeDestinationId, navigate } = useRoute();
  const offered = visibleDestinations(roles);
  // a path the person has not been offered is the same as one that is not there
  const shown = offered.some((destination) => destination.id === activeDestinationId) ? activeDestinationId : null;
  const account = (
    <button type="button" onClick={signOut}>
      Sign out
    </button>
  );

  return (
    <StudioShell viewportWidth={window.innerWidth} activeDestinationId={shown ?? ''} onNavigate={navigate} destinations={offered} account={account}>
      {shown === 'authoring' ? <Authoring myUserId={myUserId} /> : null}
      {shown === 'people' ? <People api={staff} myUserId={myUserId} /> : null}
      {shown === null ? (
        <div role="alert">
          <h2>Page not found</h2>
          <p>There is nothing here. Use the sidebar to go somewhere that exists.</p>
        </div>
      ) : null}
    </StudioShell>
  );
}

function Authoring({ myUserId }: { readonly myUserId: string }): JSX.Element {
  const api = createLiveItemBrowserApi({ baseUrl: window.location.origin, getToken: () => null, myPrincipalId: myUserId, client });
  return <ItemBrowser api={api} searchParams={browserSearchParams()} myPrincipalId={myUserId} />;
}

const rootElement = document.getElementById('root');
if (rootElement === null) {
  throw new Error('main.tsx: #root element is missing from index.html');
}

createRoot(rootElement).render(
  <StrictMode>
    <Access api={staff}>{(me, signOut) => <App myUserId={me.userId} roles={me.roles} signOut={signOut} />}</Access>
  </StrictMode>,
);
