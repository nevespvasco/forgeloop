# ADR-0103: Task coverage and code review in the verify loop, and fixes that verify again

* Status: Proposed
* Date: 2026-12-12

## Context

The verify loop of the autopilot template (ADR-0085) runs the project's checks and only the themed reviews a task calls for (security, ui,
data and so on). Two questions fell between them: does the diff do everything the task asked, and is it correct. A change could pass every
themed review and still miss half the task. Three further gaps sat in the same loop:

* `{{diff}}` was read once per run, so from the second round on a reviewer saw the first diff, not what the last fix changed.
* A fix run after failing checks ran only the project's checks again, never the reviews the task had chosen.
* The pull request's fix limit was the watch's default (2), not the project's `maxFixAttempts`; a fix run that failed left the task to
  fail three more starts before it was blocked; and the merge commit was recorded as the pull request's head commit.

## Decision

* Two categories join `VERIFICATION_CATEGORIES`: **`acceptance`** (task coverage) and **`review`** (code review). They are chosen by rule,
  not by topic (`generalChecks`): `acceptance` whenever the task has a text; `review` whenever the diff is not only documentation.
  Configuration (`package.json`, workflows, `tsconfig`, build files) counts as code. Only a prose file, or a picture inside a docs folder, is documentation.
  They are added only where the loop has a suite for them, so a factory made earlier keeps working.
* **Order**: the task coverage runs first. The code review runs only if the coverage passed in the same pass; otherwise it is skipped with the
  reason, and the round fails on the coverage, because the next fix changes the diff anyway.
* **Independent reviewers**: both see the task, the diff and the output of the tests, and nothing that the steps writing the change produced
  (`implement`, `fixes`, `classify`, readers). A test pins this on the template's prompts.
* **Added beyond the task is a warning**: the coverage verdict may carry `extras`. They never fail a round. They are shown in the
  `verification.round` event and, as inert code spans built from the stored run, in the pull request description ("Added beyond the task").
* **The diff is read again at the start of every verification round** (`resetDiff`).
* **Fix runs verify again.** The fix factory is the template's verify loop plus a first step that fixes from the check report. The run starts
  with the task's frozen plan minus the coverage (`verificationForFix`), which reads the task's text and was settled before the pull request opened.
  The fix's own changed paths can add categories, as in any run.
* The PR watch's limit is set from the project's `maxFixAttempts` before each fix; a fix run that failed or was cancelled while the
  pull request still has the commit it started from blocks the task at once, with that reason; the recorded merge commit is the one GitHub
  returns for the squash.

## Consequences

Two more model calls per round for most code changes, and the same again after a fix. The coverage cannot judge a task whose text is empty,
so it is not asked. A fix run does not re-check coverage. Comments from reviewers still do not start a fix run; that is a separate decision.
