# ADR-0152: What a test run wrote is not part of the change

* Status: Accepted
* Date: 2026-12-17

## Context

A task left 21 PNG baselines in its pull request, for pages it never touched. The model had run the project's whole end-to-end suite
while it worked (ADR-0151 lets it). The visual spec had no saved screenshots, so the runner wrote new ones from this machine's fonts and
screen. The pull request commits every pending file, untracked ones included, so those pictures would have become every later run's
reference. The model said in its answer that the folder was not part of the change and that it could not delete it. The task coverage
listed the folder under `extras` in two rounds. Extras only warn, so nothing took the files out.

## Decision

* **The guard that runs before every reviewer** (`guardChanges`, ADR-0126 and ADR-0140) also puts back what a test run wrote
  (`testArtifactReason`, `editions/autopilot/shared/review-fix.ts`). It does this on every task, whatever the labels say. Only files the
  task **added** are considered.
  * Anything under `test-results/`, `playwright-report/`, `blob-report/`, `coverage/` or `.nyc_output/` is removed, when that folder sits
    at the top of the worktree or right below a folder with its own `package.json`. Deeper, a folder with that name is the project's code.
  * A new baseline under `<test>-snapshots/` (only when `<test>` is a test file name, `*.spec.*` or `*.test.*`), `__snapshots__/<test>.snap`
    or `__screenshots__/<test>/` stays only when `<test>` is part
    of the change. A baseline in `__image_snapshots__/`, which names no test, stays only when the change touches a file in the same folder.
  * A baseline that already existed and changed is left alone, because a change to a screen may change its picture.
* `gitRevertProtected` gives its callback the whole change (`ChangeContext`: added or not, every changed path), so a rule can look at a
  path's neighbours. Existing callers ignore the new argument.
* The model is told, next to the commands it may run (ADR-0151), to run only the test files its change adds or touches, never a whole
  end-to-end suite.

## Consequences

* A task that adds a visual test keeps the baseline it wrote for it. A person still has to look at it before it is merged.
* What was taken out shows up as `artifact.refused` events, like the protected files.
* The rule reads folder names. A runner that writes somewhere else is not caught. The names are in one place and tested, including
  project folders that only look like them (`src/features/test-results/`, `fixtures/db-snapshots/`).
* The guard runs before each reviewer, not before the pull request. When a task's plan has only the project checks and no reviewer,
  whatever the checks themselves write reaches the commit. Calling the guard before the pull request step too is a separate engine change.

## Alternatives considered

* **Commit only the files the model says it changed.** Rejected: the model's list is hostile text, and in-place edits are not listed.
* **Remove every untracked file before the pull request.** Rejected: new source files are untracked too.
* **Make extras block.** Rejected: extras exist so that taste and unchecked parts never fail a review (ADR-0116).
