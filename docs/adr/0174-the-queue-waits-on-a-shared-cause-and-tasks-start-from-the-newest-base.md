# ADR-0174: The queue waits on a shared cause, and tasks start from the newest base

* Status: Accepted
* Date: 2026-12-22

## Context

Three things made the Autopilot go wrong while nobody was watching.

* A task's worktree was cut from the local integration branch. Merges happen on the host, so unless a person pulled, a task could start
  without the work merged before it.
* A cause shared by every task (an expired login, a daily limit, a missing environment key, a failing install) blocked the ready tasks
  one after another, each with a comment in the tracker and each needing a person.
* The pause switch lived in memory, so opening the app again started the work a person had paused.

## Decision

* Before a task's worktree is cut, the app **fetches** the project's own remote. No local branch moves. A base branch name then stands
  for the local branch or the remote's copy, whichever holds the other; when they have diverged the remote wins for an autopilot task,
  and the local branch for a person's own worktree. Where a branch left its base is the newest of the merge bases with both, so what was
  merged since is never taken for the agent's change (ADR-0126, ADR-0164). A fetch that fails starts nothing.
* A **shared cause holds the queue** instead of blocking tasks. A project's setup (`config` errors, including a failed install) holds
  that project; the provider or a daily limit holds every project. A task that could not start goes back to the queue, and its tracker
  state back to ready. A task whose run failed for such a cause goes back to the queue when it left no file changed (its worktree and
  branch are removed), so the same task is the one that tries again. With changes to keep, it is paused where it stopped, marked
  `held`, so that tasks depending on it wait instead of asking. The hold is in memory, lasts 15 minutes, and is cleared by *Evaluate now* and by *Resume*.
* The **pause switch is kept** in `edition.json` and restored before anything starts.
* A line that starts with "requires" no longer turns every key-shaped word into a dependency, and a list under a heading such as
  "Blocked by" is read.

This extends the fetch of ADR-0106 to the start of a task: a fetch that no person pressed, from the project's own remote only, with the
same hardened flags as ADR-0032.

## Consequences

* Starting a task needs the remote. Offline, the queue waits and says why.
* A missing key or a broken install no longer moves tickets to Blocked; the reason shows on the Work page, and the task starts by
  itself once the cause is gone.
* Only a task's own run holds the queue. A provider limit during a fix run is handled as before.
* While a setup cause lasts, each new try may move the ticket to the taken state and back to ready.
* A paused task still needs a press of Resume. Resuming it by itself is not part of this decision.
* A cause the app does not recognise still blocks the task, as before. It is recognised by the error's code or by the app's and the
  providers' own wording (`shared-cause.ts`, tested in `autopilot-shared-cause.test.ts`).

## Alternatives considered

* **Pulling the local integration branch:** it moves a branch the person owns and fails when they have work on it.
* **Stopping after two identical failures:** spends a second failing run to learn what the first one already said.
* **Keeping the hold on disk:** opening the app again is a good moment to try again.
