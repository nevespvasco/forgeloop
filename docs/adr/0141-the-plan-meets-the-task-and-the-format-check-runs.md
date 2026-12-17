# ADR-0141: The plan meets the task, another attempt is not a base, and the format check runs

* Status: Accepted
* Date: 2026-12-17

## Context

A side-by-side trial of one web task (a list to keep titles for later) showed three gaps in the autopilot:

1. **The plan shrank the task.** The classifier flagged data, API and security, but the slice plan followed "plan the smallest thing
   that works on what exists" and kept the list in one browser's storage, renaming an existing selection. The pull request worked and was
   tested, but it solved a smaller problem and changed an existing behaviour for every user. Nothing between the classifier and the
   plan asked the plan to answer what the classifier had seen.
2. **Another attempt looked like a wrong base.** The worktree shares the repository's refs, so the implement step saw a local branch
   that already did the same task and reported it as the branch "the code is on" (ADR-0138). `gitCheckTaskBase` can accept such a
   branch, because the files it adds are missing on the integration branch; the task would then stack on someone else's answer.
3. **The format check was refused.** The project had a read-only `format:check` script; the policy (ADR-0140) allows only the
   detected checks, which did not include it, so every attempt to run it was denied and formatting was left to CI.

## Decision

* The slice plan prompt keeps "smallest thing that works", but the smallest thing must still meet the task (keeping something "for later"
  or "for a person" is not met by one browser or one session). It names, before cutting, what the task needs that the project lacks,
  covers each with a slice or says why not, answers the classifier's data, API and security flags the same way, and says up front when
  it changes existing behaviour for everyone. These are words in the plan, read by the reviewers; nothing in code reads them.
* `BASE_CHECK_RULE` says that a branch which already does this task itself is not a wrong base: the model never names it and never
  copies from it. The git checks are unchanged: they are the real guard, and the rule lowers how often they are asked.
* `detectCommands` takes a `format:check` script as `format` (never `format`, which rewrites files). It joins the verification list, so it
  is part of the baseline, the gate and the allowed commands, like lint.

## Consequences

* Prompts only for the first two points: they lower the odds, they do not prove anything. Tests check the words are there
  (`tests/edition-factory.test.ts`, `tests/base-check.test.ts`).
* A project whose base branch is not formatted now fails its baseline on `format:check`, exactly as it would on lint.
* `tests/edition-env.test.ts` checks the read-only script is taken and the rewriting one is not.

## Alternatives considered

* **A separate design step with the strong model before slicing.** Closer to what worked in the trial, but it adds a call to every L and XL
  task; tried first as words in the existing plan step.
* **Hiding local branches from the worktree.** Git worktrees share refs; hiding them needs a separate clone, which costs disk and time.
* **Allowing the end-to-end suite.** It starts servers and browsers and may reuse one the person has open; it needs its own ports and
  environment, which an allowed-command entry cannot carry. Left for its own decision.
