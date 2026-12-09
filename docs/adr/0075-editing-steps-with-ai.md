# ADR-0075: Editing steps with AI: add or change one place in a flow

* Status: Accepted
* Date: 2026-12-09

## Context

"Add steps with AI" ([ADR-0047](0047-one-way-to-start-names-are-unique-and-editable.md)) always started from the whole task: the
box was filled with the factory's task, the model never saw the steps already there, and the answer could only be added at the end
or replace every step. Missing one step meant retyping a wish and redrafting a flow that was already right.

## Decision

* **`planner.editSteps`** takes a short instruction, digests of the top-level steps (title, kind, prompt cut to 1500 characters),
  a place, and optionally the task as background. The place is `insert` after a position (or at the start) or `change` one step.
  It returns un-saved steps: one to three for an insert, exactly one replacement for a change. Nothing is applied by it.
* **The model sees positions, never ids** (`s1`, `s2`, …). A condition it writes may name an earlier step by that label or
  `previous`; the app maps the label to the real id and drops a condition on a step that does not come before (as for a proposed
  setup). Everything the model returns goes through the same parsing as `proposeSetup`: model kinds only, capped, fresh ids,
  skills limited to the ones that exist, the engineer system prompt.
* **The dialog is for a change, not a redraft.** From the Steps tab, with steps present, it opens with an empty box ("What's
  missing?"), a position picker and a switch for using the task as background (the task is not shown). A step's `…` menu has
  *Add a step after this with AI…* and *Change this step with AI…* for top-level steps. *Redraft the whole flow instead…* opens
  the previous dialog, which is unchanged.
* **A change keeps the step's id and skipped state**, so later conditions that name it keep working; the user sees the old and the
  new text side by side and accepts or discards. An insert can be ticked per step. Both are one undoable change; undo does
  nothing if the steps changed since.

## Consequences

* Adding or changing one step is one sentence; the rest of the flow is untouched.
* More of the user's prompts go to the model than before (digests of their own steps), but to the same provider they chose, bounded
  and as data. The request is validated: empty or over-long text and a place that does not exist are refused before any model call.
* Nested steps are not offered for an edit: the place is a top-level position.
* Tested in `tests/planner-edit-steps.test.ts`, `tests/renderer-setup-change.test.ts` (`applyStepEdit`), `tests/api-contract.test.ts`
  (both adapters) and the e2e smoke.

## Alternatives considered

* *Keep one dialog and pre-fill it with a diff prompt:* rejected; it keeps the confusing pre-filled box and still cannot target one place.
* *Send the whole task and all steps every time:* rejected; the task is optional background, and prompts are cut.
