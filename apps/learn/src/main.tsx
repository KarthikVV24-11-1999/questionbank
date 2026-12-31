import { StrictMode, type JSX } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient } from '@questionbank/contracts/client';
import { DEFAULT_SYNC_POLICY, type SessionPorts } from './session/ports.js';
import { createAnalytics } from './analytics/emitter.js';
import { createAnalyticsApi } from './api/analytics-api.js';
import { createAssessmentApi } from './api/assessment-api.js';
import '@questionbank/theme/theme.css';
import './learn.css';
import pkg from '../package.json';
import { createLearningApi, createProfileApi } from './api/learning-api.js';
import { NO_DRAFTS, sendDraft } from './onboarding/draft.js';
import { sentDraft } from './onboarding/onboarding-events.js';
import { boot, bootPractice } from './bootstrap.js';
import { openDraftStore, openRecordStore, unavailableRecordStore } from './session/idb-record-store.js';
import { createClockFacts } from './session/clock-facts.js';
import { loadRecord, migrateLegacy } from './session/persistence.js';
import { registerServiceWorker } from './sw/register.js';
import { warmPackageCache } from './sw/warm-package.js';
import { withinTime } from './api/within-time.js';
import { createVerdictReporter } from './practice/verdict-events.js';
import { createIdentityApi } from './api/identity-api.js';
import { messageLinkOf, returnAddress, type AuthFlags, type AuthScreen } from './ui/auth-links.js';
import { AppHeader } from './ui/AppHeader.js';
import { AuthGate } from './ui/AuthGate.js';
import { ConceptMapScreen } from './ui/ConceptMapScreen.js';
import { TopicScreen } from './ui/TopicScreen.js';
import { HomeScreen } from './ui/HomeScreen.js';
import { OnboardingScreen } from './ui/OnboardingScreen.js';
import { PracticeScreen } from './ui/PracticeScreen.js';
import { ReportScreen } from './ui/ReportScreen.js';
import { Root } from './ui/Root.js';
import type { ScreenContext } from './ui/screen-context.js';

/**
 * The entry point (M6-46). A sitting is opened with `?form=<id>&session=<ref>`. A person signs in on the screens in `ui/AuthScreens.tsx`, and the session is a cookie the browser keeps and this
 * code cannot read (ADR-0065, M8-42): requests send it (`credentials: 'include'`) and echo the readable `qb_csrf` cookie in a header, which is the only part of it this file touches.
 * Nothing about a session is kept in `localStorage` any longer. What it wires is the real clock (`performance.now`, which is
 * monotonic), the wall clock (`Date.now`, read only to take the offset to the server's clock), the real disk (IndexedDB for the response log, M8-15; `localStorage` for the
 * small things), and the real network (through the typed client).
 *
 * The response log is opened, and anything an earlier build left in `localStorage` is moved into it, before the page renders: a learner partway through an attempt when the new build
 * loads has their answers in one place or the other, and this is the step that makes it the new one without losing them. A browser that will not give a store gets one that says so.
 */
const records = await openRecordStore(window.indexedDB).catch((reason: unknown) => unavailableRecordStore(reason));
await migrateLegacy({ getItem: (key) => window.localStorage.getItem(key), setItem: (key, value) => window.localStorage.setItem(key, value), removeItem: (key) => window.localStorage.removeItem(key), keys: () => Object.keys(window.localStorage) }, records).catch(() => 0);
const activeId = await records.active().catch(() => null);
const lastRecord = activeId === null ? null : await loadRecord(records, activeId).catch(() => null);
/** The offset to the server's clock the last contact took: read once from the disk, then kept current by the session as it takes a fresher one. */
const clockFacts = createClockFacts(lastRecord);
const params = new URLSearchParams(window.location.search);
const formId = params.get('form');
const sessionRef = params.get('session');

