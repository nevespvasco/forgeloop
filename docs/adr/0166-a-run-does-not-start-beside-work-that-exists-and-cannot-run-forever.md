# ADR-0166: A run does not start beside work that exists, and no call runs forever

* Status: Accepted
* Date: 2026-12-21

## Context

In a recorded comparison the autopilot saw another branch for the same task, decided to ignore it, and opened a second pull request that conflicted with the first in 16 places. The same run had no limit on the turns of one call: a build took 155, and nothing would have stopped 1,500.

## Decision

* **Existing work stops a run.** Before a run starts, the local branches are read (`gitLocalBranches`). A branch that is not the autopilot's own (`autopilot/…`) and whose name carries the task's id as a whole word (`shared/parallel-work.ts`) fails the start with a message in fixed words naming up to three branches. The label `autopilot:ignore-existing-branches`, exact, starts the run anyway. Only names are read, never the branch's content, and a name is shown only when it is plain. Open pull requests on the host are not read here.
* **A turn limit per call, as a guard.** `Step.maxTurns` becomes `--max-turns` for the Claude CLI (`maxTurnsArgs`, after the effort flag, never over one the provider's own arguments set). The edition sets 250 for building, 80 for fixing, 60 for planning, 40 for reviewing and 30 for reading: well above the recorded runs. When a call reaches it the CLI reports an error and the step fails with that message; the run can be resumed. It is not a budget.

## Consequences

* A task whose branch exists for a good reason needs the label. A stuck or unfinished branch of the same task must be closed first.
* Reviewers that really need more than 40 turns fail; that is a signal, not a normal case.
