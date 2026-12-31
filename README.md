# Question Bank

A question bank and practice app for JEE and NEET students, with the tools staff use to write, review and publish the questions.

## What a student can do

- Create an account, confirm the address, say which exam and class they are preparing for and which chapters they have studied.
- Take a short check across those chapters, and see where they stand topic by topic: weak, developing, strong, or too early to say.
- Be told what to do next, and practise that topic. Each answer is checked on the spot; once checked it is final, and only then are the right answer and the worked solution shown, with the reason a tempting wrong option is wrong.
- Finish a run to see how many were right, each question's topic, and the next topic to practise. Read a report of how long each question took against how it went.
- Sit a timed mock paper that is signed by the server and works with no network. Answers are kept on the device first and sent when the connection returns. A paper is not marked until it is handed in.
- Use all of it on a phone (360 px wide) or a desktop, in light or dark, with the keyboard or a screen reader.

## What staff can do

In the Studio (`apps/studio`), staff sign in with the same email and password as a student, and the session is the same one: signed in on one, they are signed in on the other. What they are shown depends on their roles; after signing in a person lands on the first screen they may use. A person whose roles have no screen yet (a curriculum curator or an exam owner, whose screens are not built) is told that their own screen is not built; someone with no role in the Studio is told to ask an administrator. A person with several roles sees every screen their roles allow. Today that is six screens:

- **Write**, for an author: one page, in a teacher's order. Choose the subject (only if they have more than one), the exam (only if there are two) and the topic by name, write the question with equations (previewed at phone width), the options, which is right and why each wrong one is tempting, the worked solution and where it came from. It saves itself, on the computer at once and in the account once the question is whole, so a closed tab loses nothing; if saving fails it says so. **Send for review** names anything still missing beside its field. Single-correct and numeric questions only. Equations are written inside the sentence between dollar signs (`$v = at$`, or `$$…$$` on a line of their own, `\ce{H2O}` for a chemical formula), each is drawn under the box with a line in words for someone who cannot see it, and a broken one is named beside its box. Sending a question whose equation cannot be drawn is refused by the server too.
- **Upload**, for an author: many questions from a spreadsheet. **Download the template** gives an `.xlsx` with three worked examples and a second sheet listing the topics by name and exam, in the author's own subjects and the exam chosen. One question on each row; the columns, in any order, are **Topic**, **Difficulty** (easy, medium, hard, advanced), **Question**, **Option 1** to **Option 4**, **Right answer** (A to D, 1 to 4, or the option's own text), **How far off** and **Unit** (number questions only), **Why option 1 tempts** to **Why option 4 tempts**, and **Solution** (a blank line starts a new step). A row with no options is a number question. Equations are typed as in Write. Say which exam the file is for (JEE or NEET share many topic names, so topics are found in that syllabus only; asked only when there are two, never preselected), say once that the questions are your own work or licensed (never preselected), choose the `.xlsx` or `.csv` (up to 200 rows and 5 MB), and every row is listed before anything is kept: as a student will see it, or with what is wrong in plain words beside the column. A topic that matches none is offered the nearest; a name that is in two places in the syllabus says so, and one choice applies to every row with that name; a topic in a subject you are not given says which subject it is; an unclosed `$` is named beside its column; a question the bank already holds, or that is in the file twice, is named and left out unless chosen. **Add the N good ones** makes drafts of yours, each row on its own, with progress and a way to carry on if the connection is lost; the same file twice adds nothing twice. **Download the rows to mend** returns only the bad rows with the reason beside each. Formulas are never run. Nothing uploaded skips review.
- **My questions**, for an author: each question with where it stands (draft, waiting for review, changes asked for, approved, published). A reviewer's comment shows on its question, **Fix it** opens the same question to change in place, and a question nobody has started reviewing can be taken back. Questions that came from an upload can be shown one upload and one state at a time (20 to a page), and **Send all for review** sends the ready drafts of an upload and names any that were not ready.
- **Review**, for a reviewer: one button, **Review the next question** (it asks the subject only when the reviewer has more than one). The question is shown as a student sees it, with the right answer, the solution, why each wrong option tempts, where it came from and the questions that may be copies of it. The reviewer approves it, asks the author for changes or does not accept it; the last two need a reason, in plain words and only those the decision allows, and a comment. **Give it back** lets someone else take it. Closing the tab and coming back gives the same question until the time on it runs out.
- **Publish**, for Content operations: what was approved, oldest first, each opening as a student sees it. **Publish** asks for the password when it is needed and then carries on with the same question. A question that cannot be published can be sent back to its author with a reason and a comment, so no approved question is stuck. Several can be ticked and published behind one password.
- **People**, for an administrator: everyone with an account, their roles and subjects, and a form to give a role (Author, Reviewer, Content operations, Curriculum curator, Administrator) with a line on what each can do. Giving Author or Reviewer asks for the subjects. Every change asks for the administrator's password again, and the answer holds for ten minutes.