/** The echo of the session's second cookie, which the server compares with what it expects for the session: another site cannot read this origin's cookies, so cannot send it (ADR-0065). */
const csrfEcho = (): Record<string, string> => {
  const kept = document.cookie.split('; ').find((cookie) => cookie.startsWith('qb_csrf='));
  return kept === undefined ? {} : { 'X-CSRF-Token': decodeURIComponent(kept.slice('qb_csrf='.length)) };
};
const client = createClient({ baseUrl: window.location.origin, getToken: () => null, credentials: 'include', extraHeaders: csrfEcho });
const waitFor = (fn: () => void, ms: number): (() => void) => {
  const handle = window.setTimeout(fn, ms);
  return () => window.clearTimeout(handle);
};
const pause = (ms: number): Promise<void> => new Promise<void>((resolve) => void waitFor(resolve, ms));
const identity = createIdentityApi(client, pause);
/** The link in a message carries its code after `#`; it is taken from the address at once, so it is not left in the history or the page. */
const messageLink = messageLinkOf(window.location.hash);
if (messageLink !== null) window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
const authParam = params.get('auth');
const authScreen: AuthScreen | null = authParam === 'signin' || authParam === 'register' || authParam === 'recover' || authParam === 'sent' ? authParam : null;
const authFlags: AuthFlags = { changed: params.get('changed') === '1', again: params.get('again') === '1', asked: params.get('asked') === '1', deleted: params.get('deleted') === '1' };
const api = createAssessmentApi(client);
const learning = createLearningApi(client);
const profiles = createProfileApi(client, pause);
/** What the learner has said in onboarding and the server has not heard, on the same disk as the response log. A browser that will not give one keeps nothing, and the screen says so by failing to save. */
const drafts = await openDraftStore(window.indexedDB).catch(() => NO_DRAFTS);
/**
 * Where the page was opened: the last sitting is the one this device wrote down, and one key stands for every try of a tap on this page. Which exam the learner chose, and its syllabus, are the learner's profile and
 * are read from the server (D88); the address says which screen, and which form and session for a paper.
 */
/** The platform tenant (P7); one until there are others. */
const PLATFORM_TENANT = '00000000-0000-0000-0000-000000000000';
const connection = (navigator as Navigator & { connection?: { effectiveType?: string; type?: string }; deviceMemory?: number }).connection;
const analytics = createAnalytics({
  storage: window.localStorage,
  nowMs: () => Date.now(),
  // the offset to the server's clock the last contact took, so `occurred_at` is the server's reading of when it happened (§1)
  offsetMs: clockFacts.offsetMs,
  random: () => crypto.getRandomValues(new Uint8Array(10)),
  send: createAnalyticsApi(client),
  identity: {
    // a random identifier this device keeps: pseudonymous, and the mapping to a person is Identity's, not stored here (M8)
    pseudonymousId: (() => {
      const kept = window.localStorage.getItem('qb.analytics.actor');
      if (kept !== null) return kept;
      const made = `dev-${crypto.randomUUID()}`;
      window.localStorage.setItem('qb.analytics.actor', made);
      return made;
    })(),
    sessionId: `ses-${crypto.randomUUID()}`,
    appVersion: pkg.version,
    tenantId: PLATFORM_TENANT,
    surface: 'web',
    deviceClass: () => {
      const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? navigator.hardwareConcurrency;
      return memory <= 2 ? 'low' : memory <= 4 ? 'mid' : 'high';
    },
    networkClass: () => {
      if (!navigator.onLine) return 'offline';
      const effective = connection?.effectiveType;
      if (effective === 'slow-2g' || effective === '2g') return '2g';
      if (effective === '3g') return '3g';
      return connection?.type === 'wifi' ? 'wifi' : '4g';
    },
  },
});
window.addEventListener('online', () => {
  analytics.flush();
  // an onboarding answer given offline is sent when the connection returns
  void sendDraft({ drafts, profiles }, sentDraft(analytics)).then(() => analytics.flush());
});
analytics.flush();

const screenContext: ScreenContext = {
  lastAttemptId: activeId,
  pageKey: crypto.randomUUID(),
  analytics,
};
const open = (href: string): void => window.location.assign(href);
/** How long the screen waits for the server's solution before it says so: a run is sat with a poor connection, and an explanation is never worth a wait. */
const VERDICT_WAIT_MS = 6_000;
/** The two calls the screen of a practice run makes while it is open, each given up on if the server is slow. */
const runApi = {
  getSlotSolution: (attemptId: string, slotId: string, depth: 'basic' | 'full') => withinTime(api.getSlotSolution(attemptId, slotId, depth), VERDICT_WAIT_MS, waitFor),
  growPracticeAttempt: (attemptId: string, count: number) => withinTime(api.growPracticeAttempt(attemptId, count), VERDICT_WAIT_MS * 2, waitFor),
  checkSlot: (attemptId: string, slotId: string) => withinTime(api.checkSlot(attemptId, slotId), VERDICT_WAIT_MS, waitFor),
  getPracticeAvailability: (ids: readonly string[]) => api.getPracticeAvailability(ids),
};
/** What is kept about a practice run on this device; a browser that will not keep it loses a preference and nothing of the run. */
const runMemory = {
  read: (key: string): string | null => {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  write: (key: string, value: string): void => {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // not kept
    }
  },
};
/** Made once for the page, so a question visited twice is told once. */
const verdictsTold = params.get('practice') === null ? null : createVerdictReporter(analytics, params.get('practice') as string);
const ports: SessionPorts = {
  clock: { now: () => performance.now() },
  wall: { now: () => Date.now() },
  transport: api,
  records,
  observe: clockFacts.observe,
  newId: () => crypto.randomUUID(),
  syncPolicy: DEFAULT_SYNC_POLICY,
};

