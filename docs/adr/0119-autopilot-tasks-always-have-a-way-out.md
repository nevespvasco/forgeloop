# ADR-0119: Autopilot tasks always have a way out

* Status: Accepted
* Date: 2026-12-13

## Context

An audit of the Autopilot edition's task life found places where a task could wait for ever, or ask the same question every minute, without any
counter or limit: a task put back in the queue was handed the finished run of its last attempt; a run that ended while the app was closed left its
task `working`; a title longer than a row can hold made every scheduler pass throw; `make install` was run unattended as if it installed dependencies;
two passes over the same pull request could run at once; checks that never finish and a fix that changes nothing had no end.

## Decision

* **A new attempt is a new run.** `TaskRow.attempt` (additive) is part of the request id (`taskRequestId(project, task, attempt)`; attempt 0 is the id
  runs have always had). A task that goes back in the queue gets the next attempt, and the source is moved back to a ready state when the agent still owns it.
* **A `working` task whose run has ended is read from the run** after a two-minute grace (a lost event, the app closed). A run that is gone blocks the task
  with a way out (Resume).
* **One reconcile at a time.** The timer and "evaluate now" share one pass; each row is read again before it is judged; "evaluate now" respects the pause.
* **Waits end.** Checks pending for six hours block the task for a person (`pendingSince`). A conflict that cannot be brought in counts as an attempt, a
  failure to fetch has a longer limit. A fix run that ended well and left the head unchanged blocks at once (`fixFinished`: only after the app has
  committed and pushed what the fix made).
* **The gate never mixes commits.** If the checks and the review report different heads, the task waits for the checks of the new one.
* **Resuming a blocked task with a pull request** makes the draft ready again (`markReady`) and clears what counted against it.
* **Text from a tracker is cut to what a row holds** in the store, for every caller.
* **`make install` is never run.** Only a Makefile target named `deps` or `setup` is an install.

## Consequences

More tasks end in a clear Blocked with a reason instead of waiting. A task that goes back in the queue and starts again is a new run in the usage history (the
older attempts still count for the task). Not done here: starting a verification run for a commit nobody pushed through the app (the gate still waits), reading
the screenshot server's owner (ADR-0065), and the engine-level fixes (`{{files}}` per round, a device failure as a verdict), which change `src/core/engine`.
