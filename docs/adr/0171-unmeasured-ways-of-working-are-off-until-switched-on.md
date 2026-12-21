# ADR-0171: Unmeasured ways of working are off until switched on

* Status: Accepted
* Date: 2026-12-21

## Context

Several changes could make a task cheaper or faster, but none was measured on this pipeline, and the rule for the edition is that a
change adds no model call, token or run time by default.

## Decision

A project has one `experiments` object, every field off by default, shown in one section of its setup:

* `leanReviewers`: reviewers get none of the project's skills.
* `lowEffortBuild`: the step that builds runs at low effort.
* `testMap`: the implement step is told which existing tests import which files, listed by code from relative imports
  (`shared/test-map.ts`; plain paths only, since the list is written into a prompt template). It adds a few prompt tokens.
* `freeSlotWhileChecking`: a task that only waits for its pull request's checks holds no slot.

Two changes cost nothing and are on: without the judgment service a task's size may come from one of the labels
`autopilot:size-s`, `-m`, `-l`, `-xl` (two that disagree mean L), and a task that lists no acceptance criteria says so in a fixed line of
its pull request. Neither blocks a task.

## Consequences

* A switch that proves itself is made the default by a later decision; one that does not is removed.
* `freeSlotWhileChecking` raises spend per hour, never spend per task, and a failing check then competes with the next task.
* The test map misses path aliases and tests in languages without relative imports.

## Alternatives considered

* **One switch per change in the top-level config.** More settings that each look permanent.
* **Making them the default and watching.** The review evidence that would show a loss is exactly what has not been measured.
