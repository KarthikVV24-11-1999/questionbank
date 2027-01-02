# Implementation decisions

The `DEC-*` identifiers cited throughout the code. Each was taken when a milestone was planned,
before the code it governs was written, and most are cited in the module that enforces them.

**The code is the authority, not this file.** An entry here is an index entry: enough to know what
`DEC-M4-15` means when a comment cites it, and where to read the real thing. Where the two disagree,
the code is right and this file is stale. `decision-rules.spec.ts` fails the build if an identifier
is cited with no entry here, or carried here and cited nowhere.

**Three registers share the letter D, and they are not the same thing.** `D1`–`D10` are the
domain-model design decisions in [DOMAIN-MODEL.md](DOMAIN-MODEL.md); anything numbered above ten in
that same form is debt, in [DEBT.md](DEBT.md). `D-001`/`D-002`, hyphenated, are the product decisions
in [DECISIONS.md](DECISIONS.md). `DEC-*`, here, are implementation decisions.

**Numbering has gaps**, and some identifiers are reused. Both are recorded rather than tidied —
see *Collisions* below.

---

## Collisions — the same identifier, two decisions

Unqualified `DEC-n` means **M3's** plan, which is the overwhelming majority of its use. Three
identifiers were also used for an earlier milestone's decision, and the citing file's location is
what tells them apart. The planning documents that would settle this no longer exist, so both senses
are recorded rather than one being guessed at.

| Identifier | Under `contexts/content/**`, `apps/studio/**`, `packages/content-renderer/**` | Elsewhere |
|---|---|---|
| **DEC-2** | M3 — the closed node vocabulary | **M2**, in `src/testing/golden/**` — the golden-set real-paper gate |
| **DEC-3** | M3 — the answer key and the content → scoring seam | **M2**, in `contexts/scoring/domain/**` — invalid overrides are unconstructible |
| **DEC-6** | M3 — media bytes outside the database *(`contexts/content/**`)* | M3 — chemical notation vs. structures *(`packages/content-renderer/**`)* |

`DEC-1` is also cited once as "M2 DEC-1" ([ADR-0006](adr/ADR-0006-aggregation-spec-on-exam-profile-version.md)),
explicitly qualified, for a different decision: `AggregationSpec` lives on `ExamProfileVersion`.

---

## M3 — the content model

### DEC-1 — Content owns the lifecycle state machine
Every legal transition, every refusal and every publication precondition lives in content's domain.
Handlers drive a machine they do not own: they authorize, resolve the facts the domain cannot know,
save and audit. The load-bearing criterion is that publication is blocked without tags, provenance,
resolved licensing, a solution, a reviewer signature and a valid answer specification — and every one
of those checks lives in the domain.
→ [ADR-0010](adr/ADR-0010-content-owns-the-lifecycle-state-machine.md) · `application/handlers/lifecycle-handlers.ts`