A question can be written, sent for review, approved and published through the API by people an administrator has given roles and subjects, and a student is given it and reads its solution (one test does that end to end). From the browser, every step is a screen: an administrator gives the roles, a teacher writes and sends, a reviewer asks for changes or approves, Content operations publishes, and a student is given the question and reads its solution (one test in a real Chrome does the whole path, with an accessibility scan of each screen in light and dark). The API serves the signed papers and keeps the audit record.

## What is not there yet

- No licensed questions. The only questions are 18 written for demonstration, on six topics.
- No live question-generation provider. The generation code runs against a stand-in, and nothing can be accepted without one.
- No screens yet for a curriculum curator or an exam owner (see `docs/ROADMAP.md`).
- No second factor at sign-in. A password is the one thing asked for, and again before a publication or a change of roles or subjects.
- Not hosted. Nothing is deployed; the staging Terraform has not been applied, and the Compose stack has not been booted.

---

## How it is built

Seven bounded contexts, each under `apps/api/src/contexts/`:

```
apps/studio ──▶ packages/contracts ──▶ apps/api
 (Studio UI)     (typed client,          ├─ contexts/curriculum/  taxonomy, exam profiles — no dependencies
 apps/learn       generated from         ├─ contexts/scoring/     marking, scoring — mirrors curriculum's
 (exam shell)     OpenAPI)               │                        vocabulary as its own types; does not import it
                                         ├─ contexts/content/     items, versions, lifecycle, authoring,
                                         │                        review — imports scoring/public/ for the
                                         │                        answer-key projection only
                                         ├─ contexts/generation/  AI item generation — proposes drafts to
                                         │                        content; content does not depend on it
                                         ├─ contexts/assessment/  forms, attempts, the response log — reads
                                         │                        content, curriculum and scoring through barrels
                                         ├─ contexts/learning/    what a learner knows — imports none of the
                                         │                        others; the composition root joins its evidence
                                         └─ contexts/identity/    users, credentials, sessions — imports none of
                                                                  the others; hands every one a PrincipalResolver
```

| Context | Owns | Depends on |
|---|---|---|
| `curriculum` | Taxonomy, concepts, exam profiles, marking rule sets | nothing |
| `scoring` | The marking executor, score records, rescoring | nothing — mirrors curriculum's vocabulary, asserted equal to it by a spec, never imports it |
| `content` | Items, versions, lifecycle, authoring, the review workspace | `scoring/public/`, for the answer-key projection only |
| `generation` | AI generation runs, candidates, the pre-check battery | `content/public/` and `curriculum/public/`; nothing depends on it |
| `assessment` | Forms and their assembly, signed packages, attempts, the append-only response log | `content/public/`, `curriculum/public/` and `scoring/public/` |
| `identity` | Users, their password credentials, sessions, email verification and password recovery | nothing — the composition root gives every other context a `PrincipalResolver` answered from its sessions |
| `learning` | Mastery evidence, learner sittings, concept state, verified gains and their regressions, and D-002's thresholds as versioned data | nothing — scoring, content and assessment are read through seams the composition root joins, and the rule holding that is `learning-rules.spec.ts` |

Cross-context access goes through a context's `public/` barrel and nothing deeper. This is enforced by a
test — [`apps/api/src/fitness/boundary-rules.spec.ts`](apps/api/src/fitness/boundary-rules.spec.ts) — not by
convention: a planted import reaching past a barrel is asserted to fail.

`domain/` in every context is pure: no I/O, no framework, no clock, no randomness.

