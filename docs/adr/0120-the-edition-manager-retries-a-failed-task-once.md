# ADR-0120: In Autopilot the manager may retry a failed task run once

* Status: Accepted
* Date: 2026-12-13
* Builds on: [ADR-0119](0119-a-manager-finds-the-cause-and-fixes-once.md). The assisted app is unchanged ([ADR-0110](0110-forgeloop-is-attended-only.md)).

## Context

In Forgeloop a person presses *Fix and retry*. Forgeloop Autopilot works through tasks on its own, and a task whose run fails is blocked
until someone resumes it. Many of those failures are a step that needs different instructions, which is what the manager finds.

## Decision

* **A project switch, `managerActs`**, off by default and machine-local like the rest of the edition's configuration. Nothing changes
  for a project that does not switch it on: the task is blocked as before.
* **Where it acts**: only when a task's own run ends `failed` (`lifecycle.onRunFinished`), before the task is blocked. Not for a fix run
  of failing checks, not for a run the person cancelled, not for a task paused or already blocked.
* **One go per task** (`TaskRow.managerFixes`). The run it starts is the same run resumed (ADR-0113): steps that passed are kept, the
  worktree stays, the trigger stays `autopilot`. If that run fails, the task is blocked and the manager is not asked again.
* **It uses the same rules as a person's press** (`ManagerPort` in `services.ts` → `failureManager.diagnose` and `applyFix(…, 'manager')`):
  a diagnosis is asked once; only `fix-and-retry` starts anything; `mayFix` still refuses a step a model does not write and a failure
  that came back after an earlier fix. `retry`, `change-the-step` and `needs-person` block the task with the manager's fixed reading.
* **Nothing the model wrote reaches the tracker.** The comment says that the run failed (the engine's own error), the manager's reading
  as one of the fixed cause labels, and that the details are in the run's history. The diagnosis text stays in the app.
* The ledger records the fix with `by: 'manager'`, so a later look can tell who started it.

## Consequences

* A failed task costs one diagnosis (cheap tier) and, if it fixes, one step plus its re-check on the factory's own model, once. A
  project that leaves the switch off costs nothing.
* The manager does not change what the autonomous run may do: the resumed run is bound by the same frozen policy, budget and
  branch guard as the first one ([ADR-0094](0094-nothing-in-production-and-a-fixed-spine.md)); it never merges, pushes or approves.
* Tested in `tests/edition-orchestration.test.ts` (off by default, once per task, gives up or throws, fixed-label comment).

## Alternatives considered

* **A fix per signature per task**: stricter is simpler here; a second failure is a person's.
* **The manager also starting fix runs for failing checks**: those already have their own loop and limits (ADR-0104).
