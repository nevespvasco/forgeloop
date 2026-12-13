# ADR-0119: A manager finds the cause and a person lets it fix once

* Status: Accepted
* Date: 2026-12-13

## Context

[ADR-0118](0118-failures-are-kept-in-a-ledger-not-in-memory.md) keeps what went wrong. Three failed runs of one task each spent about 5
million input tokens in a verification loop that failed the same way every round. Repeating a failed step changes nothing, so a helper
that only says "retry" is one more round of that loop. Forgeloop is attended only ([ADR-0110](0110-forgeloop-is-attended-only.md)): nothing
may start from a model's answer ([ADR-0084](0084-follow-ups-the-agent-proposes.md)).

## Decision

* **Diagnose on a press.** *Find the cause* on a failed run's page asks a cheap model once (`tier: fast` of the factory's own provider,
  a plain text call like the planner's). It is never asked on its own, never on a step that passed, never for a run the person
  cancelled, at most **three times per run** and **once per failure**.
* **What it is told** (`buildDiagnosisPrompt`): the failure, the failing step and the end of what it wrote, the task, the step list, the
  earlier failures of the same factory and, under "Already tried (do not repeat)", every earlier diagnosis and fix with whether it settled
  the failure. All of it goes in as `<data>` blocks, scrubbed of secrets, with template braces defused and the closing tag removed.
* **What it may answer** (`shared/manager.ts`): one JSON object. The cause and the action are fixed words; anything else becomes
  `needs-person`. There is no "skip" action. A `fix-and-retry` without instructions becomes `needs-person`; a plain `retry` stands only
  for a `transient` cause. Text is cleaned (control characters, `{{` defused) and capped.
* **The fix is a person's press.** *Fix and retry* shows the instructions (editable) and calls `failures.applyFix`, which resumes the
  run with the failing step told what to change. The text travels the path a reviewer's rejection takes (`answeredReview` → `{{feedback}}`,
  or the standard feedback block), rendered single-pass, so it is data. Steps that passed are kept (ADR-0113); the step runs on the
  factory's **own model**, not the cheap one. `runs.resume` still takes only a run id: the renderer cannot send feedback through it.
* **One fix per failure.** `mayFix` refuses a second fix, a fix for a step a model does not write (a command, a loop), and any fix when
  the same failure (same signature, same factory) came back after an earlier fix and nothing settled it. Then a person decides. The ledger
  records the fix (`fix.resumedRunId`); a later successful run closes the failure.
* **Change the step** is offered as text and a link to the steps; nothing is edited for the person.

## Consequences

* A diagnosis costs one cheap call (about 5 to 15 thousand input tokens); a fix costs one step plus the re-check. Passing runs cost
  nothing. The diagnosis is not counted against the finished run's budget; the cap of three per run and the capped prompt bound it.
* Not part of this change: the model reading the factory with tools (it gets the fixed bundle above; Forgeloop's MCP tools serve ACP
  agents only). The Autopilot edition applying a fix by itself is [ADR-0120](0120-the-edition-manager-retries-a-failed-task-once.md).
* Tested in `tests/manager.test.ts` (rules), `tests/manager-service.test.ts` (service with a fake provider) and
  `tests/manager-engine.test.ts` (through the real engine: a refused step, a diagnosis that starts nothing, a resume whose prompt carries the fix).

## Alternatives considered

* **A manager that watches every step**: 50 to 180 calls per run, 10 to 35% more on every run, passing ones included.
* **Retrying the step as it was**: what the loop already does.
* **Letting the diagnosis start the fix**: the ADR-0110 rule says a person presses.
