# ADR-0117: Large Autopilot tasks are built in slices

* Status: Accepted (narrowed to XL by ADR-0142)
* Date: 2026-12-13
* Amended by: [ADR-0133](0133-the-engine-keeps-the-slice-ledger.md) (the engine keeps the ledger of slices; a pass gets its slice and short notes, not the last answer)

## Context

A task of size L or XL was built in one answer: the model wrote everything, often one very large file, and then every reviewer had to
judge the whole change at once. The change outgrew what a prompt holds (ADR-0115) and a failing review could only send the whole
change back for another rewrite. The official guidance for long-running agents is to build one increment at a time, check it, keep
notes of what is done outside the model's head, and judge the finished whole at the end.

## Decision

* For tasks of size `L` or `XL` the task factory (`buildTaskFactory`, `core/editions/autopilot/factory-builder.ts`) replaces the single
  `implement` step with two steps:
  * `slices`, a plan step on the middle tier, that cuts the task into 2 to 6 slices, each small enough to be read whole (a long
    document becomes one small file per slice plus an index);
  * `build`, a loop (at most `MAX_SLICES` passes) of `slice` and `slice-check`. Each pass builds the next slice that is not done,
    reads the notes of the last pass and the output of the project's tests, and ends with a "Done so far" list. The project's own
    checks run after every pass (`slice-check`, the same command as `baseline`, never templated). The loop stops when a pass writes
    `SLICES-COMPLETE`, or at the limit.
* The verification loop then looks at the whole change as before, with the readers of ADR-0115. The readers' notes (`explore`) go to the
  `slice` step. Sizes `S` and `M` are unchanged.
* The text of a slice is model output: it is only ever a prompt variable (`{{steps.slices.output}}`), never a command and never a path.

## Consequences

* Each pass sees one slice and the notes of the last, not the whole task again, so a prompt stays small and a failed pass only repeats
  that slice (Resume goes on inside the loop, ADR-0113).
* A large task costs one planning call and up to six build passes instead of one build call. The tests of the project run after each.
* Not done: a model review of each slice and a commit per slice. A slice is judged by the project's tests, the whole change by the
  verification loop; per-slice commits need a branch-guarded step kind that does not exist yet.
* Tested in `tests/edition-factory.test.ts`.

## Alternatives considered

* **Several tasks in the tracker** (Task #1a, #1b…): simple, but several pull requests and no review of the whole.
* **`for-each` over the slices**: its copies run side by side, it refuses containers inside, and slices that depend on each other need an order.
