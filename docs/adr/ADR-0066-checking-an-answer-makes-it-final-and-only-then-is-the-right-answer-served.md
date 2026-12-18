# ADR-0066 — Checking an answer makes it final, and only then is the right answer served

**Status** Accepted · M8 Track P, P-1 · Amends [ADR-0050](ADR-0050-immediate-feedback-serves-a-verdict-and-not-the-key.md) · Records DEC-M8-40 (docs/IMPLEMENTATION-DECISIONS.md)

## Context

ADR-0050 served one word about an answer the learner had given, and named its own weakness: a verdict is information about the key, and a learner who changes the answer and asks again can find the right option by elimination. It accepted that for practice and listed the levers if it became a concern. Track O's walk of the app showed the other half: the app asked for the word the moment an answer changed, so a multi-correct question was called wrong after the first tick, and after "Wrong" nothing else was shown, though the solution route existed and the app never called it. Showing the right answer and the solution would make elimination worth nothing only if the answer cannot change afterwards.

## Decision

**A learner checks a slot, and the check is the commit.** `POST /v1/assessment/attempts/{attemptId}/slots/{slotId}/check` is taken only from the learner's own attempt, in progress, that pinned `feedbackMode: immediate`; a mock is refused whatever is asked, by the handler and again by the table. It writes one row to `assessment.slot_check`, append-only, one per attempt and slot; sending it again returns the same answer and writes nothing. Checking a slot with nothing answered is allowed and says `unattempted`: it is the explicit skip FRS 277 asks for.

**A checked slot's answer cannot change, and the database says so.** The trigger that already classifies response events refuses `select`, `change`, `clear` and `skip` for a checked slot; ingest reports each as `rejected` with `SLOT_ALREADY_CHECKED` and the rest of the batch goes through. `visit`, `leave`, `flag` and `unflag` are still taken. Ordering is the attempt row's lock: the trigger reads the row `FOR SHARE`, the check takes it `FOR UPDATE` and commits, and only then reads the log and judges, so an answer is either in the log the check judged or refused, never between. Scoring reads the last answer, so refusing the change is what makes the verdict the check gave the verdict the score gives (it had to precede showing anything).

**What is served.** The word, the answer judged, and the right answer, built field by field by one function in the judge: option ids, matching pairs, or a value with its unit. The right answer is reachable only through a `CheckedSlot` the check repository makes (as `ReleasedSlot` is for solutions), enforced by fitness rules `CHECKED_SLOT_FORGED` and `CORRECT_ANSWER_READ_OUTSIDE_THE_CHECK`; it is in no package, no attempt view and no solution view. The key-free surface is `practice-check` in KEY-FREE.md, with its two tests: no key and no right answer before a check, and the scan finding both after.

**The effort gate.** `assessment.solution_release`: for an open attempt a slot opens when it is checked, not merely answered; a submitted attempt behaves as before, and a checked slot stays open. The attempt's `GET` lists the checked slot ids so a reload does not unlock a locked question.

**Removed:** `GET .../slots/{slotId}/feedback` and its handler. Nothing served a verdict by any other route.

## Why this is safe

Everything a check serves is about a question the learner can no longer change. Elimination needs a second answer to the same slot, and the table refuses it. Across slots, each check is of an answer already given and committed.

## Not claimed

A learner who has been told the right answer to a question can tell another person; that is true of any practice. Re-attempting a question in a new run is a new slot with a new answer.
