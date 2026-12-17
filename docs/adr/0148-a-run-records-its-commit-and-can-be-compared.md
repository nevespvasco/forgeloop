# ADR-0148: A run records its commit and can be compared with another preset

* Status: Accepted
* Date: 2026-12-17
* Builds on: [ADR-0014](0014-git-via-execfile-hardened.md) (git), [ADR-0051](0051-model-presets-and-provider-tier-tables.md) (presets), [ADR-0147](0147-rubric-scores-after-a-run.md) (scores)
* Reopens: an alternative of [ADR-0127](0127-a-small-evaluation-harness-for-the-verification-loop.md), for a different purpose

## Context

To know whether another model preset does a task better or cheaper, the same task has to run again on the same code. A run did not
say which code it started from, and a re-run started from wherever the folder was by then. ADR-0127 turned down repeating runs
against real models as a regression test; here the purpose is choosing models, always on a person's press, at a cost they see first.

## Decision

* **`Run.baseCommit`** and **`Run.baseDirty`**: when a run starts with a project folder, the core reads the folder's commit
  (`git rev-parse --verify HEAD`, through `execFile`, hash only) and whether `git status` shows uncommitted changes
  (`gitBaseCommit`). Read after the run's own branch or worktree is made, so it is the commit the run really worked on. Outside a
  repository, without a commit or when git fails, nothing is recorded. A resumed run keeps its first run's base.
* **`runs.compare(runId, { preset, acceptDirty? })`**: the same task, the factory as it is now with the preset's levels and models
  (`factoryWithPreset`, the same rules as picking the preset by hand), in a **new worktree at that commit** (`gitWorktreeAdd` with a
  full hash, checked by git; branch `compare/<run id>`, under the factory's worktree folder or the app's own). It is an ordinary manual
  run: the daily limits are checked first, it asks for approvals like any run, and its policy is the factory's.
  * Refused when the run recorded no commit, while the run is still going, and for a preset that does not exist.
  * When the folder had uncommitted changes, it is refused unless `acceptDirty` is set: the commit alone is not the code the run saw,
    and the person says yes to that in so many words.
* **`Run.comparedWith`** links the new run to the one it repeats. The run page shows them side by side: preset, status, cost, tokens,
  time, steps, repeats and the rubric score (ADR-0147). Each run's changes stay in its own diff.
* **Cost first**: the dialog shows what this run cost and the factory's usual cost (the start forecast), and refuses while a daily
  limit is reached.
* Fields are optional and additive; no `SCHEMA_VERSION` bump.

## Consequences

* "Is the Quality preset worth it here?" is answered on the same commit and task, with numbers and a score next to each other.
* Comparison worktrees stay until cleaned up, like other worktrees.
* A fixed set of tasks per project to repeat over time is not part of this decision.
* Tested in `tests/run-compare.test.ts` (base, resume, compare, refusals, real git repository).

## Alternatives considered

* **Comparing in the project folder**: it would change the person's checkout and could not start from an older commit.
* **Recording the base only when asked**: it is cheap to read at the start and impossible to know afterwards.
* **Several presets at once**: costs add up quickly; one comparison per press keeps the cost in front of the person.
