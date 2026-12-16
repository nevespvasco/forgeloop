# ADR-0138: A task starts again, once, from the branch its work is on

* Status: Accepted
* Date: 2026-12-16
* Changes: [ADR-0094](0094-nothing-in-production-and-a-fixed-spine.md) (work starts from the integration branch). Keeps:
  [ADR-0095](0095-merging-on-the-integration-branch-only.md) (merging only into the integration branch).

## Context

Autopilot cuts every task's worktree from the integration branch. A task can be about code that only exists on another branch that has
not been merged yet: a task written against a feature branch, or one that builds on another task's open pull request.

That happened on a real run. The task changed a navbar that only existed on an unmerged feature branch. The implement step saw it and
said so in prose, then copied that branch's files into a worktree cut from `develop`. Those files import modules `develop` does not
have, so every verify round failed on the same missing files. The fix step can never close that gap: the run spends its rounds and its
fix attempts, then blocks. The manager ([ADR-0120](0120-the-edition-manager-retries-a-failed-task-once.md)) cannot help
either: it resumes steps in the same worktree, so the base stays wrong.

Autopilot works without a person. It should notice this by itself and start from the right place, without asking.

## Decision

* **The implement step reports a wrong base in a fixed block, and stops early.** The autopilot factory's implement step gets a step
  flag, `reportsBase`, set only by `factory-builder.ts`. Its prompt says: if the code the task is about is not on this branch, write no
  files and answer with one `base-check` block naming the branch and up to 20 paths that are missing here. The block is model output,
  so it is hostile: it goes through a parser in `shared/` (JSON only, branch and paths length-capped, control characters removed,
  paths relative and normalised, anything else dropped). A valid block ends the run as `failed` with a fixed error prefix
  (`WRONG_BASE_PREFIX`), before the verify loop runs. An unreadable block is ignored, and the run goes on as today.
* **The app checks the claim with git, never trusts it.** In `lifecycle.onRunFinished`, before the manager or the block, the edition
  checks the named branch through `core/git.ts` (`execFile`, `--` before paths, validated ref name). It uses only refs already on
  this machine: no fetch is started for this ([ADR-0032](0032-pulling-from-a-git-remote.md)). The branch is accepted only if all
  of these hold:
  * it exists as a local branch or a remote-tracking ref;
  * `assertNotProd` accepts it with the action `worktree`;
  * it is not the integration branch, and not `autopilot/screenshots`;
  * it is not already merged into the integration branch (`merge-base --is-ancestor`);
  * at least one named path is missing on the integration branch and present on that branch.
* **A confirmed branch starts the task again, once.** The task's run is replaced by a new one: a new worktree cut from that branch,
  a new task branch, and the same factory. The old worktree is removed. The task row records `baseBranch` and `baseMoves` (at most
  1). The comment on the source uses fixed wording and names only the checked branch: "Started again from `<branch>`: the code this
  task changes is not on `<integration>` yet."
* **One base per task, read in one place.** A helper `taskBase(row, config)` returns `row.baseBranch` when it is set, and the
  integration branch otherwise. Everything that compares the task's work with "the base" reads it:
  * the run's worktree and `{{diff}}`: `factory-builder.ts` sets `workspace.baseBranch`, so reviewers see only the task's change;
  * the protected-files revert ([ADR-0126](0126-files-an-agent-may-not-change-are-put-back-before-review.md)): it reads the same
    `workspace.baseBranch`, so a stacked task keeps the lockfile and CI changes of the branch below it;
  * the diff kept as evidence for the merge gate (`recordEvidence`);
  * bringing the base into the pull request branch (`updateBranch`), and the conflict reasons that name it;
  * the fix factory for failing checks and review comments, which runs in the task's own worktree.
* **The pull request targets that branch, and Autopilot does not merge it.** A stacked pull request keeps the diff to the task's own
  change. `decideMerge` still requires the integration branch as the base (ADR-0095 is unchanged), so the pull request waits.
* **Autopilot moves the pull request onto the integration branch when the branch below it has landed.** Autopilot already follows the
  pull request. When it does, it asks the host whether the stacked base is fully contained in the integration branch (`compare`
  says `behind` or `identical`). If so, it sets the pull request's base to the integration branch through the existing write path,
  clears `row.baseBranch`, and brings the integration branch in. The base can only ever move to the integration branch. From then on,
  the normal merge gate applies. Until the branch below lands, the task stays in review, and its page says what it is waiting for.
* **Anything that does not confirm blocks the task without a question.** That covers no branch, a production branch, an already-merged
  branch, no missing path, a second report after one move, or an error. The task is blocked with a fixed reason (`wrong-base`), and
  the queue goes on. The manager is not asked, because its fixes keep the same base.

## Consequences

* A task on the wrong base costs one implement step that stops early. Today it costs the implement step, every verify round and every
  fix attempt.
* A stacked pull request lands only once the branch below it lands. Until then the task stays in review: the edition never merges
  someone else's branch to make room. If that branch never lands, the task waits, and its page says so. A branch that was
  squash-merged and kept never reads as landed; its pull request moves when the branch is deleted and the host moves it.
* `merge-gate.ts`, `assertNotProd` and the check that the integration branch exists do not change. The new code is the
  `base-check` parser, the git checks, `taskBase`, the restart in the lifecycle and the retarget.
* What we must keep true:
  * `base-check` text is never a command, a template or a ref by itself. Only a ref that passed the git checks is used.
  * Every worktree base still goes through `assertNotProd`. The integration branch stays required for a project to switch on.
  * One move per task, no fetch, and no merge into a base other than the integration branch.
  * A pull request's base is only ever changed to the integration branch, and only after the host says the stacked base is in it.
* Tests to write:
  * the block parser, in `tests/` with hostile inputs;
  * the git checks, on real temp repositories;
  * the lifecycle in `tests/edition-orchestration.test.ts`: confirmed, refused, a second report, and the manager not asked;
  * `taskBase` everywhere a base is read, including the protected-files revert on a stacked task;
  * the retarget: not before the base has landed, only to the integration branch, and `baseBranch` cleared after it;
  * the mock in `dev:ui:autopilot`, which shows a moved task.

## Alternatives considered

* **Open the pull request against the integration branch from the feature branch's base.** The diff would carry the whole unmerged
  branch, about 100 files in the run that showed this, and a reviewer would approve work that is not the task's.
* **Merge the feature branch into the integration branch first.** Autopilot would merge work nobody approved, against ADR-0095.
* **Ask a person which branch to use.** Autopilot is meant to go on by itself. Blocking with a fixed reason already tells the person
  when it cannot.
* **Let the manager handle it.** The manager resumes steps in the same worktree, so it cannot change the base.
* **Detect it before implementing, from the task text.** The text rarely names a branch, and guessing from file names would be wrong
  more often than the implement step, which reads the code.
* **Use the branch the model names without checking.** Model output is hostile. A ref from it could name production or a branch that
  does not hold the code.
