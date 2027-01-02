/**
 * The Studio's destinations (FRONTEND §2), as a **typed data structure the
 * shell consumes** — not a router (DEC-5).
 *
 * There is no running application in this repository: no `main.tsx`, no Vite
 * dev server, no bootstrapping. Adding a router now would be M0's work
 * borrowed against a content milestone, for a second time. The route table is
 * data, so the shell is testable in jsdom and the router that eventually reads
 * it is a wiring change.
 *
 * **Every destination is listed, and the ones M3 has not built are `enabled:
 * false` rather than absent.** A navigation model that grows by *enabling* is
 * reviewable — the diff says "Review Queue is live now". One that grows by
 * *appearing* is not: nobody can tell a missing destination from a forgotten
 * one.
 */

export interface Destination {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  /** Whether this milestone ships the surface behind it. */
  readonly enabled: boolean;
  /** Why it is not yet reachable — shown to the user, not just to a reviewer. */
  readonly pendingReason?: string;
  /** Whether the Studio's entry point shows a screen behind it today. A destination without one is not offered to anyone: a menu lists what works. */
  readonly live: boolean;
  /** The roles that may use it. A person holding none of them is not offered it. */
  readonly roles: readonly string[];
}

export const DESTINATIONS: readonly Destination[] = Object.freeze([
  { id: 'dashboard', label: 'Dashboard', path: '/', enabled: false, pendingReason: 'Arrives with author metrics', live: false, roles: [] },
  // the teacher's two screens: writing a question, and finding it again with where it stands
  { id: 'write', label: 'Write', path: '/write', enabled: true, live: true, roles: ['author'] },
  // a spreadsheet of questions at once, beside writing one
  { id: 'upload', label: 'Upload', path: '/upload', enabled: true, live: true, roles: ['author'] },
  { id: 'my-questions', label: 'My questions', path: '/my-questions', enabled: true, live: true, roles: ['author'] },
  // the older browser of drafts: built and tested, and offered to no one, because Review and Publish do what it was for
  { id: 'authoring', label: 'Authoring', path: '/authoring', enabled: true, live: false, roles: ['author', 'reviewer', 'content_ops'] },
  // the reviewer's screen, and Content operations' screen for what is approved
  { id: 'review-queue', label: 'Review', path: '/review', enabled: true, live: true, roles: ['reviewer'] },
  { id: 'publish', label: 'Publish', path: '/publish', enabled: true, live: true, roles: ['content_ops'] },
  // questions written by a model on a topic asked for, which the Publisher reads before they go to review
  { id: 'generate', label: 'Generate', path: '/generate', enabled: true, live: true, roles: ['content_ops'] },
  // what students need more questions on, for those who write them and those who publish them
  { id: 'needed-topics', label: 'Topics to write', path: '/topics-to-write', enabled: true, live: true, roles: ['author', 'content_ops'] },
  { id: 'queue-management', label: 'Queue Management', path: '/review/queue-management', enabled: true, live: false, roles: ['content_ops'] },
  {
    id: 'content-health',
    label: 'Content Health',
    path: '/content-health',
    enabled: false,
    pendingReason: 'Arrives with content statistics',
    live: false,
    roles: [],
  },
  { id: 'taxonomy', label: 'Taxonomy', path: '/taxonomy', enabled: true, live: false, roles: ['curriculum_curator'] },
  { id: 'exams', label: 'Exams & Forms', path: '/exams', enabled: true, live: false, roles: ['exam_owner', 'curriculum_curator'] },
  {
    id: 'ai-console',
    label: 'AI Console',
    path: '/ai',
    enabled: false,
    pendingReason: 'Arrives with AI generation',
    live: false,
    roles: [],
  },
  {
    id: 'defects',
    label: 'Defects & Challenges',
    path: '/defects',
    enabled: false,
    pendingReason: 'Arrives with governance intake',
    live: false,
    roles: [],
  },
  { id: 'people', label: 'People', path: '/people', enabled: true, live: true, roles: ['admin'] },
  { id: 'reports', label: 'Reports', path: '/reports', enabled: false, pendingReason: 'Arrives with reporting', live: false, roles: [] },
  { id: 'audit', label: 'Audit', path: '/audit', enabled: false, pendingReason: 'Arrives with the audit reader', live: false, roles: [] },
]);

/** What this person is offered: the destinations that have a screen behind them and that a role they hold allows. Nothing else is listed, greyed out or otherwise. */
export function visibleDestinations(roles: readonly string[]): readonly Destination[] {
  return DESTINATIONS.filter((destination) => destination.live && destination.enabled && destination.roles.some((role) => roles.includes(role)));
}

/** The width below which the Studio refuses to render an authoring surface: the smallest laptop screen, with the question and its preview still side by side. */
export const MINIMUM_VIEWPORT_WIDTH = 1024;

export function destinationById(id: string): Destination | undefined {
  return DESTINATIONS.find((destination) => destination.id === id);
}

/** Case-insensitive substring match on the label, for the command palette. */
export function filterDestinations(query: string, among: readonly Destination[] = DESTINATIONS): readonly Destination[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return among;
  return among.filter((destination) => destination.label.toLowerCase().includes(needle));
}
