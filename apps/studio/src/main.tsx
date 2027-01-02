import '@questionbank/theme/theme.css';
import './studio.css';
import { StrictMode, useEffect, useRef, useState, type JSX } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient } from '@questionbank/contracts/client';
import { StudioShell } from './shell/StudioShell.js';
import { useRoute } from './shell/use-route.js';
import { useWaitingCounts } from './shell/use-waiting-counts.js';
import { visibleDestinations } from './shell/navigation.js';
import { ItemBrowser } from './features/item-browser/ItemBrowser.js';
import { browserSearchParams } from './features/item-browser/item-browser-model.js';
import { createLiveItemBrowserApi } from './features/item-browser/item-browser-api.js';
import { Access } from './session/Access.js';
import { createStaffApi } from './session/staff-api.js';
import { People } from './people/People.js';
import { MyQuestions } from './write/MyQuestions.js';
import { Upload } from './upload/Upload.js';
import { createUploadApi } from './upload/upload-api.js';
import { Write } from './write/Write.js';
import { Review } from './review/Review.js';
import { createReviewApi } from './review/review-api.js';
import { Publish } from './publish/Publish.js';
import { NeededTopics } from './needed/NeededTopics.js';
import { createPublishApi } from './publish/publish-api.js';
import { Generate } from './generate/Generate.js';
import { createGenerateApi, originOf } from './generate/generate-api.js';
import { forgetWhatWasWritten, somethingWouldBeLost } from './write/remembered.js';
import { createWriteApi } from './write/write-api.js';

