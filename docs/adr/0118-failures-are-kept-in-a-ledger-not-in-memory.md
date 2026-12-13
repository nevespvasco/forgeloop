# ADR-0118: Failures are kept in a ledger, not in memory

* Status: Accepted
* Date: 2026-12-13

## Context

A run that failed left only its report in History. Three runs of one task ended the same way (verification still failing after 4, 8 and
12 rounds, about 5 million input tokens each) and the next run started knowing none of it. Memory is the obvious place to write that
down, but [ADR-0080](0080-memory-is-for-what-the-project-docs-do-not-say.md) took run reports out of memory on purpose: they fill the
`{{memory}}` budget, say nothing a later run needs, and drift.

## Decision

* **A separate ledger** (`failures.json`, `core/store/failure-store.ts`) keeps one record per failed or cancelled run and failure
  signature: when, project, factory, run, the step that failed, a `kind` from a fixed set (`step-failed`, `budget`,
  `verification-stalled`, `verification-failed`, `blocked`, `cancelled`, `interrupted`) and a message.
* **Built from what the engine recorded**, never from model text. `RunManager` calls `onRunFinished` after the run is final and before
  `run.finished` is published, so whoever reacts to that event finds the failure already kept. A ledger error never changes a run.
* **The message is hostile text**: ANSI and control characters removed, secrets masked (`scrubSecrets`), template braces defused,
  capped at 500 characters. It is never a command and never rendered into a prompt.
* **Signature** = kind + step id (without its loop round) + the message with numbers, paths, ids, hashes and quoted text removed
  (`shared/failures-helpers.ts`), so the same failure written slightly differently groups together.
* **A later run of the same factory that succeeds** closes that factory's open failures (`resolution.by = 'later-run'`). A person can
  close one with a note.
* **Patterns become notes only on a press.** The same signature in at least three distinct runs, still open, is a pattern
  (cancellations never count). *Save as a project note* writes one `project:<id>` memory entry from fixed wording (kind, step title,
  count): no model text. Nothing is saved otherwise ([ADR-0084](0084-follow-ups-the-agent-proposes.md)).
* **Machine-local.** Never exported, never in a flow file, not a `Factory` field. At most 500 records per project, resolved and oldest
  first dropped.
* **No model calls and no network**: it costs no tokens. The run page shows what the ledger kept and how often the same failure
  happened before; the contract is `failures.list | patterns | resolve | proposeNote`.

## Consequences

* Works in both apps; the Autopilot edition may add its own sources (a blocked task) through `FailureService.recordCandidate`.
* The preview (`dev:ui`) runs the same service on an in-memory store.
* A project-wide list and the sources inside the edition are not part of this change.

## Alternatives considered

* **Failure notes in memory**: the problem ADR-0080 removed.
* **Putting the diagnosis in the run's own report**: it stays in History and cannot group across runs.
* **A model summarising each failure**: costs tokens on every failure for text that the engine's own error already carries.