The workspace projects: `apps/api` (the backend), `apps/studio` (internal authoring/review frontend), `apps/learn` (the learner's exam shell),
`packages/content-renderer` (the one renderer authoring and delivery both use), `packages/contracts`
(generated OpenAPI types, Zod schemas, the typed client), `packages/domain-types` (the shared kernel), `packages/attempt-engine` (the offline attempt engine), and
`tools/seed` (deterministic fixture-data loader), and `tools/adversarial` (the adversarial suite: a real Chrome, killed and reopened). See [How to test it](#how-to-test-it) for each one's own
README.

---

## How to run it

Verified on macOS with Node 22 and PostgreSQL 16, no Docker. Node 23 is refused by the package manager.

1. **Install the dependencies.**

   ```bash
   corepack enable
   corepack pnpm install
   ```

2. **Start PostgreSQL 16 and create a database.** Any instance will do; the examples use port 5433.

   ```bash
   createdb -h 127.0.0.1 -p 5433 -U postgres questionbank
   ```

3. **Apply the migrations.** The runner records what it has applied, so running it again applies nothing. It creates the `questionbank_app` role itself; there is nothing to create by hand.

   ```bash
   export DATABASE_URL="postgres://postgres@127.0.0.1:5433/questionbank"
   cd apps/api && MIGRATIONS_DIR=../../infra/migrations corepack pnpm exec vite-node src/migrate.ts && cd ../..
   ```

4. **Load the syllabus and the demonstration questions.**

   ```bash
   corepack pnpm --filter @questionbank/seed run seed
   corepack pnpm --filter @questionbank/seed run seed:items
   ```

5. **Set the configuration.** [`.env.example`](.env.example) lists every key with its default. Four have no default and are needed to start, here and for the command in step 8; the signing keys must be at least 32 bytes and must differ from each other.

   ```bash
   export PORT=3000 NODE_ENV=development AUTH_ISSUER=questionbank AUTH_TOKEN_TTL_SECONDS=3600 MEDIA_STORAGE_ROOT=./var/media
   export AUTH_SIGNING_KEY="$(openssl rand -base64 32)"
   export AUDIT_ANCHOR_KEY="$(openssl rand -base64 32)"
   export AUDIT_ADDRESS_KEY="$(openssl rand -base64 32)"
   export FORM_PACKAGE_SIGNING_KEY="$(openssl rand -base64 32)"   # without it the signed papers answer as unavailable
   export PUBLIC_URL=http://127.0.0.1:8080                         # where the learner app is, for the links in emails
   export STUDIO_URL=http://127.0.0.1:8081                         # where the Studio is, so the session cookie is accepted from it too
   ```

6. **Start the API.**

   ```bash
   corepack pnpm --filter @questionbank/api start
   curl -i http://127.0.0.1:3000/healthz   # 200
   curl -i http://127.0.0.1:3000/readyz    # 200, and the database answered
   ```

   With no mail provider configured, each email the API would send is written to a file in a `mail` folder beside `MEDIA_STORAGE_ROOT`.

7. **Build the learner app and the Studio.**

   ```bash
   corepack pnpm --filter @questionbank/learn build
   corepack pnpm --filter @questionbank/studio build
   ```

   The learner app and the Studio each call the API at the address they were loaded from, so serve `apps/learn/dist` and `apps/studio/dist` each on its own port and pass `/v1/` through to the API from both (the two can be on one host: the session cookie does not mind the port); [`apps/learn/nginx.conf`](apps/learn/nginx.conf) is that arrangement, for the container image. That image and the Compose file are not verified here, because there is no Docker on the development machine. Without a proxy the page loads and every call fails.

8. **Make the first administrator.** Register through the learner app (or `POST /v1/identity/register`), open the link in the email that was written to the `mail` folder, then run this with the same environment as step 5:

   ```bash
   corepack pnpm --filter @questionbank/api bootstrap-admin you@example.org
   ```

   It refuses unless the address is verified and no administrator exists yet, and it is audited.

   Then give people what they need, as the administrator. In the Studio, open **People**, type each person's email (they must have registered and confirmed their address in the learner app first), choose a role and press **Give the role**. The Studio asks for your password once; a second change within ten minutes does not ask again. A role is theirs at their next request, with no sign-out. A question needs three kinds of people, so give at least these:

   - **Author**, to write a question and its worked solution and send it for review;
   - **Reviewer**, to open it, read the solution and approve it or send it back;
   - **Content operations**, to publish what was approved. Nobody else can: publishing asks that person for their password again, and it is the step that puts a question in front of students.

   An author and a reviewer also need a **subject** (physics, chemistry, mathematics or biology): an author writes in theirs, and a reviewer sees only the questions of theirs. On the same form, choosing Author or Reviewer asks for the subjects, and the table beside it gives or takes away a subject later; both sit behind the same password step.

   After this, a published question needs no one else: the author writes it on **Write** and sends it, a reviewer in the same subject approves it, and a person with Content operations publishes it. Each of those steps is a screen in the Studio. `apps/api/src/platform/composition/first-published-question.integration.spec.ts` does every step through the API, and `studio-browser.integration.spec.ts` does them all from a browser, through both built apps.

If step 6 does not answer `200`, that is the first bug; the migration and the configuration are what to check. [`docs/ENGINEERING-HANDBOOK.md`](docs/ENGINEERING-HANDBOOK.md) §11 has the longer version.

---

## How to test it

```bash
corepack pnpm -r typecheck                       # every workspace project, tsc --noEmit
corepack pnpm -r --workspace-concurrency=1 test   # every workspace project's test suite
```

**`--workspace-concurrency=1` is not optional.** The integration suites across `apps/api` and `tools/seed`
share one Postgres schema and reshape it as they run; two projects' integration specs running at once will
corrupt each other's fixtures. Unit specs don't care, but the flag applies to the whole `pnpm -r` invocation.

**Integration specs need a real database.** Export `DATABASE_URL` pointed at `questionbank_test` (or unset
it, and the test harness defaults to `postgres://postgres@127.0.0.1:5432/questionbank_test` — the port
Docker Compose will publish once that path is verified). A spec file's suffix tells you what it needs:
`*.spec.ts` is a pure unit test with no I/O; `*.integration.spec.ts` opens a real connection pool and will
fail immediately, with a clear connection error, if no database is reachable.

**The workspace projects**, each independently runnable with its own `test`/`typecheck` scripts — see
each project's own README for what it actually contains:

| Project | What it is |
|---|---|
| [`apps/api`](apps/api/README.md) | The NestJS backend: domain contexts, HTTP surface, platform adapters |
| [`apps/studio`](apps/studio/README.md) | The internal authoring/review frontend |
| [`apps/learn`](apps/learn/README.md) | The learner's exam shell: chrome-less, offline, drives the attempt engine |
| [`packages/content-renderer`](packages/content-renderer/README.md) | The one `ContentRenderer` implementation shared by authoring preview and student delivery |
| [`packages/contracts`](packages/contracts/README.md) | Generated OpenAPI types, Zod schemas, and the typed HTTP client |
| [`packages/domain-types`](packages/domain-types/README.md) | The shared kernel — types every context may depend on |
| [`packages/attempt-engine`](packages/attempt-engine/README.md) | The offline attempt engine — pure, no framework, no I/O, no clock |
| [`tools/seed`](tools/seed/README.md) | The deterministic fixture-data loader |
| [`tools/adversarial`](tools/adversarial/README.md) | The adversarial suite: the learner app in a real Chrome that is killed, crashed and reopened, with the network and the clock misbehaving |

**`apps/api` also has a `fitness` script** (`corepack pnpm --filter @questionbank/api fitness`) — the
architectural gate suite: boundary rules, coverage thresholds, secret scanning, and every other
correctness-bearing check that is not a unit test of product behaviour. It runs as part of `test`, but it is
worth knowing it exists separately. CI runs the same scripts on every push.

---

## Documentation

[`docs/README.md`](docs/README.md) indexes every document, one line each.
[`docs/ENGINEERING-HANDBOOK.md`](docs/ENGINEERING-HANDBOOK.md) covers the conventions this codebase
follows — context boundaries, the `public/` barrel rule, the error taxonomy and the local setup path.
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) covers the system design, and
[`docs/DOMAIN-MODEL.md`](docs/DOMAIN-MODEL.md) the domain itself. Architectural decision records live
under [`docs/adr/`](docs/adr/).

---

Licensed under [MIT](LICENSE).
