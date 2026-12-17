# ADR-0150: Checks that fail on the base are not the task's, and get a task of their own

* Status: Accepted
* Date: 2026-12-17
* Builds on: [ADR-0085](0085-project-autopilot.md) (verification by category), [ADR-0113](0113-resume-continues-inside-loops-and-groups.md) (resume), [ADR-0120](0120-the-edition-manager-retries-a-failed-task-once.md) (the manager), [ADR-0126](0126-files-an-agent-may-not-change-are-put-back-before-review.md) (protected files), [ADR-0139](0139-a-task-is-checked-against-what-it-depends-on-before-it-starts.md) (dependencies), [ADR-0140](0140-the-autopilot-edits-its-own-worktree.md) (command access)
* Narrows: [ADR-0098](0098-commands-and-environment-files-of-a-worktree.md) for the one case below (a fixer script), and the all-or-nothing rule of the project checks

## Context

A task of a real project (MR-007 of a small web app) passed every check when run by hand: 600 of 600 unit tests, the build and 37 of 37
end-to-end tests. The Autopilot still failed it, ended without a pull request and started a second run that failed the same way:

* `Project checks` ran `lint && typecheck && format:check && test && build` as one line. On the integration branch, with no change at
  all, `format:check` already failed on 37 files; with the task it failed on 42. Because of the `&&`, the tests and the build never ran.
* The verdict of a check was only "passed" or "failed", so a failure the base already had counted like one the task made.
* The manager (ADR-0120) cannot tell that a failure comes from the base, so it retried once.
* The task's own commands were refused eight times (`commands.unmatched`): the project's end-to-end script is not one of the
  verification's checks.

Whatever the task does, none of that can pass. The Autopilot must not stop on what is not the task's, and must not make a person fix it.

## Decision

* **The checks run apart.** `baselineCommand` writes one script (`shared/base-checks.ts`) that runs each check on its own, the
  formatter and the linter last, and prints a block of `::check <name> <code>` lines just above the engine's `exit code` line. The
  script's own exit code is 0 only when every check passed, so everything that reads the engine's line works as before. One check
  runs as it is. Output is hostile: only the contiguous block above the engine's line counts, and a name seen twice takes the later line.
* **The base is measured first.** An autopilot task factory starts with a command step, `base-checks`, that runs the same checks in the
  fresh worktree before anything changes. Dependencies are installed when the worktree is made, before the first step. A fix run replays
  a stored measurement through a step that prints only fixed names, whole numbers and safe relative paths.
* **The verdict of `baseline` compares** (`compareChecks`, called by the loop and by the slice loop):
  * passes when the base passed: the task must pass it;
  * failed on the base and is a formatter or linter (mechanical): counts only the files that are new in its list (`[warn] path` of the
    formatter, the stylish report of the linter, cut to 200 safe relative paths). A list readable on one side only cannot be compared and
    is the task's. Neither readable: the base's, shown as a warning;
  * failed on the base and is a test, a typecheck or a build: the task cannot make it pass. The finding starts with a fixed phrase
    (`INHERITED_PREFIX`) that the lifecycle reads.
  * No measurement means the old rule, everything must pass.
* **A task of the app's own puts the base right.** When a run fails because of such a finding (`PrerequisitePort.blocking`, read from the
  stored run), or a pull request's checks fail while the run measured failures on the base (`measured`) and no fix was spent yet, the
  task goes to the new phase `waiting-prerequisite` instead of `blocked`, and the manager is not asked.
  * The prerequisite is a task row (`TaskRow.prerequisite`, id `PREREQ-<check>`, fixed title, size S) that has **no place in a tracker**:
    nothing is created, moved or commented there for it, and the scheduler starts it first, from the row. That keeps the Obsidian
    rule (a created note has no status and no assignee) and every tracker's rules as they are. The task that waits says so in a comment
    in fixed words.
  * One prerequisite per project and check, shared by every task that waits for it. A prerequisite never makes another. At most three are
    open per project.
  * Its factory does not measure the base: all of its checks must pass. It may run the project's own fixer scripts (`format`,
    `format:write`, `lint:fix`, found with a `format:check` beside them, `ProjectCommands.fixers`), which no other task may. Its
    pull request and merge follow the same rules as any other: the merge gate, `branch-guard`, and a person's Approve unless the
    project has `mergeWithoutApproval`. Protected files are still put back before review (ADR-0126); the title asks to leave them alone.
  * When every prerequisite is merged the waiting task goes back to work (`decideResume`): a task with an open pull request has the base
    brought in and its checks run again; one without starts again in a new worktree from the new base, because what it measured on the old
    base is not true any more (resume would reuse the stale measurement).
  * When a prerequisite ends blocked (it could not fix the check), the waiting task starts again with those checks taken as failing on
    the base (`acceptedInherited`): they are not run, and its pull request says so. The merge gate still wants green checks.
  * At most three automatic returns per task (`MAX_RESUMES`). The next impediment blocks it with fixed words and asks a person. A person's
    Resume gives the three back, and on a waiting task starts it again now.
* **The pull request says what was already failing**, in fixed words with check names and file counts (`checksFailingOnTheBase`).
* **The project's own test scripts may run** while a task works: `test:*` and `e2e*` scripts of `package.json`, except any name that
  writes, updates, watches, opens a window or a debugger (`ProjectCommands.extraTests`). They are not checks of the verification. How they are found was widened by [ADR-0151](0151-test-scripts-are-found-by-what-they-are-and-the-model-is-told-what-it-may-run.md).

## Consequences

* A broken base no longer blocks every task: a format failure on the base is a warning on the pull request, and a failing test, typecheck
  or build makes a task of its own that runs first.
* Cost: the checks run once more at the start of each task, and a task that waits for a prerequisite and had no pull request starts again.
* `loop.ts` reads the `base-checks` step by id. A factory without that step (a template run, a fix run without a replay) keeps the
  old rule.
* **An unstable check is retried once.** When a verification fails and the checks it failed on pass when run again in the worktree
  with nothing changed (`PrerequisitePort.passesAgain`), the run goes on with a resume, once per task (`flakyRetries`). A second failure
  blocks as before. The manager is not asked in between.
* **Two buttons on a waiting task:** *Start again now* (the existing Resume, which gives the three returns back) and *Go on, the base
  is known to fail* (`work.acceptInherited`, the same path as a stuck prerequisite).
* What this does not do: a repeated failure that comes from outside the task when neither the base nor a second run shows it (a module
  the task does not own) is still the task's, and ends as before. A prerequisite that keeps an unmergeable protected file red is left to
  the stuck path above.
* Tested in `tests/base-checks.test.ts`, `tests/prerequisites.test.ts` and `tests/edition-orchestration.test.ts`.

## Alternatives considered

* **Create the prerequisite in the tracker as a ready task for the Autopilot.** Rejected: a note created by the app has no status and no
  assignee (ADR-0109), and intake needs the assignee; relaxing that is a security change nobody asked for.
* **Count a failure the base already has as a pass.** Rejected for tests, typechecks and builds: a task that makes them worse would pass.
* **Resume the failed run after the base is fixed.** Rejected: the stored measurement of the old base would make the verification fail again.
* **Let the model say that a failure comes from outside the task.** Rejected for now: it is hostile text, and the base measurement is
  evidence the app can check itself.