### DEC-2 — The node vocabulary is closed
A renderer that meets a node kind it does not know cannot render it, and INV-14 promises
deterministic rendering across web, mobile, offline and print. Adding a node is a reviewed change in
`content-body.ts` *and* in the renderer, plus a `schemaVersion` bump. The constructor crosses the
public barrel too, because a consumer that hand-built a `ContentBody` would build one the renderer
has never been asked to render.
→ `domain/content-body.ts` · `renderer-seam.spec.ts` · *(see Collisions — M2's DEC-2 is the golden-set gate)*

### DEC-3 — The answer key lives on the response specification
`ResponseSpecification` carries the key, and `answer-key-projection.ts` is the M3 → M2 seam that turns
it into the `AnswerKeyData` the executor consumes. Its guarantee is enforced on the write path: **a
specification whose projection the executor refuses cannot be saved**, so an author is told what is
wrong with their numeric item rather than a database constraint name. The item-type vocabularies on
both sides must agree, asserted as a set equality so either side drifting shows up.
→ `application/answer-key-projection.ts` · *(see Collisions — M2's DEC-3 is about overrides)*

### DEC-4 — Authoring DTOs carry the answer key; delivery DTOs never do
Three conditions, ratified before M3-01 and not negotiable at the point of enforcement:
1. The authoring route list is **enumerated and closed** (`x-authoring-routes` in `content.yaml`),
   never inferred from a path prefix — a prefix check makes `/v1/authoring-preview/…` an authoring
   route by accident.
2. The check asserts **both directions** — keys absent from every delivery schema, *and* present on
   every authoring schema meant to carry one. A one-directional check passes when somebody silently
   removes the key from the editor.
3. No `Authoring*` DTO is reachable from a delivery controller, asserted **by import graph** rather
   than naming convention, because a rename defeats a convention.
→ [ADR-0009](adr/ADR-0009-authoring-dtos-carry-the-answer-key.md) · `fitness/content-rules.ts`

### DEC-5 — The Studio has no router
The route table is data the shell consumes. Filters live in the URL so a screen is a link somebody
can send, and the query string is reached through a small port — the router, when it exists, replaces
the port and nothing else. Asserted negatively on every surface: the shell, the item browser, queue
management and the review workspace each have a test that they import no router.
→ `apps/studio/src/shell/navigation.ts` · carried as debt **D30**

### DEC-6 — Media bytes live outside the database and outside the domain
`ApplicationPorts` is the only place in the content context where a byte array is named, so that no
command, handler, DTO, route or event has to — asserted by source scan. A command names a
`storageKey`, never content; the upload edge puts the bytes and the store answers with a key. The
failure being prevented is a base64 blob in a JSONB column, invisible until the table is unmanageable.

*In `packages/content-renderer/**` the same identifier marks a different decision:* chemical
**notation** renders through the same MathML pipeline as mathematics, while chemical **structures**
are deliberately out of scope and degrade to a documented affordance — "author it as a diagram asset"
— rather than a half-drawn ring. Carried as debt **D19**.
→ `application/ports.ts` · `packages/content-renderer/src/chem-to-mathml.ts`

### DEC-7 — The import path cannot create a draft the editor would refuse
The batch format is JSON Lines with a **header record first** carrying the batch identity, the source
description and a licensing declaration every record inherits. The parser turns bytes into records and
asserts nothing about their shape, so every authored body goes back through `createContentBody` —
without which a document could carry an equation with a blank `textAlternative` that the interactive
editor refuses and ACC-02 forbids. Import runs **no duplicate check and says so** in words; duplicate
detection is M4's.
→ `application/import/import-batch.ts` · `application/handlers/import-handlers.ts`

---

## M0 — the walking skeleton

### DEC-M0-1 — A check that cannot read its input and says nothing is a vacuous check
A glob shaped in a form the parser does not handle is rejected rather than silently ignored, and every
scan asserts that it scanned something. The standing instruction is against a vacuous green.
→ `fitness/workspace-rules.ts` · `platform/composition/app-factory.spec.ts`

### DEC-M0-2 — The workspace is checked for internal consistency
Not a boundary rule: every package the `pnpm-workspace.yaml` globs could reach has a `package.json`,
and every one of those declares the `test` and `typecheck` scripts the root scripts call.
→ `fitness/workspace-rules.ts`

### DEC-M0-3 — The CI workflow is a thin caller with no assertions of its own
Every gate lives in `apps/api/src/fitness/` and is run from the workflow by name — one implementation,
run the same way locally and in CI. An inline assertion in a `run:` step is a violation the workflow
parser catches.
→ `.github/workflows/ci.yml` · `fitness/ci-rules.ts` · see also [ADR-0023](adr/ADR-0023-the-ci-workflow-is-executed-and-leaves-tier-2.md)

### DEC-M0-5 — The composition seam is a fourth barrel export
`platform/composition/` may import only `contexts/*/public/composition.js`. A context composes its own
handlers, repositories and adapters and returns a `DynamicModule`; nothing in the composition root
reaches past that seam, which is why a context that owns a domain type is the only thing that can
construct one from validated configuration.
→ [ADR-0015](adr/ADR-0015-the-composition-seam-is-a-fourth-barrel-export.md) · `contexts/*/public/composition.ts`

### DEC-M0-6 — The Learn shell is deferred
ROADMAP named "Learn and Studio app shells" under M0; there is no `apps/learn`. Building it would be
three weeks of work five milestones early, in the wrong bounded context, that M8 would have to inherit
or throw away. The same argument was later reused to refuse a minimal user table.
→ [ADR-0012](adr/ADR-0012-the-learn-shell-is-deferred-to-m6.md)

### DEC-M0-7 — The auth stub issues a principal, not an identity
There is no user store, no password, no refresh rotation, no revocation list and no role assignment —
all five are Identity's, in M8. Signing keys have **no default**, deliberately: a key an application
never chose to set is not a safe one.
→ [ADR-0014](adr/ADR-0014-the-auth-stub-issues-a-principal-not-an-identity.md) · `platform/auth/token.ts`

### DEC-M0-8 — Configuration is read once, at one place
`loadConfigFromProcessEnv` is the only reader; `loadConfig` itself is pure and takes `env` as a
parameter. Test and tool support is not shipped runtime and defaults `DATABASE_URL` independently of
the running application's config. In Compose, postgres publishes 5432.
→ `platform/config/config.ts` · `fitness/platform-rules.ts`

### DEC-M0-9 — Liveness and readiness are two routes, not one
`/healthz` answers "is this process alive"; `/readyz` answers "can this instance serve a request right
now", which here means the database is reachable. Compose's `depends_on: { condition: service_healthy }`
depends on that difference existing as two routes. Neither is authenticated and neither is contract.
→ `platform/http/health.controller.ts`

### DEC-M0-10 — One interceptor turns a request into a span tree
It sits entirely in `platform/`, wired once in `createApplication`, and wraps whatever the matched
controller does. No context file changes to get tracing. The exporter is deferred — debt **D31**.
→ `platform/observability/telemetry.interceptor.ts`

### DEC-M0-11 — Terraform is linted as text, not validated
There is no HCL parser and no AWS provider plugin in the offline store, so the rules scan the text of
every `.tf` file. What that proves is exactly what a text scan can honestly prove, and nothing about
whether the configuration would apply.
→ [ADR-0013](adr/ADR-0013-unrunnable-infrastructure-is-proven-by-parsing.md) · `fitness/terraform-rules.ts`

### DEC-M0-13 — Navigation over the History API, not a router
A typed route table turned into working back/forward. **Not a router**: no nested layouts, no loaders,
no code splitting, no validated search state — deliberately small enough to delete in an afternoon.
→ `apps/studio/src/shell/use-route.ts` · carried as debt **D30**

### DEC-M0-14 — Rule 3: when a fact changes, rewrite the test to assert the new truth
A test left asserting something that has stopped being true is worse than no test. Where M0 closed a
gap an earlier test recorded as absent, the test was rewritten to assert presence rather than left
recording an absence.
→ `fitness/content-rules.integration.spec.ts` · `apps/studio/src/shell/StudioShell.spec.tsx`

---

## M4 — governance and the review workspace

### DEC-M4-1 — The ageing sweep releases and escalates; escalation does not reassign
One command, one handler, nothing that implies a timer. It releases every expired lease and writes a
role-targeted escalation row that Content Ops acts on — it never claims, assigns or otherwise decides
who holds an item. A version whose `stateEnteredAt` the domain refuses is skipped, not the whole sweep
failed.
→ `application/review/handlers/ageing-handlers.ts`

### DEC-M4-2 — Decision evidence: absent and empty are different answers
`candidatesShownIds` is **required and may be empty**. A caller that never ran the duplicate check must
say so by omitting the field entirely, never by sending `[]` — collapsing the two is exactly what
`assertDecisionEvidenceComplete` exists to prevent. Fingerprints are computed on claim, when the full
`ItemVersion` is already in hand.
→ `domain/review/decision-evidence.ts` · `application/commands/lifecycle-commands.ts`

### DEC-M4-3 — Approve-with-edits is a reviewer act, and the author stays the author
The reviewer is recorded in `editedBy`, the edit is bounded by an enumerated scope, and an
out-of-scope edit is refused with the field named. No second reviewer is required for the common case.
→ [ADR-0018](adr/ADR-0018-approve-with-edits-keeps-the-author.md) · `application/review/handlers/reviewer-edit-handlers.ts`

### DEC-M4-4 — The audit chain is database-enforced and locally anchored
The hash is computed in the database so the chain cannot be bypassed by an application that forgets.
The daily anchor is HMAC-signed with a key that **must differ** from the auth signing key — one key
compromised should not forge both sessions and history. External witnessing is Tier 3,
`Fail — blocked`: no network, no account, no witness.

> **Correction (2026-08-20).** DEC-M4-4 stated the link as `sha256(canonical(row) ‖ prev_hash)`;
> M4-22's acceptance criterion states the opposite order. **M4-22's order governs** —
> `SHA-256 over prevHash ‖ canonical` — and is normative in
> [ADR-0020](adr/ADR-0020-the-audit-chain-is-database-enforced-and-locally-anchored.md). Both orders
> are sound; what mattered was fixing one, because the point of the decision is that two
> implementations produce identical bytes.

→ [ADR-0020](adr/ADR-0020-the-audit-chain-is-database-enforced-and-locally-anchored.md) · `platform/persistence/audit-link.ts`

### DEC-M4-5 — No reviewer pool exists anywhere in M4
The throughput gate and QC sampling's second-review assignment are blocked on **one** missing
resource, not two. The wording was fixed at the start of the milestone rather than at its end, so it
could not drift toward "basically met" as pieces landed — and that wording is itself enforced:
`timing-criterion.spec.ts` fails the build if the gate's phrase appears anywhere without its status
beside it.
→ `src/testing/review/timing-criterion.spec.ts` · `src/testing/review/machine-time.integration.spec.ts`

### DEC-M4-6 — `ItemDefect` and `AnswerKeyChallenge` move to M5
Taken at ratification, before any M4 code was written. An upheld challenge needs a corrected published
version and debt **D25** forbids exactly that, so the intake would have shipped a loop that does not
close — worse than not shipping it, because it looks like a feature.
→ [ADR-0022](adr/ADR-0022-item-defect-and-answer-key-challenge-move-to-m5.md)

### DEC-M4-7 — The review sub-boundary inside content
`authoring/` imports nothing from `review/`; `review/` reaches authoring only through `domain/**` and
four named shared contracts. It governs `application/` and `infrastructure/`, **never `api/`**
(amended 2026-08-26). A handler in `application/review/**` cannot reach a private helper in
`lifecycle-handlers.ts`, which is why a one-line error unpacking appears in both — field names, not a
rule, so there is no judgement to drift.
→ [ADR-0019](adr/ADR-0019-the-review-workspace-lives-inside-content.md) · `fitness/content-rules.ts`

### DEC-M4-8 — Review is subject-scoped, and the subject is resolved rather than declared
For a subject-scoped author their scope **is** the subject of everything they author; a Physics-scoped
principal has no legitimate reason to declare anything else. A review assignment without a subject is
refused at construction. What stays open is a principal whose scope changes between creation and a
later touch — debt **D23**.
→ `application/authorization.ts` · `domain/review/review-assignment.ts`

### DEC-M4-9 — Two assignment paths, and `content_ops` has no claim path
The reviewer's **pull** (`ClaimNextForReview`, subject declared and checked against their own scope)
and Content Ops' **push** (`ReassignReview`, naming the reviewer directly, used when handling an
escalation). Content Ops is refused a claim path outright. The queue's confidence signal is "clean
items first", computed from M3's existing validation counts rather than a second implementation.
→ `application/review/commands/assignment-commands.ts` · `application/review/policies.ts`

### DEC-M4-10 — The undo window is a client-side delay, not a compensating record
`content.review_decision` is append-only with no mutator, and the transition table has no reverse edge
from `approved` back to `in_review` — so there is nothing to retract once a decision reaches the
server. Nothing is sent until the window elapses. A reviewer who closes the tab inside it loses that
decision; the item stays claimed until its lease expires, which is recoverable by re-deciding.
→ `apps/studio/src/features/review-workspace/undo-buffer.ts`

### DEC-M4-11 — A non-approving outcome names a reason from the taxonomy
Ten reasons, chosen by keystroke. `DUPLICATE` must name its target. The taxonomy exists in two places
— the domain's declaration and the mirror the Studio imports — and a parity test asserts them equal
over the whole table.
→ `domain/review/rejection-taxonomy.ts` · `packages/contracts/src/review-taxonomy.ts`

### DEC-M4-12 — Review is inside the authoring family
Routes mount under `/v1/authoring/review/**`, the enumerated key-bearing prefix ADR-0009 already closes
over, which is why reviewing needed no amendment to it. The honest proof is the opposite of delivery's:
a review response is *capable* of carrying key material when the caller asks for it.
→ `contexts/content/api/review.controller.ts`

### DEC-M4-13 — Queue health is Content Ops' capacity-planning surface
Depth and pace are visible; there is **no per-reviewer comparison, rank or leaderboard**. A `reviewer`
principal sees only their own decisions; only `content_ops` sees every reviewer's breakdown and the
true aggregate. Overdue items are derived live from `ageState`, never read from the escalation table —
which nothing populates without a scheduler (**D36**).
→ `application/review/queries/queue-queries.ts` · `application/review/policies.ts`

### DEC-M4-14 — QC sampling is deterministic, and never on the critical path
`isSampled` hashes the decision id, so the same decision samples the same way years later. It is
deliberately **not** wired into the decision handler: a decision's outcome and timing cannot depend on
whether it lands in the sampled 5%. Blocking on it would put a second reviewer on the critical path of
one approval in twenty and destroy the throughput the milestone exists to produce.
→ `domain/review/qc-sampling.ts`

### DEC-M4-15 — Nothing in M4 is scheduled
`now` is supplied by the caller and never read from a clock inside the domain or application layer. The
HTTP boundary is where the wall-clock read belongs, and a scheduler firing the sweep on the hour would
apply the same discipline. `SweepReviewAgeing` and `RefreshFingerprints` have no route — neither is a
reviewer-facing action. Carried as debt **D36**.
→ `application/review/commands/ageing-commands.ts` · `contexts/content/api/review.controller.ts`

### DEC-M4-16 — Tripwires on the audit chain
Tripwire 2: the app role gains no `UPDATE`. §9 rule 11 already withholds `UPDATE`/`DELETE`/`TRUNCATE`
on every platform table, and the chain columns must not become the reason that softens. The backfill
disables the append-only trigger for the length of one statement inside the migration's transaction
and re-enables it, rather than weakening the rule permanently for a one-time migration.
→ `infra/migrations/20260820190000_platform_audit_chain.sql`

### DEC-M5-1 — Two M5 acceptance criteria are `Fail — blocked` from the start
First-pass review acceptance (≥ 60%) and cost per published item (≤ 40% of the human-only baseline)
cannot be measured here: both need a reviewer pool, and none exists. The wording is fixed at the start so
it cannot drift toward "basically met" as pieces land — the same move DEC-M4-5 made for reviewer
throughput. They are blocked on **one** resource, not two, and what they do *not* block is the
verification catch rate (F34) and the evaluation gate (F31), which are measurable offline.
→ `testing/eval/eval-run.ts`

### DEC-M5-4 — The eval corpus is the 100 known-bad, plus synthetics
The golden set is specified as 250 real items with official keys plus 100 known-bad negative controls. The
250 real items are B1 — the licensing decision that has blocked the scoring golden set since M2 — and
nothing here attempts to source papers. M5 builds the 100 known-bad controls, on which F34's catch rate is
measured and not blocked, and synthetic positives clearly labelled as such. A run reporting zero official
items says so in words and is not a validated run.
→ `testing/eval/eval-corpus.ts` · `testing/eval/eval-run.ts`

### DEC-M5-9 — The budget is enforced at enqueue, not at call
A budget checked at call time has already committed to the work by the time it refuses, and a
partially-generated run is the worst outcome: tokens spent, nothing publishable. A run is admitted
against its period's budget when it is enqueued, in the transaction that writes it, so one that does not
fit is never written and the refusal says by how much. **Proposed at M5 and implemented at M5-41; it was
never ratified by anyone but the task that built it.**
→ `contexts/generation/application/handlers/run-handlers.ts` · `contexts/generation/infrastructure/generation-run.repository.ts`

### DEC-M5-10 — What counts as a regression, and who records an evaluation
The architecture says regression blocks promotion and does not say what one is. An evaluation run's
outcome is **derived by the domain, never asserted**: a dimension the baseline reported that this run
scores lower on, or does not report, is a regression; a dimension with an absolute floor (verification
catch rate on known-bad items, 95%, F34) scored below it is one; a run that measured nothing is not a
pass; a version's first evaluation has no baseline, so only floors apply. A regression is stored as
`fail`, which the activation gate does not accept. Recording an evaluation is `content_ops`'s alone: the
pipeline is what a pass lets through, so it cannot certify itself. **Chosen at M5-43 where the document
was silent; nobody else has agreed to these thresholds.**
→ `contexts/generation/domain/evaluation-run.ts` · `contexts/generation/application/policies.ts`

### DEC-M7-6 — Scoring's event is made atomic with the score record before Learning consumes it
`AttemptScored` was written to the outbox by an adapter that opened its own transaction, so the score record
committed in one and the event in another. Through M6 nothing consumed the event and the gap cost nothing. Learning's
only input is `AttemptScored`, and a score with no event is a mastery update that never happens, with no message in
the outbox to fail and so nothing the dead-letter queue could show. The repository now takes the event with the
record — `ScoreRecordRepository.save(record, event)` — and writes both on one connection in one transaction, the shape
assessment's attempt repository took at M6-39. A re-score's completion and `AttemptsRescored` are written the same way.
The adapter that opened its own transaction is deleted rather than wrapped. A reconciling sweep was rejected: it would
have Learning read scoring's tables, which the boundary rules forbid.
→ `contexts/scoring/infrastructure/score-record.repository.ts` · `contexts/scoring/infrastructure/rescoring-operation.repository.ts` · `contexts/scoring/application/handlers/scoring-handlers.ts`

### DEC-M7-1 — Learning reads evidence through two seams, and assembles it itself
Neither event carries what mastery is defined on — per-slot outcome, item version, concept identity, difficulty — and
scoring's own header says Learning reads the owning context rather than trusting a copy. Two seams are offered through
`public/composition.ts`, as content offers its catalogue to assessment (ADR-0015): scoring offers the per-slot outcomes
of one attempt (identifiers and outcomes; no response, no key), and content offers the primary concept, taxonomy version
and authored difficulty of a set of item versions. Learning assembles `MasteryEvidence` from the two and owns the result,
with no production import of either context. Curriculum is not a source: it owns the taxonomy and does not know which
item tests which concept.
→ `contexts/scoring/application/queries/scoring-queries.ts` · `contexts/content/application/queries/version-taxonomy-queries.ts`

### DEC-M7-3 — Difficulty is the authored band, named as an estimate
Difficulty as a measured fact belongs to Psychometrics, which does not exist yet. Learning uses
`content.item_version.difficulty_estimate` — foundational, moderate, challenging, advanced — carried on the evidence as
`difficultyEstimate`. It is an author's judgement and not a measured *p*-value, and the field names and the debt entry
both say so. The trigger is the first item statistics Psychometrics produces; the states then recompute from evidence
that was retained for exactly that reason.
→ `contexts/content/domain/repository-ports.ts`

### DEC-M7-5 — Evidence is attributed to the primary tag only
`item_taxonomy_tag` carries a weight and an `is_primary` flag, with exactly one primary per version. If a secondary tag
at weight 0.4 counted, "8 responses" would stop being a count. One response is one piece of evidence for the item's
primary concept and nothing for its secondary tags; the weights are not read. Weighted attribution needs item statistics
to calibrate, and the evidence rows retain the item version so a later rule recomputes from history without
re-collecting.
→ `contexts/content/infrastructure/version-taxonomy.reader.ts`

### DEC-M7-2 — The learner's sitting is a StudySession, owned by Learning
Assessment's `form_session` is a sitting a *form* declares. D-002 reads *2 sessions* and *a different session*, which is a
*learner's* sitting: one word with two meanings inside one rule. The shipped schema is left alone; `form_session` is
called a **shift** in prose and keeps its name in the database. Learning owns a `StudySession`, a learner-scoped window
closed by an idle gap (30 minutes by default, tunable per exam alongside the other D-002 thresholds), and every piece of
evidence is assigned one as it arrives, so a mock attempt and a practice run both count uniformly. Renaming
`form_session` was rejected because it rewrites two composite constraints a week after they landed; reading *2 sessions*
as *2 attempts* was rejected because massed evidence in one afternoon would qualify as mastery.
→ `contexts/learning/domain/mastery-evidence.ts`

### DEC-M7-4 — A practice run is its own aggregate, on the shared engine *(Rejected)*
**Rejected; DOMAIN-MODEL D2 stands.** The proposal was that practice be a separate `PracticeAttempt` aggregate in Assessment, because M6's `Attempt` is
deadline-bearing and single-submission and carries four composite foreign keys that encode mock invariants, and a mode on `Attempt` would make each of them
"enforced when mode = mock". D2 states the opposite, and states it as a foundational decision: *"`Attempt` is mode-parameterized, not duplicated. Mock,
practice, and diagnostic are one aggregate distinguished by a pinned `DeliveryPolicy`. Alternative designs duplicate response capture, timing, and scoring
three times and guarantee divergence."* The model already has what the proposal said was missing: `mode (mock / practice / diagnostic)`, a pinned
`deliveryPolicy` carrying `pausable` and `feedbackMode`, an optional `FormId?` and an optional `serverAnchoredDeadline?`. The grounds for splitting were
properties of the schema M6 happened to build, which is non-null only because M6 built mocks and nothing else.
The objection has an answer that needs no second aggregate: constrain the nullability by mode, so every row is checked and nothing becomes "not applicable".
`CHECK ((mode = 'mock') = (form_id IS NOT NULL))`; the composite foreign keys stay and fire whenever `form_id` is present; the same shape for the server-anchored
deadline, driven by the pinned policy; `mode` and `delivery_policy` pinned at creation and never granted `UPDATE`. A practice run's evidence reaches Learning
through the same port as a mock's. That is the track that builds practice, not this one.
→ `contexts/learning/domain/mastery-evidence.ts`

### DEC-M7-7 — D-002's thresholds are rows in the database, versioned, and pinned on what they decided
DECISIONS D-002 says the thresholds are tunable per exam, DOMAIN-MODEL 12.2 says they are configuration and not code, and
BACKEND-ARCHITECTURE keeps mastery thresholds in the database with the marking rules. So the context's source carries none:
`learning.mastery_rule_set` holds one immutable row per version, named by the SHA-256 of its canonical thresholds, scoped to a
taxonomy version (the exam-shaped identifier evidence carries) with a platform default where none is published, and a
transition will name the version it was decided under, so a change never restates history. The `StudySession` idle gap is
one of the values, not a second setting. A rule fails the build on a threshold literal in production source. Publishing is an
administrator's act behind step-up and is audited. **Three values D-002 does not give were chosen here and nobody else has
agreed to them**: below what recent accuracy a concept with evidence is `weak` (0.5), and the decay's half-life (60 days) and
confidence floor (0.5).
→ `contexts/learning/domain/mastery-rule-set.ts` · `infra/migrations/20261028100000_learning_mastery_rule_set.sql` · `contexts/learning/application/handlers/rule-set-handlers.ts`

### DEC-M7-8 — Decay is computed at read, not applied by a sweep
Confidence is built from the evidence (its count, the sessions and items it spans, and the spread of difficulty it covers) and multiplied by a
recency factor that halves every half-life since the last response. A `strong` state whose confidence falls below the floor reads as `developing`.
That is a function of the evidence and of the instant of the read, so it needs no scheduled job, leaves no stale row behind, and cannot fail to run;
D36 already names what the repository lacks around scheduled work. `decayAppliedAt` records the instant a read was computed against, and not when a
job ran. `decayedTo` (from a state) and `deriveConceptState` (from the evidence) are two paths to one read, and a spec holds them to each other.
A regression that decay alone produces is observed at read; the next response recomputes the state and records it (M7-15). **The half-life, the floor and
the line below which a state with evidence is `weak` are chosen values: D-002 does not give them.**
→ `contexts/learning/domain/concept-state.ts`

### DEC-M7-9 — A promotion's `from` is the weakest state since the concept was last strong, and verification is its own step
DOMAIN-MODEL 12.2 and the roadmap name a `weak → strong` transition with `verifiedAt` set as the north-star event. Accuracy moves one response at a time, so a
concept that was weak passes through `developing` on the way up; read as "the state the instant before", a promotion's `from` would almost never be `weak` and
the event would almost never happen. So `from` is the weakest state the concept was in since it was last strong, or since it was first assessed, kept with the
concept's state as it is advanced. Reaching `strong` on D-002's five clauses is recorded at once as a qualification, with its responses and no `verifiedAt`;
it becomes a gain only when confirmed by further correct responses on other items, in a sitting the qualifying responses were not in, at least the rule set's
gap after the qualification, each of the three refused separately and under the rule set the qualification was pinned to. A regression, whether from
accuracy or from decay observed at the next response, is a transition of its own: the gain it reverses is never touched, and the table will not let it be.
**This reading, and "different items" meaning other than those that qualified it and each other, were chosen where D-002 is silent.**
→ `contexts/learning/domain/mastery-transition.ts` · `infra/migrations/20261028120000_learning_mastery_transition.sql`

### DEC-M7-10 — A gate that names a test asserts the test runs
A fitness rule that located its evidence by checking that a test's title was in a file was checking the code's intentions: `describe.skip` leaves every
title where it was, so the key-free table passed on the attempt-responses surface while neither of its two tests ran (D73). The file is now parsed, and a title
under `.skip`, `.todo`, `.skipIf`, `.runIf`, or silenced by a `.only` elsewhere in the file is its own violation naming the form that stops it. A title matches
on the source of a test or describe call's title argument, because the table names the start of the real title. `key-free-rules.ts` was the only rule that
named tests by title. The first result was red on the one row that had been skipped, which was correct, and the rule was not weakened to clear it: the proof was
moved to where it runs, and the learner-screens row, which had been passing on a *comment*, got a test of its own.
→ `apps/api/src/fitness/test-locator.ts` · `apps/api/src/fitness/key-free-rules.ts`

### DEC-M7-11 — A spec that sends requests to a Nest application starts it on loopback
supertest starts a non-listening server with `listen(0)` (the wildcard address) and connects to `127.0.0.1:<port>`; where the platform lets a wildcard and a
specific-address listener share a port number, a stray loopback listener can take the request and answer it with whatever it answers an unknown path with. Every
spec that calls `getHttpServer()` starts its application with `serveOnLoopback`, and a rule fails one that does not.
→ `apps/api/src/testing/loopback.ts` · `apps/api/src/fitness/loopback-rules.ts`

### DEC-M7-12 — A practice attempt's pin is per slot, so growing the list adds pins and changes none
INV-04 says an attempt is pinned at creation; D2 says mocks pin a form and practice grows its slot list dynamically. Both hold because the pin was never the
attempt's list. `attempt_slot` records, per slot, the one item version it was given, and `response_event` is tied to that slot and version by a composite key; the
attempt-level list of versions is a projection of those rows, not a second fact. Appending a slot inserts a pin and nothing can change one (`attempt_slot` stays
append-only for every role), so a response recorded before the list grew resolves to the version it was given after. Whether a slot may be added is keyed on a
pinned column, the absence of a form, and not on the attempt's mode as a state of mind: a mock keeps exactly the rule it had.
→ `contexts/assessment/domain/attempt.ts` · `infra/migrations/20261029110000_assessment_practice_slots_grow.sql`

### DEC-M7-13 — `adaptive` selection is not offered, and says why
DOMAIN-MODEL marks adaptive selection H1: choosing by what the learner is likely to get right needs item statistics, and Psychometrics (context 6) does not exist
and has produced none. The strategies offered are `filtered`, `targeted` and `spaced_review` (the last refused until the review schedule exists). Asking for
`adaptive` is refused as `PRACTICE_ADAPTIVE_NOT_AVAILABLE` and not as an invalid value, so a client built ahead of it learns the reason. The strategy joins the list the
day something can honour it.
→ `contexts/assessment/domain/delivery-policy.ts`

### DEC-M7-14 — A practice delivery is in the exposure ledger, keyed by the attempt slot that made it
The ledger's rows were tied to a form and a session by composite keys, and a practice run has neither. Exempting practice from `exposure_ledger_matches_session`
would have left the one record that stops an item being burned silently incomplete for the delivery path with the most volume. Instead a row describes exactly one of a
form slot or an attempt slot (`CHECK ((form_id IS NULL) = (attempt_id IS NOT NULL))`), the form's session and anchor flag are present exactly when the form is, and a
new composite key ties an attempt row to the slot that delivered it. Both directions are held: a row must describe a real slot, and a practice slot cannot commit without
its row (a deferred constraint trigger). Item counts include practice deliveries; per-session exposure, which a practice run has no session for, reads form rows only.
Practice never offers an anchor.
→ `contexts/assessment/infrastructure/attempt.repository.ts` · `infra/migrations/20261029120000_assessment_exposure_counts_practice.sql`


### DEC-M7-15 — A skip is not evidence
A learner who gives up on a question has said they do not know, not what they got wrong, and D-002 counts responses. A skip is therefore neither a correct nor an incorrect response:
it leaves the projection's answer empty, scoring reads the slot as unattempted, and Learning's evidence assembly ignores it. Counting it as *attempted and wrong* would let giving up move
mastery the way a mistake does, and would turn a mock-day skip of forty questions into forty pieces of evidence about concepts the learner never engaged. Decided in the log's vocabulary
(ADR-0051) and not left to the projection.
→ `packages/attempt-engine/src/response-event.ts` · `docs/adr/ADR-0051-the-response-log-can-say-a-learner-gave-up.md`

### DEC-M7-16 — A give-up makes an error entry of its own kind, and moves no mastery state
An error notebook is for exactly what "gave up" is, so a question the learner gave up on makes an `ErrorEntry` of kind `gave_up` with the system's cause `gave_up`; the learner supplies
a cause only for a wrong response (conceptual, calculation, misread, time, guess) and cannot relabel a give-up. A wrong response is evidence and an entry both; a give-up is an entry only.
Which unattempted slots were given up on is assessment's to say (`gaveUpAt` on the response timings, held to the projection over generated logs), and the entry is cleared, as every entry
is, only by a verified mastery transition for the concept, from before it qualified (`learning.guard_error_entry`).
→ `contexts/learning/domain/error-entry.ts` · `platform/composition/learning-evidence.ts` · `infra/migrations/20261030120000_learning_error_entry_and_bookmark.sql`

### DEC-M7-17 — The effort gate differs for a mock and a practice run by what the attempt pinned
FRS 277 unlocks a solution after effort; a mock's solutions also wait for submission and a practice slot's open as it is attempted or skipped. That difference is the pinned
`feedbackMode` (`deferred` / `immediate`) read by the `solution_release` view, not a branch on the mode, so the rule holds for every row. A delivery that pins neither is treated
as deferred: the safe side.
→ `infra/migrations/20261030110000_assessment_solution_release.sql` · `contexts/assessment/domain/solution-release.ts`

### DEC-M7-18 — A bookmark points at an item and is resolved at read
A bookmark stores the item, not a version, so it follows the item to its current published version without being touched. When the item is retired the bookmark is kept and shown as
retired with the last version published; an item content does not know is shown as unknown and also kept. Standing is content's to say and arrives through the seam content offers
Learning, never copied.
→ `contexts/learning/domain/bookmark.ts` · `contexts/content/application/queries/item-standing-queries.ts`

### DEC-M7-19 — A re-score is announced by an event per attempt, written in the transaction that supersedes it
`AttemptScoreSuperseded` names the operation, the attempt, the record that now stands, the one it replaced and the generation. One event per attempt and not a list in `AttemptsRescored`,
because Learning's work and its failures are per attempt and an event that grows with the scope of a correction has no bound; and a fact of its own and not an `AttemptScored` for a successor,
because a consumer should not have to open a payload to learn that a first score is a correction. The supersessions, the completion and every event are one write (ADR-0053).
→ `contexts/scoring/domain/events/scoring-events.ts` · `contexts/scoring/infrastructure/rescoring-operation.repository.ts` · `docs/adr/ADR-0053-a-re-score-announces-each-attempt-it-superseded-and-learning-corrects-beside-the-record.md`

### DEC-M7-20 — A corrected concept is re-decided from its evidence, and what disagrees is revoked
A correction to a response restates the concept's history from nothing over the evidence as it now stands. The leading stored transitions that agree with the result are kept with the rules that
decided them; everything from the first disagreement on is revoked beside the transition and replaced by what the corrected evidence gives, under the rule set in force when it is replayed.
A promotion granted on an outcome that changed therefore does not survive its correction, and is created again only if the corrected evidence still earns it. Nothing is deleted.
→ `contexts/learning/domain/mastery-transition.ts` · `contexts/learning/application/handlers/record-evidence-handler.ts` · `infra/migrations/20261031100000_learning_evidence_corrections.sql`

### DEC-M7-21 — A skipped slot contributes its unearned marks to a finding
A finding is the marks a concept cost: what was available less what was awarded, attributed to the item's primary concept (DEC-M7-5), ranked by that sum and not by a count of wrong
answers. A skipped slot is included at its full marks, because the learner lost them to that concept whether or not they tried, and leaving them out would rank a concept they avoided
below one they attempted and got wrong. It stays out of evidence (DEC-M7-15) and moves no mastery state; the finding counts skipped slots separately so *avoided* can be told from *tried
and lost*. A dropped slot has no marks, a bonus paid in full and an indeterminate one could not be judged, so none is the learner's loss.
→ `contexts/learning/domain/diagnostic-report.ts`

### DEC-M7-22 — The projection says what the interval cap discarded
`timeOnItemMs` caps every visit → leave interval, so a learner who thought for five unbroken minutes read the same as one who walked away, and nothing in the projection said the number had
been cut. A slot now carries beside it `truncatedIntervals` (intervals over the cap), `discardedMs` (what they ran beyond it) and `unclosedVisits` (visits that never reached a leave, whose time is
not known at all, counted as nothing before and now counted as lost). All three come from the pass that produces the time. The cap's value is not settled here (ASSESSMENT-ENGINE section 14); only
that cutting to it is no longer silent. `timeOnItemMs` is a lower bound, and `timeOnItemMs + discardedMs` an upper one unless a visit never closed. The adversarial harness's restore check lets
`unclosedVisits` rise across a reopen, since a reopen starts a new visit, and nothing else.
→ `packages/attempt-engine/src/projection.ts` · `contexts/assessment/domain/response-timing.ts` · `tools/adversarial/src/browser-run.ts`

### DEC-M7-23 — "Slow" is a time per authored band, in the rule set, and a truncated slot is read against both of its bounds
There is a line for slow per authored difficulty band (`pace.slowAboveMs`), published with the mastery thresholds as versioned data and not written in source: 60 s, 90 s, 120 s and 150 s for
foundational to advanced in version 2 of the platform default. They are chosen and not measured (D71), at roughly NEET's minute a question at the low end and JEE Main's two at the high one.
A response is slow if the time counted is above its line, fast if the most it can have been is at or under it, and otherwise not known (ADR-0054). Version 1 of the default is immutable and has
no such values; a rule set without them gives no reading and is refused, never read against a default written in source.
→ `contexts/learning/domain/pace-analytics.ts` · `contexts/learning/domain/mastery-rule-set.ts` · `infra/migrations/20261101100000_learning_pace_and_review_thresholds.sql`

### DEC-M7-24 — The review values are a rule-set group, and published as version 2 of the default
The schedule's pass line, intervals, growth and lapse factors, and the lapse count at which a concept is escalated are the `review` group of the same rule set (`passAccuracy` 0.8,
`firstIntervalDays` 1, `growthFactor` 2, `lapseFactor` 0.5, `minIntervalDays` 1, `maxIntervalDays` 60, `escalateAtLapses` 3), chosen and not measured. They and `pace` are optional in the type because
version 1 is immutable and was published without them.
→ `contexts/learning/domain/mastery-rule-set.ts` · `src/testing/learning-thresholds.ts`

