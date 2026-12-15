# ADR-0134: A task's app runs from its worktree on a press

* Status: Accepted
* Date: 2026-12-15

## Context

In Forgeloop Autopilot a task works in its own worktree for an hour or more. Until its pull request opens, the person has no easy way to
see what it has built so far: the files are in a folder under the app's data directory, and the edition had no "Run the app" of its own.
The assisted app runs a project's app from the project folder (ADR-0065), but its configuration (`Project.runApp`) is set in the assisted
app's UI, and in the edition it would also switch on the "Run the app and capture it" check in every task run. That check adds time to
runs; this need is a person looking, not a check.

## Decision

* The project setup gains an optional `app` (`EditionProjectConfig.app`): a command line and an address. A blank command means "not set".
  The setup prefills nothing on its own: it shows what `suggestAppRun` found in the project and the person presses *Use it*. Runs never
  read `app`.
* The task page has a *Run the app* button. `taskApp.start(projectId, taskId)` runs the saved command in the worktree of the task's stored
  run (the fix run's if there is one). The window only names the task: the folder, the command and the address all come from the store.
* It goes through the same `AppRunManager` as ADR-0065: the command is split into a program and its arguments (never a shell), the address
  is loopback only (`appIssues` on save and again on start; `host.openExternal` checks it once more), the child gets the allow-listed
  environment. The server is kept under its own key (`task-app:<projectId>`), so it never reuses or replaces the server of a run's own app
  check, and `refuseReuse` is set, so a server Forgeloop did not start for this task (the person's own, another worktree's) is never
  presented as this task's app.
* One task's app per project at a time: starting another task's stops the first.
* The server stays until the person presses *Stop the app*, and is stopped before the task's worktree is removed, when a run of the
  project starts whose own app check uses the same address, and when the app quits.
* It may run while the task works: the dev server sees the files as the task writes them.
* Pressing *Run the app* executes what the task wrote in the worktree (scripts in `package.json`, config files): the same exposure as
  the baseline checks that already run there, and the press is the person's consent. Nothing starts it without a press.
* A refusal before the process starts (the address already answers, the program is not found) reaches the person as an error,
  never as a silent return to "Run the app".

## Consequences

* The person can see the work so far at any point, without a pull request and without a run step that costs tokens.
* `EditionProjectConfig.app` is edition state: machine-local and never exported, like the rest of `edition.json`.
* `AppInternals` exposes `appRuns`, so an edition can start a server through the same manager (and the same quit path).
* Tested in `tests/edition-task-app.test.ts` (folder, key, `refuseReuse`, one per project, open and stop only its own, giving way to
  a removal and to a run) and `tests/edition-api.test.ts` (the setup refuses a non-loopback address on the core and on the mock).

## Alternatives considered

* **Use `Project.runApp`.** One place for "how to run this app", but it switches on the UI check in every run, which is exactly the
  extra time the person complained about.
* **Run it from the project folder.** That shows the integration branch, not what the task did.
* **Only when the task is stopped.** Safer against a clash with a run's own app check, but the point is to look while it works; the
  separate key, `refuseReuse` and giving way to a run cover the clash.
