# ADR-0155: The last verification round reruns only what the fixes touched

* Status: Accepted (the project checks in the last round: superseded by [ADR-0172](0172-the-confirming-round-does-not-run-a-command-again-on-the-same-files.md); the round limit: by [ADR-0175](0175-a-late-finding-gets-one-fix-round.md); the task coverage in every last round: by [ADR-0176](0176-the-same-files-are-not-judged-twice-and-a-late-disagreement-waits-for-a-person.md))
* Date: 2026-12-17
* Supersedes in part: [ADR-0116](0116-verification-remembers-passes-and-stops-without-progress.md) (the last round that looks at everything)

## Context

ADR-0116 remembers a category that passed and does not run it again, then ends a verified loop with one round that runs every category
once more. On a small task that last round costs the most. In one run a one-line `aria-label` fix in a component made the last round run
four reviewers again (security on the strong tier among them) for a change none of them but the interface review could have cared about.
Reviewers start fresh in every round (`FRESH_KINDS`, `core/engine/sessions.ts`), so each one writes its prompt cache again.

ADR-0116 rejected remembering a pass per file hash: every category looks at the whole diff, so any fix would invalidate all of them and
nothing would be saved. That is true of a hash of everything a reviewer read. It is not true of the reason a category is in the plan.

## Decision

* A pass is invalidated **by concern, not by content**. After each round of a verified loop the engine records a stamp of every path the
  run has changed (`EngineHost.changeStamps`: a SHA-256 of the file's bytes, `deleted`, or `null` for what it could not read safely). When
  a round has no failure and some categories were only remembered, the engine compares the stamps of the round each one last passed in
  with the stamps of now. The paths that differ (a file that came or went included, `null` always) go through the same rules that put a
  category in the plan from a diff: `classifyByRules` for the topics, the paths-only part of `generalChecks` for the code review.
* The last round runs a remembered category again only when those paths touch its concern. The **task coverage (`acceptance`) always
  runs in the last round**, remembered or not. The project checks (`baseline`) run in every round, as before.
* Any other category that ran in the round before the last one is not run again: the last round fixes nothing, so it would see the same
  files.
* When no remembered category needs another look, the loop ends as verified in that round, without the extra one: everything was either
  judged in that round (the task coverage included) or untouched since it passed.
* The stamps are taken by the host, never in the engine (it imports no Node built-in, `tests/bundle-graph.test.ts`). The app's host lists
  the changed paths with `gitStatus` and reads each through `stampProjectFiles` (`core/project-files.ts`): a plain relative path, real
  path inside the folder, no link followed, at most 2000 files, bytes hashed up to 8 MiB (a bigger file is stamped by size and time). A
  status list that reached `gitStatus`'s own cap may be cut short, so it gives no stamps.
* Without stamps (a host that has none, a folder that is not a repository, too many files, any error), every remembered category runs
  again: ADR-0116 as it was, minus the categories other than the task coverage that just ran.

## Consequences

* A fix confined to one concern costs the reviewers of that concern, the task coverage and the code review; the others stay remembered.
  The skip reason says so ("no fix since then touched what it checks"), and a remembered category still counts as a pass in the round.
* Accepted risk: a category picked by the task's words rather than by a path (security for a task that mentions a login) is not looked at
  again when an unrelated file changes. The task coverage, the code review and the project checks still see every change. The path rules
  are the ones ADR-0085 already trusts to add a category; widening them widens this too.
* Memory and stamps live in the running loop only; a resume starts fresh and reviews everything once (ADR-0113 unchanged).
* Tested in `tests/engine-resume-loops.test.ts` (rerun by concern, a file that came or went, unreadable files, the fallback, the run
  manager passing the capability), `tests/verification.test.ts` (the `aria-label` case) and `tests/project-files.test.ts` (the stamps).

## Alternatives considered

* A hash of each file per category (ADR-0116's objection): every category reads the whole diff, so nothing would be saved.
* Ask a model which reviewers a fix affects: another call to save calls, and its answer would be hostile text deciding what is checked.
* Keep the full last round and only make reviewers resume their sessions: the cache would still be written for categories that cannot
  have changed their verdict.