### DEC-M7-25 — A concept that keeps lapsing is escalated once, not repeated, and a targeted run is built from it first
At `escalateAtLapses` lapses (the rule set's, 3 in version 2 of the default) a concept stops being given a still shorter interval and becomes a finding of the kind the diagnostic report makes:
the concept, what it cost, and the targeted practice it escalates to (DOMAIN-MODEL: escalate to remediation rather than more repetition). That it happens once is the table's key, not a check in code:
`learning.review_escalation` is keyed by learner, taxonomy version and concept, written with `ON CONFLICT DO NOTHING`, and a row is history that is never changed. A delivery reports only the
concepts it escalated itself, so a replay and a later lapse say nothing. An escalated concept leaves what is due, and comes first in what a targeted run is about (`weakest`), whatever its state:
without that the finding would be one no run is built from. An escalation is withdrawn when the concept recovers or a re-score lowers the lapse count (D85, DEC-M7-27).
→ `contexts/learning/application/handlers/record-evidence-handler.ts` · `contexts/learning/infrastructure/review.repository.ts` · `contexts/learning/infrastructure/concept-reader.ts` · `infra/migrations/20261101120000_learning_review_escalation.sql`

### DEC-M7-26 — Learning's handlers are the policies its handlers declare, read from source
Whether a handler has a route is a question about the set of handlers, and Learning has no `HandlerRegistry` to ask. The set is read from the `policy(…)` declarations in `application/handlers/`:
a handler cannot run without one (`authorize` takes it), so the declaration is the one place each already names itself exhaustively. A registry built only so that it could be enumerated would be
a second list free to drift from the first; `fitness/source-scan.ts` is the precedent for reading source as a gate's subject. A `policy(` call the literal pattern cannot read is counted and fails the
contract, so a handler declared in a shape the scan does not understand cannot be missed. `learning-contract.spec.ts` holds every name to a route in `learning.yaml` or to a stated reason it has none,
and holds the learner, system and operator sets to INV-01 — the other direction of F15, which an endpoint without a spec fails and a handler without an endpoint does not. The same milestone made the
anatomy gate require a layer to hold TypeScript source and not merely exist, which `learning/api/` had passed for want of a file.
→ `apps/api/src/fitness/policy-declarations.ts` · `apps/api/src/contracts/learning-contract.spec.ts` · `apps/api/src/testing/context-anatomy.ts`

### DEC-M7-27 — An escalation stands exactly while the fold would make it, and a resolution is a row beside it
A concept is escalated while it has lapsed `escalateAtLapses` times and is not `strong`; the delivery that touches a concept decides both whether to escalate it and whether an open escalation
still stands, from the evidence as it now stands, so a recovery and a re-score that removes a lapse resolve it by the same computation that made it. The reason is recorded (`recovered`,
`lapses_corrected`). The resolution is a row beside the escalation and the escalation is never changed: `learning.review_escalation_resolution`, with `learning.open_review_escalation` as the single
definition of an escalation that stands, read by what is due, by `weakest` and by the review plan. A concept has at most one open escalation, and may be escalated again after one is resolved, so the
escalation's key now includes the instant it was made. A strong concept is not escalated at all: otherwise it would be resolved and made again by every delivery that touched it.
→ `apps/api/src/contexts/learning/application/handlers/record-evidence-handler.ts` · `apps/api/src/contexts/learning/infrastructure/learning-ledger.ts` · `infra/migrations/20261101130000_learning_review_escalation_resolution.sql`

### DEC-M7-28 — A seam states the bound on a call to it, once, and a caller pages at what it says
Content bounds a call to the reads it offers Learning, and the number was written in three places: content's own cap, a private constant in the evidence adapter, and — by omission — nowhere in
the bookmarks adapter, which asked in one call and answered `503` past the bound. `ContentForLearning` now carries `batchBound`, the cap its handlers refuse above, and the composition root's two
adapters page at it. This is not a domain threshold: what counts as slow or how many lapses escalate is policy and belongs in the versioned rule set; a batch size is a consequence of the callee's
contract and belongs to the callee. A test refuses one identifier more than the seam advertises, on each read, so the advertised number and the enforced one cannot part. The adapters stay in the
composition root; Learning learns nothing of the number.
→ `apps/api/src/contexts/content/public/composition.ts` · `apps/api/src/platform/composition/learning-standing.ts` · `apps/api/src/platform/composition/learning-evidence.ts`

### DEC-M7-29 — The attempt route returns the log, and a resumed device numbers from the log it merged
`GET` of an attempt returns the attempt and `events`: the log of what has been done in it, as the attempt engine's own events (`slot`, `sequence`, `monotonicMs`, `kind`, `answer`), in the server's
order, with nothing the server added (no item version, receipt instant or device) and without the events that arrived after the submission, which are kept and not scored. **The log, not a
projection with the last sequence:** a device rebuilds its state through the engine from events, so what it shows and the number it gives its next event are both read from one log; a projection
would be a second account of the attempt for the device to keep in step with it. A resumed session holds the union by event id of the device's record and the server's log, built by the
engine's own merge (REL-06), which does not require sequence numbers to be distinct, because a server log written before this change can hold two devices' events under one number. The events the
server returned are acknowledged, so they are not sent back. The cost is size: a three-hour sitting is some thousands of events, read once at boot.
→ `apps/api/src/contexts/assessment/application/views.ts` · `apps/api/src/contexts/assessment/application/handlers/attempt-handlers.ts` · `apps/learn/src/session/attempt-session.ts` · `packages/contracts/openapi/assessment.yaml`

### DEC-M7-30 — A reopened app reads the device first, and stands the device's clock in for the server's when the server cannot be asked
`boot` reads the stored record before the package and the key, and verifies the package before it creates, starts or shows anything. If the server then cannot be reached — the request fails to
connect, or the server answers 5xx — a record that names its form (the verified paper's) and holds an offset to the server's clock resumes from the device alone. The offset is the server's reading
of its clock minus the device's wall clock, taken at every contact (starting, resuming, and the check the session makes at the local deadline) and kept in the record; the deadline is the one the
record wrote down. A server that answers and refuses (4xx) is not an outage and surfaces as before; a record written before these facts were kept cannot resume offline and says so by failing as it
did. The stand-in is read once, at resume: the timer runs on the monotonic clock from then on. It needs the package as well, and the service worker has that only after a visit it controlled (D67). See ADR-0055 for which way it can be wrong.
→ `apps/learn/src/bootstrap.ts` · `apps/learn/src/session/attempt-session.ts` · `apps/learn/src/session/persistence.ts` · `docs/adr/ADR-0055-a-reopened-app-reads-the-device-first-and-stands-its-clock-in-for-the-servers.md`

### DEC-M7-31 — The one tap is a run scoped to the concept it names, made and started by one action
Tapping a finding, a due concept or an escalation makes a `filtered` practice run whose scope is that concept and starts it, in one action that is two requests (create, then start) under one idempotency
key for the tap. A `targeted` run is Learning's choice of the weakest few concepts and would be about the tapped concept only if it were among them: a finding ranked sixth is not, and a run of the
five weakest is not what its tap said. The finding's own `remediation` still says whether a targeted run would include it. The body of the request is one function in the contracts package, used by the screen and
by the API's end-to-end test, so the tap the test proves is the tap the screen makes. A run is started because one that is created and not started has not begun, and a retry after the create returns the run
it made. Excluding what the learner has seen is the server's default, and a learner who has sat every item of a concept is told that no item matches, in the server's words.
→ `packages/contracts/src/practice-request.ts` · `apps/learn/src/practice/start-practice.ts` · `apps/api/src/platform/composition/assessment-scoring.integration.spec.ts`

### DEC-M7-32 — A report names the score record it is labelled with, and a screen says a paper was re-scored by comparing it with the record that stands
`GET` of a report returns `scoreRecordId`, the record the report is labelled with (D84). The report screen reads the attempt's result as well, which names the record that stands and its generation: a report
labelled with another record is of a replaced score, and one labelled with the record that stands, past the first generation, is the report of a re-score. Nothing is inferred beyond that, and where the standing score
cannot be read the screen says nothing of a re-score. D84 itself stays open: the label can still be the message's and not the record the findings were read from.
→ `apps/api/src/contexts/learning/application/handlers/report-handlers.ts` · `apps/learn/src/report/rescore-label.ts`

### DEC-M7-33 — The home screen names one next action, from the server's answers in the roadmap's order, and asks only until one answers
Escalated first (the review plan's first), then what is due (the plan's most overdue), then the weakest concept (only for a taxonomy the page was told of), then the last sitting's report, then nothing. The sources
are asked in that order and the asking stops at the first that answers. The screen holds no threshold, no count and no score: what is due and what is weakest are the server's, and a concept whose escalation was
resolved is absent because the plan no longer lists it (D85). A report the server does not have is not an error; any other failure is shown as a failure, and never as "nothing to do".
→ `apps/learn/src/home/next-action.ts` · `apps/learn/src/ui/HomeScreen.tsx`


### DEC-M7-34 — A record the server has never heard of is left behind and a clean attempt begins, and the learner is told when something was in it
When the server answers 404 for the attempt a device's record names, `boot` does not throw: the record cannot be reconciled with anything the server holds, so it falls through to the create path exactly as it does for a record of another form or an attempt in a state that cannot be resumed. A learner must be able to sit the paper, and refusing to start would leave them with a page that says a request failed. The test is as narrow as the outage test beside it — 404 only; a refusal (403), a conflict (409) and a failure (5xx, which is an outage) are not this and behave as before. The old record is left in storage, untouched, so nothing is destroyed by the decision. If it held events the server had neither acknowledged nor rejected, the result carries `discarded` (the attempt it named and the count), and the screen says once, above the paper, that earlier answers could not be found on the server. A record with nothing unsent starts fresh with no note. The wording does not mention storage, caches or status codes.
→ `apps/learn/src/bootstrap.ts` · `apps/learn/src/ui/Root.tsx`

### DEC-M7-35 — On a first visit the page puts the package in the service worker's cache itself
The worker caches the package and its key only for a page it controls, and it does not take over the page that installed it: it has no `skipWaiting` and no `clients.claim`, so that a new shell is never swapped under an attempt that is open. A first visit therefore loaded its package straight from the network and kept nothing, and a tab reopened during an outage had no paper to verify (D67). Three ways to close that were weighed. The worker claiming the page is the smallest change and breaks the invariant above; it is rejected. The worker fetching the package when it installs puts the work where the knowledge is not — it does not know which form's package to fetch, nor carry the learner's credentials — and caches a signed paper the learner may never sit; it is rejected. The page knows its form and holds the credentials, so after it registers the worker it asks for the package and the key once more and writes the answers into the worker's cache under the keys the worker reads. The page does not wait for a controller: without a claim a page that installed the worker is never controlled, so its own request would not pass through the worker whenever it was made, and the write is the page's. It does nothing when a worker already controlled the page at load, does not block rendering, does not touch what the learner sees, and swallows any failure. Verification is unchanged: the app verifies the package every time it opens one, from the cache as from the network; nothing here trusts a cached package.
→ `apps/learn/src/sw/warm-package.ts` · `apps/learn/src/main.tsx` · `apps/learn/public/sw.js`

### DEC-M7-36 — The ingestion edge admits or quarantines, and the sink is a port the real Parquet writer will implement later
`AnalyticsEdge` is the one place an event is admitted: a complete valid envelope (the shared contract, every field of EVENT-TAXONOMY §1 but `received_at`, which the edge stamps), a name in §3, and no personal data
in any field. A refusal is quarantined with its reason and counted, and told to an alert hook as it happens; what is kept is the path and the kind of what was found, never the value. A repeated `event_id` is a
duplicate and is not written again. The destination is a port because §1 rule 2 asks for date-partitioned Parquet in object storage and there is none at M7: the implementation writes newline-delimited JSON into a
directory per day, and the Parquet writer is a second implementation behind the same port (D90). Conformance is measured at the edge, before the sink, so it does not move when the sink does. The catalog the edge
admits is the contract's list of names, held equal to the document's §3 by a test that parses the document.
→ `apps/api/src/platform/analytics/edge.ts` · `packages/contracts/src/analytics.ts` · `apps/api/src/fitness/event-catalog.spec.ts`

### DEC-M7-37 — The learner app's events buffer and upload in a channel of their own, not through the response log
EVENT-TAXONOMY §1 rule 5 has offline events upload with the response log. The response log is the attempt engine's, with a closed vocabulary of response events (select, change, clear, visit, leave, flag, unflag,
skip), validated by schema on both ends, and the screens that emit M7's events (the report, the home screen) are outside an attempt. Putting analytics in that channel would widen the engine's vocabulary with
events that are not responses, in the one place an error costs a learner an answer. So the emitter keeps the same pattern in a channel of its own: written to the device before it is sent, removed only when the edge has
answered for it, retried when the network is back, bounded, and unable to throw into a screen. It reads and writes one storage key and nothing the attempt keeps. `occurred_at` is the device clock moved by the offset
to the server's clock the last contact took, which is §1's "offset-corrected".
→ `apps/learn/src/analytics/emitter.ts` · `apps/learn/src/api/analytics-api.ts`

### DEC-M7-38 — Conformance is measured over what M7 owns, in two numbers, and a server event is derived from the fact where the fact is made
Reporting against the 79 events of the catalog would measure the milestones that have not happened. The Owner column of the taxonomy names, for each event, the milestone whose surface can know the fact, and M7 is
held to the fourteen that are its own. Two numbers are reported together: envelope conformance (of the events a run of the suites emitted, the fraction the edge admits, replayed from a log of the run so the
denominator is not a count of emitters) and catalog coverage (of the fourteen, how many have an emitter wired and proved at its call site). A server event is derived in the relay's consumer from what the recorder
reports it did (`mastery.gain_verified` from the gain it verified), with an id drawn from the transition so a redelivery is not counted twice, rather than from a second mechanism beside the outbox; the cost is that it
is emitted after the commit and so is at-most-once (D92). A server has no device and no network, so its envelope carries no class of either: the envelope is two shapes, a device's (both classes required) and a server's or a worker's (neither allowed), and §1 of the taxonomy says so. *(Amended: the first version wrote nominal `high` and `wifi`, which were false.)*
→ `docs/EVENT-CONFORMANCE.md` · `apps/api/src/fitness/event-conformance.ts` · `apps/api/src/platform/analytics/server-emitter.ts`

### DEC-M8-1 — A request is authenticated before its controller, and the resolver every context takes reads the answer
`PrincipalResolver.resolve(headers)` is declared in each context's `api/` layer and is synchronous; a session lives in a table. Rather than change the port in six places, a middleware authenticates the request's bearer token
against the session table before any controller and records the answer against the request's own `headers` object, in a `WeakMap`. The resolver is a lookup in that map. Headers no request passed through (a copy, a hand-made
object, a call outside a request) have no entry and are refused with the same `null` and the same one log record, so the failure mode of a miswired call site is a 401, not an open door. A database that cannot be reached fails
closed in the same way. A test that supplies its own `principals` replaces the resolver and installs no middleware.
→ `apps/api/src/contexts/identity/infrastructure/session-principals.ts` · `apps/api/src/platform/composition/app-factory.ts`

