# ADR-0125: A wall-clock limit for each kind of model step

* Status: Accepted
* Date: 2026-12-13
* Builds on: [ADR-0075](0075-scanning-skill-content.md) is not the source; the silence limit lives in `core/providers/process.ts` and [ADR-0031](0031-cli-providers-may-edit-the-project.md) describes CLI providers.
* Builds on: [ADR-0031](0031-cli-providers-may-edit-the-project.md) (CLI providers); the silence limit is in `core/providers/process.ts`.
## Context

The only time limit on a model step was the CLI provider's, and it is a limit on silence: any output restarts it, and it stops while a
question waits for a person. An agent that keeps writing and never gets anywhere is never silent, so on a run nobody watches (a
scheduled run, a CI run, an Autopilot task) one step could go on for hours. A command step has its own `timeoutSec`; a model step had
nothing. Writing a change also takes much longer than reading one, so one number for both would be wrong for one of them.

## Decision

* **A step may set `maxDurationSec`** (60 s to 24 h): how long one model call of that step may take on the wall clock. When it runs
  out the call is stopped and the step fails with `Timed out: this <kind> step ran for more than <limit> without finishing, so it was
  stopped.` Each retry of a transient error gets a fresh clock.
* **Defaults by kind, for runs nobody watches** (`shared/step-time-limits.ts`): an hour to write (`generate`, `refine`, `test`,
  `document`, `custom`) and a quarter of an hour to read or plan (`review`, `plan`). A run a person watches has no default limit: they
  can stop it. A step's own value wins on either kind of run. Command, device and pull-request steps are not model calls and keep their
  own limits.
* **The clock stops while a person is asked** (a question from the agent, a command or edit permission) and goes on when they
  answer, as the silence limit does.
* The step fails like any failed step: the verify loop, Resume (ADR-0113), the failure ledger (ADR-0118) and the manager (ADR-0120)
  treat it as they treat any step failure. Work the agent had already written to the worktree stays there.

## Consequences

* An Autopilot task can no longer spend an unbounded time in one step; a long task is cut into slices (ADR-0117), each with its own
  clock.
* A question the agent asks through Forgeloop's own `human_ask` tool is not paused (it comes through another path); on an unattended
  run it is refused anyway (ADR-0056).
* Tested in `tests/step-time-limits.test.ts`: the defaults, a call that never finishes, one that finishes in time, an attended run with
  no limit, and a question that waits ten minutes against a one-minute limit.

## Alternatives considered

* **One limit for the whole run**: a long task would starve its last steps.
* **A limit per project in the Autopilot setup**: the field on the step allows it later; the defaults come first.
