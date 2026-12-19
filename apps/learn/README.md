# @questionbank/learn

The learner app. A student creates an account, says what they are preparing for, takes a short check, practises the topic they are told to, learns from each answer, and sits a mock paper that works offline. On a phone it is one column; from 768 px it is the same column, centred. It follows the device's light or dark setting.

The mock paper is the part with the strictest rules (ASSESSMENT-ENGINE §7): chrome-less, no site navigation, no link out, the only way off the page is to submit. It is a **view of the attempt engine**, not a second owner of the attempt: every answer, flag, visit, the timer and the sync queue live in `@questionbank/attempt-engine`, and the shell draws what the engine says.

## What it does

- **Opens a signed paper.** `GET /v1/assessment/forms/{id}/package` returns the exact bytes the server signed; the shell verifies the
  Ed25519 signature (WebCrypto) against the public key **before parsing**. A tampered, unsigned or unverifiable package is refused, and
  no item is rendered from it (`src/package/`).
- **Runs the attempt on the engine.** `src/session/attempt-session.ts` is the only module that calls the engine. The interval cap is
  read from the attempt response, never chosen (ADR-0037).
- **Works offline.** Every event is written to the device first, then queued for the server. The sync indicator shows the engine's own
  `syncStatus` and nothing else — calm, never an alarm.
- **Submits on the deadline.** The deadline is the server's, fixed at start; a reload resumes against it. At zero the shell submits with
  reason `expiry`.
- **Is a PWA.** `public/sw.js` — see the header of that file for what it caches and what it never does. In short: the shell and the
  signed package (and its key) are cached; **anything under `/v1/assessment/attempts` never is**, and the worker does not even answer
  those requests.

## What it must not become

The rules in `apps/api/src/fitness/learn-rules.ts` (run in the fitness job) hold the shell to this, with committed planted violations
that have been seen red:

| Rule | What it forbids |
|---|---|
| `M6_47_STATE_OUTSIDE_THE_ALLOWLIST` | component state (`useState`, `useRef`, a store library…) outside two named files |
| `M6_47_ATTEMPT_NAMED_STATE` | state under an attempt's name, even in those files |
| `M6_47_STORAGE_OUTSIDE_THE_HOST` | browser storage outside `main.tsx` |
| `M6_47_ENGINE_VALUE_IMPORT_OUTSIDE_THE_SESSION` | calling the engine from a component |
| `M6_49_CONNECTIVITY_OUTSIDE_THE_HOST` | a second notion of "online" |
| `M6_50_AMBIENT_TIME_OUTSIDE_THE_HOST` | the wall clock or a timer outside the host |

F15 (no hand-written `fetch`) and F24 (no colour literal outside the theme block of `packages/theme/theme.css`, in the sources, the stylesheet or the page's own `<style>`) cover this project too.

## How to run it

```bash
corepack pnpm dev     # Vite dev server; open /?form=<formId>&session=<sessionRef>
corepack pnpm build   # production build — no sourcemaps; public/sw.js is copied as it stands
```

The app signs a student in with the API's own sessions (`/v1/identity`), so it needs an API to talk to, at the address the page was loaded from: serve `dist` and pass `/v1/` through to the API from one address (`nginx.conf` is that, for the image). `corepack pnpm dev` alone has no proxy.

## How it looks

`packages/theme/theme.css` (shared with the Studio) holds the values and the common controls, and `src/learn.css` only the learner's own screens. The theme's first block, between `THEME BEGIN` and `THEME END`, holds every value as a custom property (colours for light and for dark, type scale, spacing, radius, the touch target); the rest of the file and the components use only those. A test fails if a `--qb-` property is used and has no value in the theme, in light or in dark. The font is the device's own, and there is no web font, icon font or CSS framework.

## How to test it

```bash
corepack pnpm typecheck
corepack pnpm test   # vitest + jsdom, with coverage
```

**Weight.** `bundle-budget.json` states what a learner may download (the page, the script, the stylesheet, the worker) raw and gzipped, with the baseline it was
set from and why it stands above the 500 kB at which the build warns; `src/bundle.spec.ts` builds for production and fails over it.

**Adversarial runs.** Killing, crashing and reopening the app in a real Chrome, with the network and the clock misbehaving, is
[`tools/adversarial`](../../tools/adversarial/README.md); the clock-jump and outage halves that need no browser are `src/session/adversarial.spec.ts`.

Coverage: 100% on `session/attempt-session.ts`, `session/persistence.ts`, `package/verify.ts` and `package/load.ts`, which decide what an
attempt is and what may be shown; the components are held by behaviour tests, and `tools/adversarial` runs axe over every screen in light and in dark in a real Chrome, checks that nothing scrolls sideways at 360 px and that the main button is reachable at 200% text. Everything here runs in jsdom; the real service worker, a real
browser's storage and a killed browser are exercised by `tools/adversarial`, and a real API by nothing yet (the browser suite's server is a stand-in).