### DEC-M8-2 — Registration, recovery and login give a stranger nothing about who is registered, in the body or in the time
Registration and recovery answer `accepted` whether or not the address is known (a known address gets a message saying so; an unknown one to recovery gets nothing). A failed login answers one status and one body whatever failed.
Each path also does the same work: a login for an unknown address verifies against a decoy credential made once at start-up, a registration for a known address still hashes the password it was given, a recovery for an unknown address
still draws and hashes a token. One limit is accepted and registered: a known account still on older parameters costs less than the decoy, which is made under today's (D95).
→ `apps/api/src/contexts/identity/application/handlers/credential-handlers.ts`

### DEC-M8-3 — A request is counted against its source and its subject before anything costly happens, and a held address is held for at most the longest window of its policy
The authentication routes count every request twice, against where it came from and against whom it is about (an address, or the signed-in user), both counters taken whatever the first said, before the handler runs: a limited request has made no
lookup of an address and no derive, so it cannot tell a known address from an unknown one (DEC-M8-2). The subject is the text the caller sent, trimmed, lower-cased and hashed. Repeated failure is not met with a lockout that grows: a held
address is held until the end of the longest window of its policy (fifteen minutes at login) and no longer, because a lockout that escalates lets anyone who knows an address keep its owner out for as long as they like. What is given up is
that a patient attacker is slowed to 30 guesses a quarter-hour at one address, not stopped. A per-address lockout with unlock by mail is the stronger answer and a product decision.
→ `apps/api/src/contexts/identity/api/admission.ts`

### DEC-M8-4 — A password is checked against a bundled list, before anything else is read, and when the check cannot be made the password is accepted and the lapse is recorded
Every path that sets a password (registering, changing, resetting) asks one object, `PasswordScreen`, which applies the length rules and then looks the password up in the hasher's own normal form (NFKC, `normalisePassword`, one function
used by both). The source is a short list that ships with the code (D100): it costs nothing per request, needs no network on paths that must not block, and has no outage. The Pwned Passwords range service is the stronger source and sits behind
the same port. When a source cannot answer, the password is accepted and one record (`BREACH_CHECK_UNAVAILABLE`, with whether the source said so or threw) is written, because refusing would let a third party's outage stop sign-ups and, worse,
password recovery; the cost is protection lapsing for as long as the outage lasts, and the record is how an operator sees it. The check reads only the password, before any address or code is looked up, so a refusal is the same for a known and an
unknown address and costs no derive (DEC-M8-2).
→ `apps/api/src/contexts/identity/application/password-screen.ts`