/**
 * The entry point. Mounts `StudioShell` behind `Access`, which asks the server who is signed in (ADR-0065).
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
const write = createWriteApi(client);
const upload = createUploadApi(client);
const review = createReviewApi(client, (itemId) => originOf(client, itemId));
const generate = createGenerateApi(client);
const publish = createPublishApi(client);

function App({ myUserId, roles, subjects, signedInHere, signOut }: { readonly myUserId: string; readonly roles: readonly string[]; readonly subjects: readonly string[]; readonly signedInHere: boolean; readonly signOut: () => void }): JSX.Element {
  const { activeDestinationId, search, navigate } = useRoute();
  const offered = visibleDestinations(roles);
  // a path the person has not been offered is the same as one that is not there
  const shown = offered.some((destination) => destination.id === activeDestinationId) ? activeDestinationId : null;
  const first = offered[0];
  // the address of the Studio itself is not a page: it opens the first screen the person may use, in place of itself, so that Back does not return to it
  const atTheDoor = window.location.pathname === '/';
  // a page the person is not given, met straight after signing in, is somebody else's leftover address and not a mistype: they are taken to their first page
  const justArrived = useRef(signedInHere);
  const astray = shown === null && justArrived.current;
  useEffect(() => {
    if ((atTheDoor || astray) && first !== undefined) navigate(first.id, { replace: true });
    if (shown !== null) justArrived.current = false;
  }, [atTheDoor, astray, shown, first, navigate]);

  const [counts, setCount] = useWaitingCounts(shown, offered, review.waiting, publish.approved);

  if (first === undefined) return <NothingYet roles={roles} signOut={signOut} />;
  const openQuestion = new URLSearchParams(search).get('question');
  const openUnfinished = new URLSearchParams(search).get('unfinished');
  const address = openQuestion ?? openUnfinished;
  // the page's own move of the address to a question it has just kept must not open the question afresh, which would take the cursor out of the box being typed in
  const route = useRef<{ question: string | null; turn: number; kept: string | null }>({ question: address, turn: 0, kept: null });
  if (route.current.question !== address) {
    route.current = address !== null && address === route.current.kept ? { ...route.current, question: address } : { question: address, turn: route.current.turn + 1, kept: null };
  }
  const account = <SignOutButton signOut={signOut} />;

  return (
    <StudioShell viewportWidth={window.innerWidth} activeDestinationId={shown ?? ''} onNavigate={navigate} destinations={offered} counts={counts} account={account}>
      {shown === 'write' ? <Write key={route.current.turn} api={write} userId={myUserId} subjects={subjects} itemId={openQuestion} unfinishedId={openUnfinished} onKeptUnfinished={(id) => { route.current.kept = id; navigate('write', { search: `?unfinished=${encodeURIComponent(id)}`, replace: true }); }} onOpenMine={() => navigate('my-questions')} onKept={(itemId) => { route.current.kept = itemId; navigate('write', { search: `?question=${encodeURIComponent(itemId)}`, replace: true }); }} /> : null}
      {shown === 'upload' ? <Upload api={upload} topics={write.topics} userId={myUserId} subjects={subjects} onOpenMine={(batchId) => navigate('my-questions', { search: `?upload=${encodeURIComponent(batchId)}` })} /> : null}
      {shown === 'my-questions' ? <MyQuestions key={new URLSearchParams(search).get('upload') ?? 'all'} api={write} userId={myUserId} upload={new URLSearchParams(search).get('upload')} onOpen={(itemId) => navigate('write', { search: `?question=${encodeURIComponent(itemId)}` })} onOpenUnfinished={(id) => navigate('write', { search: `?unfinished=${encodeURIComponent(id)}` })} onWrite={() => navigate('write')} /> : null}
      {shown === 'review-queue' ? <Review api={review} subjects={subjects} topics={write.topics} onWaiting={(total) => setCount('review-queue', total)} {...(offered.some((destination) => destination.id === 'publish') ? { onPublish: () => navigate('publish') } : {})} /> : null}
      {shown === 'publish' ? <Publish api={publish} stepUp={staff.stepUp} topics={write.topics} onWaiting={(total) => setCount('publish', total)} /> : null}
      {shown === 'generate' ? <Generate api={generate} topics={write.topics} runId={new URLSearchParams(search).get('run')} onOpenRun={(runId) => navigate('generate', runId === null ? undefined : { search: `?run=${encodeURIComponent(runId)}` })} /> : null}
      {shown === 'needed-topics' ? <NeededTopics shortTopics={publish.shortTopics} {...(offered.some((destination) => destination.id === 'write') ? { onWrite: () => navigate('write') } : {})} /> : null}
      {shown === 'authoring' ? <Authoring myUserId={myUserId} /> : null}
      {shown === 'people' ? <People api={staff} myUserId={myUserId} onOwnChanged={() => window.location.reload()} /> : null}
      {shown === null && !atTheDoor && !astray ? (
        <div role="alert">
          <h2>Page not found</h2>
          <p>There is nothing here. Use the sidebar to go somewhere that exists.</p>
        </div>
      ) : null}
    </StudioShell>
  );
}

/** Signing out takes what was written and not yet in the account off this computer, so a person who has such words is told that, and asked; a person with none is not asked. */
function SignOutButton({ signOut }: { readonly signOut: () => void }): JSX.Element {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" onClick={() => (somethingWouldBeLost() ? setAsking(true) : signOut())}>
        Sign out
      </button>
    );
  }
  return (
    <div role="alertdialog" aria-label="Sign out" className="qb-inline">
      <p>You have written something that is not in your account yet. Signing out throws it away.</p>
      <button type="button" onClick={() => setAsking(false)}>
        Stay and keep writing
      </button>
      <button type="button" onClick={signOut}>
        Sign out and throw it away
      </button>
    </div>
  );
}

/** What a person is told when none of their roles has a screen yet: which of theirs is not built, and nothing to click that does not work. */
function NothingYet({ roles, signOut }: { readonly roles: readonly string[]; readonly signOut: () => void }): JSX.Element {
  const names = ROLES_WITHOUT_A_SCREEN.filter(([role]) => roles.includes(role)).map(([, name]) => name);
  return (
    <main className="qb-studio-access">
      <h1>Nothing to open yet</h1>
      <p>{names.length > 0 ? `The screen for ${names.join(' and ')} is not built yet. Until it is, there is nothing for your role to do here.` : 'Your role has no screen here. Ask an administrator for the role you need.'}</p>
      <button type="button" onClick={signOut}>
        Sign out
      </button>
    </main>
  );
}

const ROLES_WITHOUT_A_SCREEN: ReadonlyArray<readonly [string, string]> = [
  ['curriculum_curator', 'the syllabus editor'],
  ['exam_owner', 'the exam owner'],
];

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
    <Access api={staff}>{(me, signOut, signedInHere) => <App myUserId={me.userId} roles={me.roles} subjects={me.subjects ?? []} signedInHere={signedInHere} signOut={() => { forgetWhatWasWritten(); signOut(); }} />}</Access>
  </StrictMode>,
);
