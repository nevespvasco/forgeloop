# ADR-0126: Files an agent may not change are put back before review

* Status: Accepted
* Date: 2026-12-13
* Builds on: [ADR-0085](0085-project-autopilot.md) (the verification loop), [ADR-0122](0122-a-reviewer-that-gave-no-answer-is-not-a-finding.md) (a reviewer's answer counts), [ADR-0093](0093-autopilot-edition.md) (the edition)

## Context

A reviewer judges the work by the instructions in the project (`CLAUDE.md`, `AGENTS.md`, rules folders) and by the checks the project runs
(CI workflows, lockfiles). The agent that did the work runs in the same worktree and can edit all of them. A task that rewrites the
rules it is judged by, or the workflow that checks it, makes the review say nothing: the reviewer reads the new rules, and they agree
with the change. The merge gate (ADR-0112) and the held fixes of the review step (`sensitiveReason`) already treat these files as
needing a person, but only after the work is done and only for a fix pushed to an existing pull request.

## Decision

* **Before a verification suite reads the project, the files a task may not change are put back** to how they were where the task's
  branch left the integration branch: committed, staged, unstaged and untracked changes alike. A changed file gets the base's content; a
  file the task added is removed. This is `gitRevertProtected` (`core/git.ts`), run through the engine host's `guardChanges`
  (`EngineHost`, supplied only by the edition) at the start of every suite that `verifies`.
* **What is protected** (`protectedChangeReason`, `editions/autopilot/shared/review-fix.ts`): instruction files for agents (`CLAUDE.md`,
  `AGENTS.md`, `GEMINI.md`, rules files and the `.claude/`, `.cursor/`, `.agents/`, `.codex/`, `.gemini/`, `.windsurf/` folders), CI
  configuration and workflows, and lockfiles. Environment files are not in it (the app writes the worktree's own) and `package.json`
  stays judged by its scripts.
* **A ticket may allow it** with the exact label `autopilot:allow-protected-files` (Linear label, Notion multi-select value or
  Obsidian tag; compared without case, nothing else matches). The label text is hostile and only compared. The allowance lives in
  memory for the factory of that task: after a restart the files are put back again, the safe side.
* **A person can see it**: each file put back is recorded as an `artifact.refused` event with reason `protected` and the fixed reason
  text, so the run history shows what the agent tried to change.
* **The reviewer therefore reads the rules of the base branch**, because the worktree has them again. No separate copy is read.
* The guard never throws into the run: a git failure, an unknown base branch or a folder that is no repository puts nothing back.
  Paths come from git, are checked as relative, and go after `--`; a removal checks that the folder really is inside the project.

## Consequences

* Work that legitimately needs a workflow or a lockfile change must carry the label, or its change is lost before review. The review
  step's held fixes (`holdForPerson`) are unchanged.
* What is put back is decided on the run's own worktree only; the project folder and other branches are never touched.
* The assisted app has no `guardChanges`, so nothing changes there.
* Tested in `tests/protected-files.test.ts`: the rules, the label, each kind of change put back in a real repository, an unknown base,
  and the engine calling the guard before a reviewer.

## Alternatives considered

* **Tell the reviewer to ignore changes to those files**: the model decides, and a hostile ticket can talk it out of it.
* **Refuse the task when it touches them**: loses the useful part of the work; the review of the rest still has value.
