# Documentation index

One line per document: the question it answers, not what it contains.

## Product & requirements

- [PRD.md](PRD.md) — what is this product, for whom, and why does it win?
- [FRS.md](FRS.md) — what must the system do, stated as testable requirements?
- [NFR.md](NFR.md) — what must the system never fail at, under load or attack?
- [ROADMAP.md](ROADMAP.md) — in what order do the milestones ship, and what does each depend on?

## Architecture

- [ARCHITECTURE.md](ARCHITECTURE.md) — what are the system's pieces, and how do they compose?
- [DOMAIN-MODEL.md](DOMAIN-MODEL.md) — what are the aggregates, invariants and bounded contexts?
- [BACKEND-ARCHITECTURE.md](BACKEND-ARCHITECTURE.md) — how is the API structured internally?
- [FRONTEND-ARCHITECTURE.md](FRONTEND-ARCHITECTURE.md) — how are Studio and the learner client built?
- [DATA-ARCHITECTURE.md](DATA-ARCHITECTURE.md) — how is data modelled, migrated and kept consistent?
- [AI-ARCHITECTURE.md](AI-ARCHITECTURE.md) — how does AI generation and verification fit the pipeline?
- [ASSESSMENT-ENGINE.md](ASSESSMENT-ENGINE.md) — how are attempts scored and adapted?
- [SECURITY-ARCHITECTURE.md](SECURITY-ARCHITECTURE.md) — what is the threat model, and what stops it?
- [TECH-STACK.md](TECH-STACK.md) — what technology was chosen, and why that one?
- [UX-ARCHITECTURE.md](UX-ARCHITECTURE.md) — what are the core user flows, screen by screen?
- [EVENT-TAXONOMY.md](EVENT-TAXONOMY.md) — what analytics events exist, what do they mean, and which milestone owns each?
- [EVENT-CONFORMANCE.md](EVENT-CONFORMANCE.md) — how many of the events M7 owns are emitted, and what fraction of what was emitted conforms?

## Engineering practice

- [ENGINEERING-HANDBOOK.md](ENGINEERING-HANDBOOK.md) — how is code here supposed to look and behave?
- [PII-FREE.md](PII-FREE.md) — what keeps a name, an email or a phone number out of an analytics event, surface by surface?
- [KEY-FREE.md](KEY-FREE.md) — what keeps an answer key from reaching a learner before they submit, surface by surface?

## Decisions

- [DECISIONS.md](DECISIONS.md) — what open product/business questions were closed, and how?
- [IMPLEMENTATION-DECISIONS.md](IMPLEMENTATION-DECISIONS.md) — what does `DEC-M4-9` mean where the code cites it?
- [adr/](adr/) — for each divergence from an approved document: what changed, and why.
- [DEBT.md](DEBT.md) — what is knowingly not built yet, and what triggers each one?

## Acceptance

- [M7-ACCEPTANCE.md](M7-ACCEPTANCE.md) — which of M7's criteria were met, and what is partial?
- [M8-ACCEPTANCE.md](M8-ACCEPTANCE.md) — which of M8's acceptance lines can be earned before there are real users, and what is the measured time worth?
- [DEPLOYMENT.md](DEPLOYMENT.md) — what does the owner create, what does it cost a month, which commands in order, and how is it checked, backed up and restored on one free Oracle machine?
- [M6-ACCEPTANCE.md](M6-ACCEPTANCE.md) — which of M6's criteria were met, and what is still blocked on a device or a deployment?