let registration: { update(): Promise<unknown> } | null = null;
// Whether a worker already controlled this page: if not, this is a first visit, and the package is put in the worker's cache by the page (DEC-M7-35).
const controlledAtLoad = navigator.serviceWorker?.controller != null;
void registerServiceWorker(navigator.serviceWorker, '/sw.js').then((r) => {
  registration = r;
  if (r !== null && formId !== null) {
    void warmPackageCache({ controlledAtLoad, origin: window.location.origin, cacheStorage: window.caches, request: (path) => client.requestBytes({ path }) }, formId);
  }
});

function App(): JSX.Element {
  const reportOf = params.get('report');
  const practiceOf = params.get('practice');
  const onboarding = params.get('onboarding');
  const topicOf = params.get('topic');
  if (formId !== null && sessionRef !== null) {
    return (
      <Root
        boot={() => boot({ api, ports, formId, sessionRef, deviceRef: window.localStorage.getItem('qb-device') ?? 'device', idempotencyKey: `begin-${formId}-${sessionRef}` })}
        every={(ms, fn) => {
          const handle = window.setInterval(fn, ms);
          return () => window.clearInterval(handle);
        }}
        onOnline={(fn) => {
          window.addEventListener('online', fn);
          return () => window.removeEventListener('online', fn);
        }}
        onUpdateWanted={() => void registration?.update()}
      />
    );
  }
  if (formId !== null || sessionRef !== null) return <p role="alert">Open this page from your exam link.</p>;
  if (reportOf !== null) return <ReportScreen learning={learning} assessment={api} profiles={profiles} attemptId={reportOf} context={screenContext} onOpen={open} />;
  if (practiceOf !== null) {
    return (
      <PracticeScreen
        boot={() => bootPractice({ api, ports, attemptId: practiceOf, deviceRef: window.localStorage.getItem('qb-device') ?? 'device' })}
        every={(ms, fn) => {
          const handle = window.setInterval(fn, ms);
          return () => window.clearInterval(handle);
        }}
        onOnline={(fn) => {
          window.addEventListener('online', fn);
          return () => window.removeEventListener('online', fn);
        }}
        onUpdateWanted={() => void registration?.update()}
        assessment={runApi}
        learning={learning}
        profiles={profiles}
        starting={{ assessment: api, context: screenContext }}
        attemptId={practiceOf}
        memory={runMemory}
        openQuestion={params.get('q')}
        header={<AppHeader identity={identity} address={window.location.search} onOpen={open} />}
        told={verdictsTold as NonNullable<typeof verdictsTold>}
        onOpen={open}
      />
    );
  }
  if (topicOf !== null) return <TopicScreen learning={learning} assessment={api} profiles={profiles} conceptIdentityId={topicOf} from={Number.parseInt(params.get('from') ?? '0', 10) || 0} context={screenContext} onOpen={open} />;
  if (params.get('map') !== null) return <ConceptMapScreen learning={learning} assessment={api} profiles={profiles} context={screenContext} onOpen={open} view={params.get('map') === 'chapters' ? 'chapters' : 'standing'} subject={params.get('subject')} />;
  if (onboarding !== null) return <OnboardingScreen profiles={profiles} drafts={drafts} assessment={api} edit={onboarding === 'coverage' || onboarding === 'exam' ? onboarding : null} mailSent={params.get('mail') === '1'} context={screenContext} onOpen={open} />;
  return <HomeScreen learning={learning} assessment={api} profiles={profiles} context={screenContext} onOpen={open} />;
}

const rootElement = document.getElementById('root');
if (rootElement === null) throw new Error('main.tsx: #root element is missing from index.html');
/** A paper or a practice run is not interrupted by an account control. */
const sitting = (formId !== null && sessionRef !== null) || params.get('practice') !== null;
createRoot(rootElement).render(
  <StrictMode>
    <AuthGate identity={identity} link={messageLink} auth={{ screen: authScreen, flags: authFlags }} returnTo={returnAddress(window.location.search)} offerSignOut={!sitting} onOpen={open} waitFor={waitFor}>
      <App />
    </AuthGate>
  </StrictMode>,
);
