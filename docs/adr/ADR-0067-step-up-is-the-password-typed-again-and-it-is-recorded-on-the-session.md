# ADR-0067 — Step-up is the password typed again, and it is recorded on the session

**Status** Accepted · M8 Track R, R-2 · Replaces the `x-step-up` header · Records DEC-M8-42 (docs/IMPLEMENTATION-DECISIONS.md) · Narrows D101, closes D133 in docs/DEBT.md

## Context

Five contexts (content, curriculum, learning, assessment, scoring) read step-up from a header the caller sends: `x-step-up: satisfied`. A policy that declared `requiresStepUp` was satisfied by anyone holding a staff session who set that header, so the control that was meant to stop a stolen session publishing or changing roles stopped nothing. D101 recorded that nothing could satisfy it; the header was what could, by being sent.

## Decision

**A person types their password again, and the server marks the session.** `POST /v1/identity/step-up` takes `{ password }` for the signed-in person's own account and, if it is right, writes the instant to the session row (`identity.session.stepped_up_at`). The mark is on the one session the request came in on: another session of the same person has not typed it, and a rotated session is a new row that starts without it.

**The mark is the only thing read.** The identity resolver answers `stepUpSatisfied(headers)` from the session the middleware authenticated for that request, true when the mark is less than ten minutes old (`STEP_UP_WINDOW_MS`), and false for no mark, a refusal, a request nothing recorded, or a mark in the future. Every controller that built `stepUpSatisfied` from the header now asks the resolver. The header is read nowhere; a request that sends it is no different from one that does not.

**Ten minutes** is long enough to give two teachers their roles, or publish several questions, with one password; short enough that a session left open at a desk is not a standing licence.

**The route is limited like a sign-in.** It uses the password-change limiter (by source and by signed-in person), because each try costs a derive and is a guess at a password. A wrong password, a missing one and an unknown session are refused alike and change nothing.

**Role changes need it too.** `AssignRole` and `RemoveRole` declare `requiresStepUp`, so an administrator whose session has not typed the password cannot change anyone's roles.

**What the Studio does.** When a change answers that the password is needed, it asks for the password, calls the route, and asks for the change again.

## Not claimed

This is not a second factor. A person who knows the password can type it. It makes a stolen session insufficient on its own for the acts that matter, not a stolen password. Typing the password is not itself audited (D135); the act it allows is.

## Correction (Track S)

This record, and D101, README.md and the roadmap after it, said that *approving* a question asks for the password. It never did: approving a question changes nothing a student sees, and no approval of a question declared `requiresStepUp`. What asks is **publication** (of a question, a solution, a stimulus, a media asset, a form, a taxonomy, a profile, a rule set), **retiring** a question or stimulus, the rescoring approval and execution, a migration, and a change of someone's roles or subjects. A reviewer approving a question is not asked, and the product does not claim it.
