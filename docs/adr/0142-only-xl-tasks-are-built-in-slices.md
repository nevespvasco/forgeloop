# ADR-0142: Only XL tasks are built in slices

* Status: Accepted (narrows ADR-0117)
* Date: 2026-12-17

## Context

ADR-0117 built L and XL tasks in slices, and ADR-0133 gave every slice pass its own conversation. In a measured L task (a list kept for
later, about 16 files), the three slice passes wrote about 151 K tokens of cache and reread about 4.4 M, roughly two thirds of the
task's cost on the strong model, and the run took longer than one pass by the same model on the same task. Each fresh conversation
pays its fixed start again (system prompt, tools, project map) at the cache-write price. The context an L task needs fits in one
conversation well under the hand-off threshold (`HANDOFF_SHARE`, ADR-0133), so slicing bought nothing it needed.

## Decision

Only XL tasks are cut into slices (`SLICED_SIZES` in `core/editions/autopilot/factory-builder.ts`). An L task is built in one implement
pass, like S and M, with the readers' map when they ran. Sessions stay by phase (ADR-0132): the implement phase is one conversation,
the fix rounds of the verify loop continue one conversation, reviewers and tests start fresh to judge with clean eyes, and an XL slice
pass still starts its own conversation. A conversation that grows past the hand-off threshold still starts a new one with notes.

## Consequences

* An L task makes fewer calls and writes the cache once in its implement phase instead of once per slice.
* A large L answer is no longer cut into small files by the slice rule; reviewers read one larger change. If that hurts, the size
  judgment is what to tune (a task that needs slicing should be XL), not this rule.
* Tested in `tests/edition-factory.test.ts` and `tests/autopilot-dependencies.test.ts`.

## Alternatives considered

* **Slicing L in one shared conversation.** Keeps the cut into small files but the context grows with every slice, which is what
  ADR-0133 moved away from.
* **Changing the size thresholds instead.** The judgment is a model score; moving its cut-offs shifts every size at once. Kept as it is
  for now and left to measure.