### DEC-M8-5 — A role given or taken away is in force at the person's next request, on the session they already have
A session does not carry roles. `SessionAuthenticator` reads the user row on every request and builds the principal from the roles it holds then, so there is nothing to expire and nothing to invalidate: a revoked `admin` acts as one for no longer
than the request in flight when the role was removed, and a role given is there on the next call without a new login. The alternatives were roles frozen into the session until it expires (a revoked administrator keeps their reach for up to thirty
days) and revoking the person's sessions on every role change (a student made an author is logged out for it). Neither is needed, because the lookup that authenticates the session is already per request and already reads the row; the cost is none
beyond Track A's. A cache between request and row would change this, and the spec that changes roles under a standing session is what would fail.
→ `apps/api/src/contexts/identity/application/session-authenticator.ts`

### DEC-M8-6 — The first administrator is made by a command that needs the database, and nobody changes their own roles
By definition no administrator exists to make the first. Three ways were defensible and one was chosen. A seeded migration carries a name into every environment, including ones nobody meant to have an administrator. A hand-written UPDATE is
unaudited and leaves no record of who did it. The chosen one is `bootstrap-admin <email>`, run by someone who can reach the database: it makes a registered person with a verified address an `admin` if, and only if, no enabled administrator exists, in one
transaction serialised against a second caller, and writes an audit row naming the system as the actor. It refuses on a second run. After that, roles are assigned by administrators through the routes, and an administrator cannot change their own roles
(docs/SECURITY-ARCHITECTURE.md §4), so one stolen session cannot widen itself and a second administrator is what an administrator's own change needs. It is open again only when every administrator is disabled, because then nobody can administer.
→ `apps/api/src/bootstrap-admin.ts`

### DEC-M8-7 — A store that makes an audited change writes the audit row, on the same connection, in the same transaction
The shape follows M3-32 (the repositories take the events with the aggregate): a store method that changes something audited takes the record to write, or, where the person is only known inside the transaction (a reset by code, a verification
by code, a role change by address), a function from their id to it, and writes it after the change on the transaction's own client. A handler cannot make the change and forget the row, and a failure of either takes both back. The recorder is handed the
client and never a pool, and identity is always given the database's recorder, because one a test substituted for the other contexts would not be in the transaction. Eight writes had the hole and all are fixed; what is not audited (a login,
rotating or ending one session, rewriting a hash) says nothing a session row does not.
→ `apps/api/src/contexts/identity/infrastructure/postgres-stores.ts`

### DEC-M8-8 — The learner's screen does not wait for the disk, and nothing is sent until the commit that holds it has landed
The response log is in IndexedDB and each commit is one transaction opened with strict durability, resolved when it completes. The screen takes the answer at once; a writer keeps one commit in flight and puts everything that changed meanwhile in the
next, so the cost of a tap does not grow with a slow disk or a long attempt. An event is handed on to be sent only when its commit has resolved: sent first, a kill before the commit would leave the server holding an event the device had forgotten, and the device
would number its next event after the last it remembered, two events under one sequence number. If a commit fails the answer is kept in the engine, the screen says this device is not keeping the log and to keep the page open, and the events are sent as they
are given, because holding them back for a disk that is not answering would lose them. A submission waits for answers to reach the disk for up to five seconds of the monotonic clock and then goes without waiting.
→ `apps/learn/src/session/record-writer.ts`

### DEC-M8-9 — The learner profile is Learning's, keyed on the identity user id, and partial from the start
The profile exists to constrain and steer practice and recommendations, which are Learning's. Identity owns credentials, sessions and roles and does not grow a product profile; an eighth context for one aggregate is overbuilding. One profile per user, no foreign key into identity's tables. It references
Curriculum's exam profile version and taxonomy version and records the versions it was built against; it copies neither. Every field may be absent, and where a learner was is derived from the fields rather than stored as a step marker, so it cannot disagree with them.
→ `apps/api/src/contexts/learning/domain/learner-profile.ts`

### DEC-M8-10 — A scope belongs to the taxonomy version it was declared against, and a scope that cannot be used filters nothing
After a taxonomy version is published a stored scope is reported as needing review and treated as no filter: it is not carried across by guesswork and not deleted. Editing the scope re-resolves the exam, refreshes the versions on the profile and declares against the current one. If the scope cannot be read,
practice proceeds unfiltered. Scope narrows practice and recommendation reads only; a fitness rule fails any Assessment file outside the five that carry it to practice, and a spec shows a mock delivered whole beside a scope source that would exclude most of it.
→ `apps/api/src/fitness/scope-rules.ts`

### DEC-M8-11 — Onboarding never blocks, and asks for no payment
Every step can be skipped and the skip is reversible; no route a learner uses afterwards asks for an exam, a class or a scope. No step of onboarding asks for payment, and a plan is offered from the product after it. Every step is limited through the admission Learning holds, with limits in configuration.
→ `apps/api/src/contexts/learning/api/learning.controller.ts`

### DEC-M8-12 — What a learner has said in onboarding and the server has not heard is kept on the device, in the response log's database
A step is written to the device first and sent second; it is removed when the server has acknowledged exactly that, and not before. The store is a second object store (`drafts`) in the database the response log uses, added by an upgrade that leaves the log as it was, with the same strict durability, not `localStorage` (D107 is why: it is committed some seconds after a write, and a learner on a bad connection is the one who needs the draft to survive). The draft is a `ProfileChange`, the body of the request, and no step marker; which step is next is worked out from the server's profile with the draft laid over it. A refusal from the server that is not "slow down" drops the draft and tells the learner, because it would otherwise be sent for ever.
→ `apps/learn/src/onboarding/draft.ts`

### DEC-M8-13 — A practice run's questions are a signed package of its own, served by the mechanism a form's is, and private to the run's owner
A plain JSON route would have bypassed the signature, the service worker's cache and the key-free scan, and left an offline run a second delivery runtime. The package has the same canonical bytes, key and discipline; its route is
`GET /v1/assessment/practice-attempts/{attemptId}/package`, outside `/attempts` so the worker keeps the last copy. It is built from the run's slots, and another learner's run is a 404 with no bytes, because the bytes are the attempt's and not a form's. A run that
grows is a changed package with a changed digest, and the route revalidates every time. Reading it writes nothing: a delivery is counted when a practice slot is appended, never when its package is read. It carries no marks.
→ `apps/api/src/contexts/assessment/application/handlers/package-handler.ts`

### DEC-M8-14 — A form-free submission is its own event, scored by its own consumer, and a slot is worth what the pinned profile pays per item
`PracticeAttemptSubmitted` names no form and no section; `AttemptSubmitted` keeps its required form and `schemaVersion: 1`, so a consumer written for papers cannot receive a run and dereference a null. Scoring read the form for the slots and for what each is worth; a run holds
its slots and has no marks of its own, so a slot is worth the marks per item every section of the pinned profile pays when they agree, and where they differ the delivery fails loudly rather than score a zero. A run is one section of ordinal 1 that stands for nothing in the profile, and the profile's best-of is not applied to it.
→ `apps/api/src/contexts/assessment/application/consumers/practice-scoring-consumer.ts`

### DEC-M8-15 — A practice run is sat on the paper's screen and session, untimed
The session, the response log's writer and the send-after-commit ordering are used as they are. A run has no deadline, so the session takes `null`, shows no clock and is never submitted by the passing of time; it is recognised as untimed by having no duration, so a
timed attempt the server reports no deadline for is still resumed against the record's. A run can be put down and picked up, which a paper cannot.
→ `apps/learn/src/bootstrap.ts`

### DEC-M8-16 — Curriculum names concepts through the seam it offers Learning, in a bounded batch
`curriculumForLearning` carries `nameConcepts`: identities in one published taxonomy version to their names and the names above them, outermost first, read by walking up the version's own hierarchy. All or nothing, the system's alone, naming what it cannot resolve. Its bound is stated once on the seam
(`batchBound`), the query refuses one identifier more, and the adapter pages at it (DEC-M7-28), so Learning holds no number and an unbounded id list never reaches a query. Learning's port speaks in Learning's shapes and the one place that names both contexts stays `platform/composition/learning-curriculum.ts`.
→ `apps/api/src/contexts/curriculum/application/queries/learner-queries.ts` · `apps/api/src/platform/composition/learning-curriculum.ts`

### DEC-M8-17 — The concept map is a read at the instant of the call, and a standing that is not sure of itself has no state to read
The map is served as a union: `asserted` (a state and a confidence) or `tentative` (only what a few answers lean towards, with no state field), so a screen cannot render a low-confidence state as a fact by ignoring a flag. Decay is applied by `readConceptMap` at the call. The declared scope marks the map and never filters it (ADR-0062). The answers behind a state are their own route, paged,
and the map carries only their count. Nothing here derives a state.
→ `apps/api/src/contexts/learning/application/handlers/concept-map-handlers.ts`

### DEC-M8-18 — A screen takes the exam from the learner's profile and a topic's name from the server, and the address carries neither
`?profile=` and `?taxonomy=` are removed with the label built from an identifier; the screens read the exam profile version and the taxonomy version from the profile, say to choose an exam when there is none, and name a topic whose name could not be read "This topic". The vocabulary rule is held by a source scan and by the rendered screens, because each sees what the other cannot.
→ `apps/learn/src/home/exam-pins.ts` · `apps/learn/src/names/topic-names.ts` · `apps/api/src/fitness/vocabulary-rules.ts`

### DEC-M8-19 — The diagnostic is the `breadth` strategy, and the app, not the server, decides who is offered it
`breadth` is a fourth selection strategy and its order lives in `selectPracticeItems`, which already decides eligibility: one function, so what a diagnostic may be given and what any run may be given cannot part. The server knows a strategy and nothing called a diagnostic, and makes its runs by the one practice-run route. The alternative was a server rule that a learner's first run is a diagnostic; it
would have put a product decision beside the data that cannot see the learner's declared scope and the map together, and a learner who had answered a mock would have been refused the choice. So `chooseNextAction` decides: a declared scope and no answer on the map of the exam's syllabus. The length is ten (`practice/start-practice.ts`, with the reason). FR-STU-03's other rules need no new machinery: results are provisional because evidence accumulates, an abandoned run gives a partial map only
when it is finished (D116), and nothing gates it.
→ `apps/api/src/contexts/assessment/domain/practice-selection.ts` · `apps/learn/src/home/next-action.ts`

### DEC-M8-20 — A verdict is asked for only about an answer the server has, and adding questions reopens the run
The verdict route reads the answer the server holds, so asking before an answer is sent would be answered "unattempted", which is the wrong word for an answer that was given. The screen asks once nothing is waiting to be sent, and until then says the answer is saved on the device. A verdict that cannot be had (no connection, or six seconds without an answer)
is never replaced by a guess: the screen says the answer is saved and will be marked. Adding questions asks the server and then opens the run again by address, because the package changes and must be fetched and verified as the first was; patching the open session with new slots would have been a second way to load a run.
→ `apps/learn/src/ui/PracticeScreen.tsx` · `apps/learn/src/ui/LearnApp.tsx`

### DEC-M8-21 — A completed run is said by the server once it is scored; an answered item is said by the device when it is told the outcome
`practice.session_completed` needs accuracy and the span from the run's start to its submission, which the server has when the run is scored and the device does not; it is emitted by the consumer that scores a run, with the run as its fact so a redelivery or a re-score says it once. `practice.item_answered` needs the outcome, which only the server gives; it is emitted when the learner is told, so a run sat offline emits none for those answers rather than
invent an outcome. `remediation.set_completed` is not emitted: a run is not stored with its purpose (D112). Analytics carry identifiers by design; the vocabulary rule is about what is rendered, and none of these envelopes is shown to anyone.
→ `apps/api/src/contexts/assessment/application/consumers/practice-scoring-consumer.ts` · `apps/learn/src/practice/verdict-events.ts`

### DEC-M8-22 — A run left alone is submitted for the learner by the sweep, after forty-eight hours without a word from it
Evidence is made when a submitted run is scored, a run has no deadline, and nothing submitted one, so what a learner answered and left was in the response log and in no map (D116). The sweep that submits a mock whose deadline passed now also submits a practice run whose last activity is older than forty-eight hours, by the path a learner's own finishing takes. The alternative, scoring an unsubmitted run, would have been a second scoring path and a second truth about what a finished run is; the submission path is the only one that writes a score record, evidence and the events, and it is proved.
The cutoff is inactivity since the server last heard from the run, not age: a long run sat slowly is active throughout. It is two days and not one because a learner who sits a run in the evening and finishes it the next evening is at twenty-four hours on a good day. The submission's reason is `expiry`, and the event is the practice one, so a run reaches the consumer for runs and a mock the consumer for papers, in one sweep. **One event is said for a run, by how it ended:** `practice.session_completed` for a run the learner finished, `practice.session_abandoned` for one the sweep finished for them (their duration is to the last word from the run, not to the sweep). Saying both would make a completion rate count a run nobody finished.
→ `apps/api/src/contexts/assessment/application/handlers/expiry-handler.ts` · `apps/api/src/contexts/assessment/application/consumers/practice-scoring-consumer.ts`

### DEC-M8-23 — M8's first criterion is reworded to a first named recommendation, and the two ways to keep the old wording are rejected
D-002's rule for an asserted standing is eight responses on a topic, and two sessions for a strong one; a ten-question breadth-first diagnostic leaves two or three answers on a topic. The criterion is changed and not the bar. **Rejected: a lower confidence rule for a first baseline.** A second standard of confidence beside D-002's is a number that reports on a smaller sample and is read as the same fact, which is the defect this repository gates against (a proxy that reads as the thing). **Rejected: a diagnostic concentrated on a few topics** so that each has eight answers. It contradicts FR-STU-03 rule 1 (breadth), would tell a learner nothing of the rest of what they have studied, and still fails the two-session rule for a strong standing. What the criterion now asks for is what a first sitting can give, a recommendation said "so far", and the home screen says exactly that (D117).
→ `docs/M8-ACCEPTANCE.md` · `apps/learn/src/ui/HomeScreen.tsx`

