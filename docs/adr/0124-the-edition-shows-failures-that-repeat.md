# ADR-0124: The Autopilot edition shows failures that repeat

* Status: Accepted
* Date: 2026-12-13
* Builds on: [ADR-0118](0118-failures-are-kept-in-a-ledger-not-in-memory.md), [ADR-0093](0093-a-second-edition-in-the-same-repository.md).

## Context

The ledger already keeps every failed run of both apps, because the Autopilot edition builds its services through the same
`createAppServices` and so the same `RunManager` hook. But only the assisted app showed it. A person running ten tasks a week had to
open each failed one to learn that seven of them failed the same way.

## Decision

* The edition's API gains **`failures.patterns`**, read only: the same call as the assisted app's, with the same threshold (the same
  signature in at least three distinct runs, still open; cancellations never count). It is in the edition's bridge table, so the
  main process dispatches it and nothing else of the ledger; resolving, diagnosing and saving a note stay out of the edition window.
* The **Usage** screen (Work until 2026-12-23: nothing there could be done about them) shows up to five repeated failures, each as its kind, the step, the number of runs and
  the engine's own scrubbed message. A ledger that cannot be read hides the card and nothing else.
* The edition's preview (`dev:ui:autopilot`) returns a sample pattern from its mock.

## Consequences

* Tasks that end up `blocked` without a failed run (a closed pull request, a conflict, checks pending for hours) are not in the
  ledger yet; recording them through `FailureService.recordCandidate` is a separate change.
* Tested in `tests/edition-api.test.ts` (the bridge method exists on the real services and the mock) and
  `tests/edition-renderer-work.test.ts` (the wording).

## Alternatives considered

* **The whole ledger in the edition**: it would add diagnose and apply-fix presses to an app whose manager already acts only under
  its own switch (ADR-0120).