### DEC-M8-24 — The stack runs a bundle, in development mode, without the services nothing uses, and its upgrade is to Tier 1
The API image holds a bundle (esbuild, `apps/api/scripts/build.mjs`) and no dependencies: the workspace packages export TypeScript source and the application otherwise runs under `vite-node`, a development dependency, so "production dependencies only" has no other meaning. The stack runs with `NODE_ENV=development` because a production process has no mail provider (a decision not yet taken) and refuses to send, so nobody could register (D119); development writes each message to a file the journey reads. `ai-fixture` is removed (nothing calls an AI provider on the beta path), and `valkey` and `minio` are moved to a `parity` profile (the application uses neither, and `up --wait` would otherwise wait on them). A migrator
(`apps/api/src/migrate.ts`) records what it applied and takes a lock, because the tests' helper applies every file to an empty database and keeps no record. The nginx in front of the learner app and Studio proxies `/v1/` and does not compress, so a signed package's bytes, media type and ETag arrive as sent. ADR-0013's upgrade for an artifact that now runs is to Tier 1, executed on the CI runner (ADR-0023); its Tier 3 is "unverifiable here".
→ `infra/compose/docker-compose.yml` · `apps/api/Dockerfile` · `apps/learn/nginx.conf`

### DEC-M8-25 — A message that did not go does not change what a stranger is told, and asking again is the way to a message
Registration, recovery and the notice to a known address answer `accepted` whether or not the address is known. If a failed send turned that into an error, the answer would depend on whether an account existed (a send happens for a known address and not for an unknown one), which is an oracle for registered addresses. So on those three paths a failed send is reported as one warning (`MAIL_SEND_FAILED`, with the purpose and the correlation id and no address, code or body) and swallowed, and the answer is the same. The account, or the code, is already stored. The person's way to a message is the resend route: the learner app signs the person in with the password they just chose and offers "send it again", which asks `POST /v1/identity/email/verification`, and that route, being the signed-in person's own, does say when the provider would not take the message (503, `MAIL_UNAVAILABLE`). **No retry queue.** A queue holds a secret in storage until it is sent, adds a worker and a failure mode of its own, and would retry a message the person has already asked for again. **A limit.** A registration whose send failed leaves no sign to the stranger, so a person who waits and does not ask again waits for nothing; the screen says what to do if the message has not come. **Not decided here:** a public resend by address, which needs its own enumeration and abuse review. The SES call times out at 8 s so a provider that does not answer cannot hold a registration open longer than that.
→ `apps/api/src/contexts/identity/application/handlers/credential-handlers.ts` · `apps/api/src/contexts/identity/infrastructure/ses-mail.ts`

### DEC-M8-26 — A browser's session is a cookie with an echoed second cookie, and a client with a bearer header is unchanged
The learner app's session moves from a token it held to an `HttpOnly`, `Secure`, `SameSite=Lax` cookie, so a script in the page cannot take it. Because a cookie is sent without being asked, a request authenticated by one is checked: an unsafe request must carry the learner app's `Origin` (when it has one) and the second cookie's value in `X-CSRF-Token`; the second cookie is a SHA-256 of the session token, which another site can neither read nor compute. The routes that act as nobody are held to the origin only. A request with an `Authorization` header is not checked, because nothing a browser sends by itself is one. **Rejected: the token in memory only.** No CSRF defence is needed, but a reload signs the person out, in the middle of a paper if that is where they are; kept as the fallback if the cookie could not be done well. **Rejected: an HMAC'd CSRF token under a server key**, which adds a key and a rotation for nothing the hash of the session token does not give. **Limit:** a script running in the app's own page can still send the header; the cookie stops it taking the session, not using it while the page is open. The origin allowed is `PUBLIC_URL`; absent, the request's own scheme and host, which is right for a development server and weaker behind a proxy that rewrites `Host`.
→ `apps/api/src/contexts/identity/api/session-cookies.ts` · `apps/learn/src/main.tsx` · `docs/adr/ADR-0065-a-browsers-session-is-a-cookie-script-cannot-read-and-a-stranger-can-reach-the-product.md`

### DEC-M8-27 — SES is chosen by its settings and not by `NODE_ENV`, because a production process does not start
The brief chose SES for production and kept the refusing adapter as production's default. A production process cannot start: the only media store refuses `NODE_ENV=production` as a boot failure (D32), so no process that could use SES in that mode exists. `defaultMail` therefore sends through SES whenever the four settings are present, in development as in production, and never under test. The four are all-or-nothing and each has to be set by a person (`loadConfig` refuses the half), which is what keeps this from being something a laptop does by accident; without them development writes files and production refuses every send, as before. **Cost:** the process that serves people is a `development` process (more verbose logs, a stack in a log line; nothing in a response), until the media store allows production (D124). **Rejected: lifting D32's guard here.** It exists so that the filesystem store cannot quietly become the production configuration, and loosening it is a decision about media and not about mail.
→ `apps/api/src/contexts/identity/public/composition.ts` · `apps/api/src/platform/persistence/filesystem-media-store.ts`

### DEC-M8-28 — A session ended by the device limit is counted, not named, and its old device is told by a route that answers 200
The login answer says how many sessions it ended (`sessionsEnded`), and does not say which. Naming one invites a screen that lists devices, and the server has nothing to call a device by (a session has no name, address or agent kept); a count is all the sentence "signed in on another device" needs. The device that held the ended session finds out from `GET /v1/identity/session`, which says `signedIn: false, endedBy: 'another_sign_in'` for a token whose session was ended for the limit (`revoked_reason = 'device_limit'`, already recorded) and `endedBy: null` for every other end, for an unknown token and for no token. **Rejected: a distinct 401 body on every route.** Every context answers its own 401 and none knows why a session ended; the reason would have to be threaded through each. **Rejected: reading the reason from the sign-in screen's own call.** A page asking "am I signed in" on every load should not be a stream of 401s in a console, and the answer should not depend on which context's route was asked. The route replaces the learner app's use of the profile as its probe, which also takes it out from under the profile's rate limit. **Limit:** a stale cookie keeps saying so until the person signs in; clearing it on the first answer would make the sentence vanish on a reload.
→ `apps/api/src/contexts/identity/application/handlers/session-handlers.ts` · `apps/learn/src/ui/AuthScreens.tsx`

### DEC-M8-29 — The first audit's findings are fixed by overrides in the root `package.json`, with the runner left at 3, and the job fails at high
The first run found 52 advisories (3 critical, 21 high). The fixes were version overrides to the patched release (`proxy-addr`, `tinypool`, `body-parser`, `brace-expansion`, `fast-uri`, `js-yaml`, `multer`, `nanoid`, `source-map-js`, `vite`, `zod`, `qs`), one added `vite` dev dependency in `content-renderer` (it had been resolving `vite` 8 as a peer), and `vite-node` pinned to `vite` 7. Every suite passed after, including under `tinypool` 2, which `vitest` 3 does not declare support for. **Rejected: upgrading `vitest` to 5.** It clears the last five moderates, and it changes the mocking API in every package's specs; D126 carries it. **Rejected: failing at moderate.** Five findings in dev tooling would make the job red for a change that is a runner upgrade, and a gate that is red by default is read as noise. **Rejected: an allowlist of accepted advisories.** Nothing is suppressed: what is below the level is printed as a warning on every run. A level of `critical` or `moderate` is one environment variable (`AUDIT_LEVEL`). **Limit:** an override outlives the reason for it; the lockfile is what resolves, and a package that later needs an older version will fail its own install, not quietly use a vulnerable one.
→ `package.json` · `tools/security/scan.mjs`

### DEC-M8-30 — Metrics are a small registry and a text page, not an SDK or a client library, and the page is kept off the proxies by a rule
The API counts and times what an operator and a load run ask about, and publishes it at `GET /metrics` in the plain text exposition format (`platform/observability/metrics.ts`, `api-metrics.ts`): requests and a latency histogram by route *template* and status class, the outbox depth and the age of its oldest message, the relay's lag, the pool by state, refusals by tier, and resident memory. A label is only ever a name the code chose, never a value a request supplied. The page is unauthenticated, published on the loopback address (D123), and the two nginx proxies pass `/v1/` and nothing else; `proxy-rules.ts` fails the `fitness` job on a `proxy_pass` anywhere else, on a regular-expression or exact location that proxies, and on a rewrite or return in a proxying location, so a new route is refused by default. **Rejected: the OpenTelemetry SDK** (D31 gives the reasons). **Rejected: a metrics client library.** About 130 lines do what is used, and a library is a dependency the `security` job would gate; the page's format is the contract and is tested as text. **Rejected: authenticating `/metrics`.** A scraper on the host needs a credential it would have to be given, and the page is already unreachable from outside; DEPLOYMENT.md says to put authentication in front of it if the port is ever put on a network a scraper reads. **Rejected: counting by raw path.** A series per identifier puts a person in a metric and grows without bound; an unmatched request is one label, `unmatched`. **Limit:** the histogram's quantiles are read by the scraper from fixed buckets, so a quantile between two bounds is an interpolation; the bounds put the NFR targets (200 ms, 300 ms, 500 ms, 1.5 s, 2 s, 3 s) on a boundary.
→ `apps/api/src/platform/observability/api-metrics.ts` · `apps/api/src/fitness/proxy-rules.ts`

### DEC-M8-31 — The completion rate's two events are said by the server, one from a consumer of the outbox and one at the start, and each says only what the server knows
`mock.attempt_submitted` is said by a consumer of its own on the outbox's `AttemptSubmitted`, beside the one that scores, so the fact that was committed with the submission is not lost to a crash after it, a score that fails does not keep it out of the completion rate, and a delivery that comes twice says it once (the event's id derives from the attempt). `mock.attempt_started` is said by the start handler directly after the save, because the start has no outbox event. **Rejected: saying the start from a new outbox event.** It would add an event type, a change to the relay's declared set and a consumer for a fact analytics alone reads, to close a window of one process dying between the commit and the emit; the cost of the window is an undercount of starts, stated in D91. **Rejected: the device saying both.** A device that never reached the server cannot say a start the server never heard, and a completion rate computed from events that can be lost with a closed tab counts the learners who did not close it. **Rejected: guessing the fields the server does not know.** `is_offline` is `false` because a start only exists once the server has heard it; `sync_lag_ms` is the server's own measure (the last response received to the submission) and not the device's. The count of answered, unanswered and flagged is the log's projection, the one scoring reads, so the event and the score cannot disagree about an answer.
→ `apps/api/src/contexts/assessment/application/consumers/mock-attempt-events-consumer.ts` · `apps/api/src/contexts/assessment/application/mock-events.ts`

### DEC-M8-32 — The load is derived from the beta's own numbers, run as a script, with the source tiers of three limits raised and the subject tiers kept, and a breach fails unless it is registered
`tools/load/load.mjs` derives its rates in `model.mjs` from NFR §1.1's bursts for 200 students, multiplied by 3 (SCA-01), prints the arithmetic, and plays those rates for a short run; it measures each operation's p95 against the NFR table's target and fails on a breach, a failed operation or a stream with nothing in it. A breach is not suppressed: one named in the script's `KNOWN` map, with the debt that carries it, is reported and does not fail, and a named one that no longer happens says it has healed. **The limiter:** the run is one source standing in for two hundred, so the *source* tiers of login, registration and the profile routes are raised for it (the Compose file passes them through, blank by default) and the *subject* tiers, which stop one address being hammered, are left. That makes the run measure something a real beta would not reach at the source tier, and the script and every report say so. **Rejected: a load tool (k6, autocannon).** A dependency the `security` job would gate, for what fetch and a timer do; and the tool would share the two cores all the same. **Rejected: a vitest spec.** The API's projects run one file at a time in one fork, the opposite of a generator. **Rejected: running inside the configured allowance.** The register limit of 300 an hour from one source would refuse most of 600 learners, and the figure would be the limiter's. **Rejected: raising every limit without saying.** **Rejected: simulating a 75-item form submission** on a stack that cannot serve one, and reporting it as PER-10; it is blocked, with what it needs. **Rejected: playing the beta's windows (up to 30 minutes) whole.** The run samples them at the derived rate, which is the harsher reading of a window and the only one that fits a job. The stampede (every student at once) has no target and is reported, failing only on an answer that is neither a sign-in nor the busy refusal, or an unready server afterwards.
→ `tools/load/model.mjs` · `tools/load/load.mjs` · `infra/compose/boot.mjs`

### DEC-M8-33 — The soak's thresholds are drifts with numbers, judged from the API's own metrics, and the run says what size of leak it could see
Four things are watched, each with a threshold and a non-zero exit: resident memory (the last quarter's median no more than 30% above the second's, the first quarter being warm-up), the pool (never above its cap of 10, and not higher in the last quarter than the second; **both withdrawn by DEC-M8-37**), the outbox (no message older than 10 s at any sample, and none waiting 30 s after the load stops) and the relay (never more than 5 s without a drain **while a message older than 2 s waits**: the first soak on the CI runner saw 14.9 s between drains with the oldest message never older than 1.8 s, because a drain keeps claiming rounds for as long as there is something to claim, so a long drain that delivers is not a stall, and a relay stuck in one is caught by the age of the oldest message; **the relay rule is withdrawn by DEC-M8-36**, the rest stands). They are read from `GET /metrics` every two seconds. **Rejected: a report of the trend with no threshold.** This repository does not ship those. **Rejected: reading the database's connection count.** The API is the pool's only client, and its own gauge is the count; a host with another client should read the database. The header prints the arithmetic of what leak the run could see; a three-minute soak finds a leak of tens of kilobytes a request and cannot find one that needs a day.
→ `tools/load/model.mjs`

### DEC-M8-34 — The load gate depends on the runner's budgets, and the NFR comparison is reported
The gate asked two questions with one number: does this meet NFR §6, which a two-vCPU runner that also runs the generator cannot answer, and has it got slower than it was, which can be answered. One CI run in four failed on the first because sign-in, the stream at two-thirds of its target and bound by the CPU the generator competes for, is noisy. The exit code now depends on a budget for each stream (`BUDGETS` in `tools/load/model.mjs`: at least twice the worst p95 the track's runs produced, with the observed range written beside them), gated only with at least 100 successful samples, and any failed operation fails at any size; the NFR target is a column in the output and a figure in `docs/M8-ACCEPTANCE.md`. **Rejected: a retry of the measured phase that fails only when both fail.** It halves the gate's sensitivity to quiet a log, and writes "re-run until green" into the repository as a feature. **Rejected: a margin on the NFR targets.** The NFR is a statement about production; widening it to fit a runner makes it mean less everywhere it is cited. **Limit:** a budget is twice what was seen on a handful of runs, so it catches a doubling and not a 50% regression; and the budgets move with the runner's image.
→ `tools/load/model.mjs`


### DEC-M8-35 — The learner routes have limits written from what an operation costs and what a learner does, in the same two tiers as sign-in
Until now only sign-in, registration, recovery and the profile were limited; the concept map, a topic's answers, the review plan, bookmarks and error entries, the practice and form packages, creating, starting and submitting a run, and the answers a run sends were not. The answers a run sends were the only unlimited write. Three allowances, each `source=` (where a request comes from, for a classroom behind one address) and `subject=` (the learner), counted under a name of its own so one cannot spend another's: `RATE_LIMIT_LEARNING` (every route of Learning that is not the profile) is `source=1800/1m,60000/1h;subject=60/1m,600/1h`; `RATE_LIMIT_EVENTS` (the answers a run sends) is `source=1000/1m,30000/1h;subject=60/1m,1200/1h`; `RATE_LIMIT_ATTEMPTS` (the other learner routes of a run: forms' package, create, start, practice package, feedback, solution, result, submission) is `source=1800/1m,60000/1h;subject=60/1m,600/1h`. **Cost (measured, run 41939959319 at 3x, p50 / p95):** the answers sent 23 / 38 ms, a package 29 / 46 ms, the concept map 24 / 39 ms, a submission 6 / 10 ms. **A learner:** the app sends the answers at most once a second while a run is open (its pump ticks at 1 s), so 60 a minute is the app's own ceiling, never exceeded by a real learner, who answers a question every 20 to 120 seconds and sends about 3 batches a minute (a three-hour mock of 180 answers is about 400 requests, 130 an hour; a practice hour at 30 s a question is about 240); 1,200 an hour is five times that. The reads: opening home is about 5 reads and browsing about 6 a minute, so 60 a minute is ten times that; 600 an hour is a person reading for an hour and a half without stopping. **A classroom:** 100 learners behind one address at 3 batches a minute is 300 a minute, so the events source tier of 1,000 is 3.3 times that, and the reads' and attempts' 1,800 are three times 100 learners at 6 a minute. **The same classroom for an hour (M8 Track N, a correction):** the hourly source tiers were never checked against it, and two did not hold. The classroom's hour is 100 x 6 x 60 = 36,000 reads, 36,000 for the other learner routes of a run, and 100 x 3 x 60 = 18,000 batches of answers. `RATE_LIMIT_LEARNING` was `20000/1h`, 333 a minute averaged against the 600 a minute this entry calls normal, so a class at that pace spent its hour's allowance in 33 minutes; `RATE_LIMIT_ATTEMPTS` was `30000/1h`, 500 a minute, spent in 50; `RATE_LIMIT_EVENTS` is `30000/1h` against 300 a minute, about 100 minutes, and holds, so it is left. Both short ones are now `60000/1h` (1,000 a minute, 1.7 times the classroom's 36,000, and well under the 108,000 an hour that `1800/1m` allows, so it still constrains a caller that paces itself under the burst tier). The windows are fixed and aligned to the clock, so the refusal ran to the top of the hour and let every learner behind that address back in at the same instant. The cause was a discount applied to the wrong thing: the subject tier's hour (`600/1h` against `60/1m`) is one person's duty cycle, because nobody reads at their peak pace for an hour, and the source tier had kept the same ratio; but an address is an aggregate of a hundred people whose idle gaps interleave, and an aggregate does not have one person's duty cycle. A test holds each source tier's sustained rate to the classroom rate stated here (`config.spec.ts`). The burst tiers and every subject tier are unchanged. **What the ceilings cost:** one learner at the events ceiling is 60 x 38 ms = 2.3 s of server time a minute, 4% of a core; the source tier bounds a whole address to 1,000 x 38 ms = 38 s a minute, 63% of a core. The load run is unaffected: at 3x it makes 1.2 events a second from one address against 16 allowed, and the journeys make far fewer. A refusal is 429 with `Retry-After`, made before the body is read or a handler reached; counters that cannot be read refuse with 503, as the authentication routes do. An operator's routes (forms) and the package signing key are not limited here: a handful of people, and one constant read. The numbers are arithmetic from one measured run and an assumed behaviour; the first real classroom is the test, and `qb_refusals_total{code="RATE_LIMITED"}` is what to read (D98).
→ `apps/api/src/contexts/assessment/api/assessment.controller.ts`

### DEC-M8-36 — The soak no longer judges the gap between relay drains; the oldest message's age and the drain rule answer the question the gap was a proxy for
The soak failed a run when a sample had both a gap since the relay's last drain above 5 s and an oldest unrelayed message older than 2 s. That is a conjunction of two noisy values evaluated per sample, and it was one coincidence away from either colour. Three runs that were read had a worst gap far past the first half: 7.8 s (42103811295), 16.6 s (42159293087) and 15.7 s (42169716805); each passed only because at that sample the oldest message was young (under two seconds, and 0 s in the last two), so the colour turned on the ordering of two samples. Run 42098744164 failed `compose` on the soak, but its annotation was cut off before the soak's verdict, so which check failed in it was not read: it was taken at the time for this check and may have been another (DEC-M8-37 is another that turns the same way); the same code passed locally and on the next push. The argument for the deletion stands on the three gaps and does not need that run. It was also the wrong measurement: "the longest gap between drains" stands in for "the relay is not making progress", and the proxy is noisy on a two-vCPU runner because a drain that is busy delivering is long by design (DEC-M8-33 found 14.9 s once). The facts are already asserted beside it: no message older than 10 s at any sample, and a backlog of 0 thirty seconds after the load stops. **Deleted:** the stall check, `lagSeconds` and `stalledOldestSeconds`. **Kept:** the 10-second rule and the drain rule. The gap is still measured, and printed as a figure with no verdict, the way the stampede is reported (`relayGap`). **What the two kept rules catch, and what they do not:** a relay stopped with work waiting is seen when the oldest message passes 10 s (a test plants one, and it fails on that rule alone), and one that never recovers is seen by the drain rule; a relay stalled for less than ten seconds and then recovering is not caught, which is the rule's own limit and was the old check's difference (it would have failed at 5 s with something older than 2 s waiting). **If a case is found that those two miss,** the replacement is progress across consecutive samples (the oldest message's age not falling while the depth is above zero), not a gap between drains. **Rejected: raising the 5 s and 2 s.** It moves the coincidence and keeps it.
→ `tools/load/model.mjs`

### DEC-M8-37 — The soak judges the pool by the clients queued for it, not by its size
The soak watched the pool with two checks: that its total never exceeded 10, and that the median total in the last quarter was not above the median in the second. The first compared the pool with its own configured maximum (`max: 10` in `pool.ts`, and `SOAK.maxPool` was the same 10), so it could fail only if the pool library broke: it was tautological, not a safety net. The second compared two medians of an integer held at that cap, so one client's difference decided it. Run 42169716805, a documentation-only commit, failed `compose` on it with a median of 10 in the last quarter against 9 in the second, and run 42159293087 on the code before it passed with 9 against 10: the same behaviour in both colours, on a runner where a busier moment pins the pool at its cap for longer. Two medians of a capped integer cannot carry a verdict. They were also the only thing watching the pool, so deleting them and adding nothing would have left it unwatched. **Replaced by one check on what the runbook already names** (`docs/DEPLOYMENT.md`, availability, read latency and write latency: many `waiting` means the pool is exhausted): the median of `qb_db_pool_connections{state="waiting"}` across the last quarter must be 0. A pool at its cap with nothing queued is a busy pool working; a pool at its cap with clients queued, still queued at the end, is exhausted. The stampede queues clients early and is expected to, so the last quarter is the window; a spike inside it, up to four samples of ten, does not fail. A waiting count that was not read fails, since a missing metric must not read as zero. `maxPool` is deleted with its check, because no reading could fail it. **What it does not see:** a queue that formed and cleared inside the run, and a pool that is exhausted in a way that does not queue (a slow query holding every client while requests are refused elsewhere), which the 10-second rule and the latency budgets catch if they catch it. **Rejected: keeping the creep check with a tolerance.** It moves the coincidence and keeps it, as DEC-M8-36 says of the relay's limits. **Not proved:** that the last quarter of a soak on a two-vCPU runner has no sustained queue; the first CI runs of this check are the test.
→ `tools/load/model.mjs`

### DEC-M8-38 — The diagnostic marks each answer as it is given, as practice does
The diagnostic is a practice run with the `breadth` strategy, so it inherited practice's immediate marking (FR-PRA-04 rule 1: a practice run shows correctness after each response, fixed and not a choice in `delivery-policy.ts`). Nothing decided that for the diagnostic. **Decision: keep it.** A verdict on an answer already given does not change that answer, and the check is ten questions, short enough that being told question 3 was wrong hardly moves the answers to the ones after it. The diagnostic's purpose is a first map of where a learner stands, and a learner who is told as they go has a reason to finish. **Rejected: holding the marks to the end, as a mock does.** A mock withholds them because it is one measurement of a whole sitting; the diagnostic would need a third delivery behaviour (a policy that does not mark, a result screen that reveals, the verdict route refusing until submission) for a ten-question check, and a learner who was told nothing for ten questions would reach the end having learned nothing from it. **What it costs:** the map is of a learner who was marked as they went, so an answer to question 8 may have been shaped by the mark on question 3. **Not measured:** nothing here compares marked and unmarked runs; the first beta cohort's reports are the data that could. No code changed.
→ `apps/api/src/contexts/assessment/domain/delivery-policy.ts`

### DEC-M8-39 — What a student meets on day one: chapters under their subject, no topics asked, and a diagnostic that stays ten questions
Found walking the learner app in a browser, where no test had asked. **The coverage step** listed 608 checkboxes in the order Curriculum returned them: every subject, then every chapter of every subject mixed alphabetically, then every topic. Curriculum now walks the tree (a subject, then each of its chapters with what is under it, then the next subject), and Learning offers subjects and chapters only (depth 0 and 1): a learner knows which chapters they have studied and does not think in topics, and a chapter resolves to its topics when the scope is read. The client groups what it is given and sorts nothing; ticking a subject picks all of its chapters, and only chapters are sent. A scope saved earlier at topic level still loads and still resolves, nobody's scope is migrated, and the step shows those picks unticked because it no longer draws topics (the next save replaces them). Chapters are alphabetical under their subject, because the taxonomy stores no order among siblings (D134). **The diagnostic** is a `breadth` run and is fixed length (FR-STU-03 rule 1), but inherited practice's "Add more questions". `GrowPracticeAttempt` on a `breadth` run is now refused with `DIAGNOSTIC_IS_FIXED_LENGTH` (a rule violation, 422), because hiding a button is a gate on the client's good intentions; and the screen does not offer the button, which needs the run's strategy. The strategy is pinned in the run's delivery policy and not in the signed package, so the attempt the server returns now carries `selectionStrategy` (required in the contract, null for anything that is not a practice run), and the run is offered more questions only when the server names a strategy that is not `breadth`. **Rejected: inferring it from the question count**, which is a guess that a remediation run of ten would defeat. **Limit:** a run resumed from the device with the server unreachable is not offered the button either, since the strategy is the server's word and adding needs the connection anyway.
→ `apps/api/src/contexts/curriculum/application/queries/learner-queries.ts`


### DEC-M8-40 — The beta grants the full solution depth to every learner, in one named adapter that plans will replace
Track P shows a learner, after a check, why the option they chose is tempting; that is the `full` solution depth, which `Entitlements` holds back for a paid plan. Plans do not exist yet, and a beta that withheld the part that teaches would test a product nobody will ship. **The grant is one class** in the composition root (`BetaEntitlements`), passed to the content module as an optional dependency; it allows `SOLUTION_DEPTH_FULL` and nothing else, and the content context still decides and still answers 402 when its port says no, which stays tested through the module's own default (nothing granted). The learner app falls back to `basic` if the server refuses, so a plan that withdraws the grant degrades the screen and does not break it. Replacing the beta with plans is replacing one file and one line.
→ `apps/api/src/platform/composition/beta-entitlements.ts`

### DEC-M8-41 — A question is kept from a student for seven days after it was given, and given again only after every question they have never had
FR-PRA-01 rule 3 says a practice run leaves out what the student has *recently* seen; the code left out everything they had ever been given, so once a topic was used up the button the app recommends failed. The rule is now: questions never given come first, then those last given seven days or more ago, the one given longest ago first, and never one given in the last seven days. **Seven days** because a remembered answer is not evidence that the topic is known, and an answer remembered from this week is the case this protects; it is a constant in one place, so that a measured value can replace it. "Given" is the creation of the attempt that held the question, and a question is the item and not its version. Inside one run, nothing repeats whatever the days say.
→ `apps/api/src/contexts/assessment/domain/practice-selection.ts`

### DEC-M8-42 — The Studio offers a person only what works and what their roles allow, takes its sign-in from the learner app's, and lists people through a route of its own
Decided in Track R. **What is offered:** a destination is listed only if a screen is behind it today and a role of the person's allows it; the rest are not shown, greyed or otherwise (authoring: author, reviewer, content operations; people: administrator). A role with none of them sees one sentence. **The session is shared:** the Studio signs in on the same routes and the same `HttpOnly` cookie as the learner app; a cookie has no port, so one sign-in covers both on one host, and `STUDIO_URL` names the Studio's origin so that its writes pass the origin check beside `PUBLIC_URL`. **People:** the identity routes could assign and remove a role but not list anyone, so `GET /v1/identity/people` (administrator only) lists email, roles and whether disabled, and `GET /v1/identity/me` answers with the signed-in person's own identifier and roles and nothing else. The password step itself is ADR-0067.
→ `apps/studio/src/shell/navigation.ts`

### DEC-M8-43 — A person's subjects are stored apart from their roles, from a closed list, and reach the policies as `subject:` entries
Decided in Track S. A reviewer is a reviewer *of physics*, and an author writes in physics; until now the subject scope came from the principal's role context, which nothing could set. **Where it lives:** a column of its own on the person (`identity.app_user.subjects`), not a role, because a role says what a person may do and a subject says where; a check on the column holds the list closed (physics, chemistry, mathematics, biology). **How it is given:** an administrator gives or takes a subject through routes beside the role routes, with the password typed again and an audit record like a role's; nobody changes their own. **How it is read:** the session turns the column into `subject:<name>` entries beside the roles, which is the form every content policy already reads, so no policy changed. Who-am-I answers with the subjects apart from the roles. **Why a list and not free text:** a misspelt subject is a reviewer who sees nothing and a question nobody can review, and nothing would say so.
→ `apps/api/src/contexts/identity/domain/subjects.ts`

### DEC-M8-44 — Submitting, deciding and publishing act on a question and its solution together, in one request and one transaction
Decided in Track S. A question and its solution are two aggregates, and the routes that existed moved them one at a time: a question could be in review with its solution still a draft, and publishing needed the solution published first by a second call. A teacher thinks of one thing, so `SubmitQuestionForReview`, `DecideOnQuestion` and `PublishQuestion` move both, and either both move or neither does. The separate routes stay, for what already uses them (generation submits a question with no solution of its own). **What is new:** a question with no solution is refused at submission with a reason; one decision is recorded against each version, and the reviewer may be the author of neither; publication needs the solution approved and agreeing with the key, and the question fingerprinted (D55). **What it does not do:** a reviewer's edit (`approve_with_edits`) makes a new version of the question that has no solution aimed at it, so that question is published by the separate routes; and the older decision route does not apply a reviewer's subject scope, which the new one does.
→ `apps/api/src/contexts/content/application/handlers/question-handlers.ts`

### DEC-M8-45 — The equation grammar is extended in the renderer's own code, to what JEE and NEET papers use, and Temml is not taken
Decided in Track T. Of 74 expressions those papers use, 29 were refused (`30^\circ`, `\le`, `\dfrac`, accents, `\mathrm`, `\binom`, sets, matrices, `cases`), and of 17 chemical ones, 6 (bonds, isotopes, labelled arrows, the electron, a charge on a bracket). TECH-STACK names Temml and the renderer said to change to it at the first expression its subset could not express. **Temml was measured:** with its chemistry extension it draws every one, and it is 214 kB raw and 60 kB gzipped; the learner app is 620 kB and 189 kB, so it would add a third. It **cannot be kept out of what a student downloads**: the first practice question has an equation, and the service worker keeps every script for offline use, so a script loaded later is still a script downloaded, and the bundle test counts every file the build emits. So `latex-to-mathml.ts` and `chem-to-mathml.ts` grew to the families those papers use, at +14.2 kB raw and +4.8 kB gzipped, and the learner budget moved with it. **Untrusted input:** the grammar is closed and has no macros, so nothing expands; there are no links, no HTML, no colour or size commands; a command that is not in a table is refused by name ("`\foo` is not something this page can draw"); source length (2,000), nesting depth, the number of elements and the size of a matrix are limited. A group of one element is that element and not a row around it, so what was drawn before is drawn as before; the one visible change is that `\left(…\right)` now draws its brackets, which it had dropped. The reading of an equation in words is made from the MathML it draws (one grammar), and a closing dollar sign never follows a space or comes before a digit, so "it costs $5 and $10" is not an equation. **Reversal:** take Temml if the learner budget is ever raised for another reason, or if a family appears that this code cannot express and the family is not worth writing.
→ `packages/content-renderer/src/latex-to-mathml.ts`

### DEC-M8-46 — A question is offered to a reviewer as a likely copy only above 0.70, the lower of the whole text's similarity and the stem's alone
Decided in Track T. Every question in the subject was listed (similarity 0.12 to 0.30, some the reviewer could not read), because the query kept whatever the store returned and the store's threshold is deliberately low. **Chosen from pairs written down** in `domain/review/duplicate-pairs.ts`: ten pairs a reviewer would call copies (a typo, reworded, options reordered, a clause moved) score 0.75 to 1.00; twelve pairs of the same subject that are not copies score 0.08 to 0.62, the highest being two questions with the same options and two with the same four-way biology answers. The score is the lower of the whole text and the stem alone, because questions of one subject share options and phrasing and either measure alone offers them. 0.70 leaves 0.05 above the highest non-copy and 0.03 below the lowest copy; a spec holds both margins and fails if a pair moves. **A reviewer may read a listed candidate** in any state but draft (in review, decided or published), in their subject and not their own, so that a copy offered can be compared. **Reversal:** move the cut-off only with a new pair that shows why, added to the file.
→ `apps/api/src/contexts/content/application/review/queries/duplicate-queries.ts`

### DEC-M8-47 — Questions are uploaded as an `.xlsx` or `.csv` of at most 200 rows and 5 MB, read in the browser as text, checked by the server before anything is kept, and added as the author's own drafts
Decided in Track T. **Columns** (found by name in the first rows, in any order): Topic, Difficulty, Question, Option 1–4, Right answer, How far off, Unit, Why option 1–4 tempts, Solution; a row with no options is a number question; a blank line in Solution starts a step; equations are typed as in Write. **Reading:** `read-excel-file` (`.xlsx`) and an in-house reader for `.csv` (UTF-8, UTF-16, or Windows-1252 as Excel saves it; comma, semicolon or tab), loaded only on the Upload page; every cell is taken as text, so a formula is never run (a cell that is a formula is read by its saved value, one typed with a leading `=` stays words); curly quotes are straightened; a cell a spreadsheet made a date is named as one. **The server stays the judge:** the page sends the same item and solution content Write sends through the existing import (`POST /v1/authoring/import-batches`, header `origin: authored`), in pieces of 20 rows, first with `checkOnly` (nothing kept, no audit row) and then to keep; the same constructors, subject rule and solution-agreement check apply, and each kept batch writes one audit row. **Same file twice adds nothing twice:** the batch id is a hash of the teacher, the subject and the file's bytes, a row already held from that batch counts as kept, and a question whose exact fingerprint is already in the bank is named and left out unless chosen. **Caps** keep one request small and the page responsive; 200 rows checks and adds in well under a minute. **Reversal:** a new column goes in `columns.ts` with a heading alias; the row cap moves only with a new measurement.
→ `apps/studio/src/upload/`, `apps/api/src/contexts/content/application/import/import-batch.ts`

### DEC-M8-48 — A production process may keep media on the filesystem only when told so in a setting, and may write mail to files only when told so in another
Decided in Track V. The only media store is the filesystem one (D32) and it refused `NODE_ENV=production`, so the stack that serves people ran as `development` (D124). **Chosen:** `MEDIA_FILESYSTEM_IN_PRODUCTION=true`, default false, read by `loadConfig` and passed to `createMediaStore`; without it production still fails at boot with the same error, now naming the setting, so the filesystem cannot become the production store by omission. The Compose file sets it and puts `MEDIA_STORAGE_ROOT` on the named volume `qb-media`, which the backup includes. **Mail:** production without SES keeps refusing every send (a message holds a link that signs a person in), and `MAIL_TO_FILES=true` is the explicit way to get files there, which the CI rehearsal needs to read its own verification link and a deployment does not set. **Rejected:** deciding by `NODE_ENV` alone (what DEC-M8-27 did, and what kept production from starting); a stand-in mail server in the stack (a second service to be mistaken for a mail provider); making `production` accept the filesystem silently.
→ `apps/api/src/platform/persistence/filesystem-media-store.ts`, `apps/api/src/platform/config/config.ts`

### DEC-M8-49 — The starting check shows nothing until it ends, and "I don't know this one" counts there as not known
Decided after the owner walked the demo: a check that marks each answer as it goes teaches while it measures, and a button that shows the answer in the middle of a measurement is worse. **Chosen:** a `breadth` run pins `deferred` feedback, so the verdict route refuses it until it is submitted, and afterwards reads it back and writes nothing. A run pinned `immediate` before this keeps what it pinned. "I don't know this one" is the response log's `skip`; in such a run, and only there, it is handed to Learning as `incorrect` evidence as well as a `gave_up` entry, so that a student who knows nothing of a topic is measured as not knowing it instead of being offered the check again. **Supersedes** DEC-M8-38 whole, and DEC-M7-15 and DEC-M7-16 for the starting check only; in practice and in a mock a skip still moves nothing.
→ `apps/api/src/contexts/assessment/domain/delivery-policy.ts`, `apps/api/src/platform/composition/learning-evidence.ts`

### DEC-M8-50 — A run is on the topic named or it does not start, and seen questions come back with the wrong ones first
A run asked for one topic could be quietly made about another, and the learner was not told. **Chosen:** the server answers for the topics named and no others, and the learner's declared chapters do not narrow a topic they named themselves; how many questions a topic has, and how many it would give now, is asked before it is offered (`practice-availability`). The seven days of DEC-M8-41 stand for what is offered unasked, and "Try them again" lifts them. Among questions already given, those last answered wrongly come first, then the longest ago; which those are is Learning's to say, as identifiers only.
→ `apps/api/src/contexts/assessment/domain/practice-selection.ts`, `apps/api/src/contexts/learning/application/handlers/missed-questions-handler.ts`

### DEC-M8-51 — A learner can always start something, and chooses what to practise
A learner who named an exam and skipped the chapters was told there was nothing to do, with no way to begin. **Chosen:** the starting check is offered to anyone whose map is empty, across the chapters declared or, with none declared, the whole syllabus. This replaces DEC-M8-19's condition that a scope be declared. The map lists every chapter of the syllabus beside the topics answered on, and any of them can be practised; a run the learner chose that way is recorded as `self`.
→ `apps/learn/src/home/next-action.ts`, `apps/api/src/contexts/learning/application/handlers/concept-map-handlers.ts`

### DEC-M8-52 — A profile that cannot be read is a failure, not a learner with no exam, and the limits allow quick movement between screens
Seven screens read the profile and took a refusal to mean nothing had been chosen, so a learner who had chosen was told to choose an exam. **Chosen:** a refusal that passes (429, or 503 that says retryable) is asked once more after a jittered wait; a screen whose read still fails says so and offers "Try again". Onboarding goes on from what the device kept when there is no connection, and only then. The limits were raised to match: every screen reads the profile once, so `RATE_LIMIT_PROFILE` is now `source=1800/1m,60000/1h;subject=60/1m,600/1h` (the classroom of DEC-M8-35, which its old 300 a minute did not hold), and a learner going back and forth makes about six Learning reads a screen, so the subject tier of `RATE_LIMIT_LEARNING` is now `180/1m,1800/1h` (twenty screens a minute). **Rejected:** keeping the last profile on the device to show when a read is refused; it can be out of date, and the chosen exam decides which questions are drawn.
→ `apps/learn/src/api/while-refused.ts`, `apps/api/src/platform/config/config.ts`

### DEC-M8-53 — Claude behind the provider port: a prompt is a file with its settings, a call must fit what is left, and what was billed is recorded
**Chosen:** one adapter serves proposals and judgements. A prompt is a file holding its words, effort and room for the answer; the registry ids are derived from what they name, so the seed publishes them again without effect and an edit is a new version that must pass an evaluation. Effort lives with the prompt because one model has one registry row. The meter refuses a call whose bound exceeds what the run has left, records the usage of a refused or cut-off answer, and counts cache reads and writes in the total. A request the writing model's classifiers decline is passed to the provider's fallback; the small model has none. **Rejected:** a registry row per effort, which the registry's one-row-per-model rule forbids; settings in configuration, which would change what an evaluated version does without a new version.
→ `apps/api/src/contexts/generation/infrastructure/provider/catalogue.ts`, `apps/api/src/contexts/generation/application/metered-provider.ts`, `infra/migrations/20270101110000_ai_spend_cache_tokens.sql`

### DEC-M8-54 — The evaluation that opens the gate is scored on a starter set written here, and needs 95% of the broken caught and 80% of the good passed
The golden set needs past papers this project must not source, and the published demonstration questions say "option b is correct", which a real checker rightly fails. **Chosen:** sixteen real questions and twenty copies broken in one way each (wrong key, wrong unit, missing tolerance, two identical options, a topic outside the syllabus), checked in; `evaluate-generation <publisher email>` runs the blocking checks over them and records a pass for every model and prompt version only at both thresholds, as that Publisher. It stops, recording nothing, where a check cannot run or the month's limit has too little left. **Rejected:** scoring on the demonstration questions; recording what was measured below the thresholds.
→ `apps/api/src/contexts/generation/infrastructure/starter-set.ts`, `apps/api/src/contexts/generation/infrastructure/evaluate-starter-set.ts`

### DEC-M8-55 — A candidate that passes every check waits for a person; the pipeline only rejects
This replaces the accepting half of ADR-0029. Questions are now asked for by the Publisher on a screen, and the one who asked reads each before a reviewer spends time on it. **Chosen:** the disposition rejects on a blocking failure and otherwise leaves the candidate; accept is the Publisher's act, who becomes the author, and writes the question, its solution and the submission for review; reject needs a reason, which the next run on the topic is shown. **Rejected:** keeping automatic accept, which would fill the review queue with questions nobody had looked at.
→ `apps/api/src/contexts/generation/application/handlers/decision-handlers.ts`, `apps/api/src/contexts/generation/domain/generation-candidate.ts`

### DEC-M8-56 — The month's limit is said in dollars, kept as tokens at the dearest price, and may be declared again
**Chosen:** dollars are turned into tokens at the price of the dearest token any call can be billed, so the bill cannot pass the figure. A later declaration for the month is the one that holds and the earlier ones stay. A run holds an estimate while it is open and counts what it actually spent once finished. **Rejected:** counting input and output at their own prices, which needs the ledger to know the price of every row; editing a declaration in place.
→ `apps/api/src/contexts/generation/application/handlers/topic-handlers.ts`, `apps/api/src/contexts/generation/infrastructure/generation-run.repository.ts`

### DEC-M8-57 — A run is worked by a job in the application, which takes a lease on it and picks up where it stopped
**Chosen:** one row per run says working, ready or failed. The job claims the oldest free one for thirty minutes, renews the claim after every call, proposes what is missing, and checks what is not through. A busy provider gives the run back for two minutes, three times. **Rejected:** a queue service or a second process, for a site where one person asks for ten questions at a time.
→ `apps/api/src/contexts/generation/application/jobs/topic-run-job.ts`, `infra/migrations/20270101120000_ai_generation_jobs.sql`

### DEC-M8-58 — A solver's number is compared with the key as a number, within the question's own tolerance
**Chosen:** "9.80" agrees with a key of 9.8, and an answer within the key's absolute or relative tolerance agrees with it. **Rejected:** comparing the text, which failed right answers written with another digit.
→ `apps/api/src/contexts/generation/application/prechecks/verification-check.ts`


### DEC-M8-59 — An administrator may add a role or a subject to their own account, and take nothing from it
The site's first administrator has to be its Publisher too, and nobody else can make them one. **Chosen:** adding to one's own account is allowed, behind the same typed password and audit record as any grant; removing from it stays another administrator's, so nobody drops their own Administrator role. This gives up that no role alters its own set: a stolen administrator session with the password could already grant a second account anything. **Rejected:** a command on the machine for each role.
→ `apps/api/src/contexts/identity/application/handlers/role-handlers.ts`
