# ADR-0113: Resume continues inside loops and groups, with a fresh set of rounds

* Status: Accepted
* Date: 2026-12-13

## Context

A task's verification loop used up its four rounds and the run failed ("Task coverage, Code review still failing after 4 rounds").
There was no way to go on from there:

* `RunManager.resume` copied the finished top-level steps, but a loop or a parallel group that did not finish started again from
  its beginning ([ADR-0074](0074-resume-continues-from-answers-and-current-models.md)). The four rounds were thrown away.
* The checks the classifier chose were thrown away too. A copied step does not run again, so the plan it made was never made
  again, and the resumed run checked only what the task text and the diff asked for.
* Autopilot's Resume did not use the engine's resume at all. A task without a pull request went back in the queue and was done
  from scratch; one with a pull request had its fix counter reset.
* A resumed run had the trigger `resume`, which is attended. For an autopilot run that means gates that wait for a person, no
  edits written to the worktree, and an edition that is never told the run ended.

## Decision

* **A loop goes on at its first unfinished round.** The rounds the earlier run finished (every step of the body succeeded or was
  skipped) are copied in order, so the next round sees what they left: `{{previous}}`, each step's output, the findings. The loop
  then runs at most its own number of rounds again, counted from where it went on, and the rounds keep their numbers
  (`verify#5/…`). A round that stopped half way is gone on inside: its finished steps are copied and the first one that did not
  finish runs, from the answers a person gave it (ADR-0074).
* **There is no limit to the number of resumes.** Each one is a person's press and goes through the daily limits like any run
  (`assertDailyLimits`). Nothing counts the rounds of earlier resumes against the next one. The error says how many rounds in all.
* **A parallel group runs only the children that did not finish.** For-each steps start again whole: their items and copies come
  from a model's answer.
* **The resumed run carries the checks the earlier run chose** (`Run.verification`), as a fix run does ([ADR-0085](0085-project-autopilot.md)).
* **A resumed autopilot run stays an autopilot run.** Every other resume keeps the trigger `resume`.
* **Autopilot's Resume goes on with the run.** A blocked or paused task without a pull request, whose run failed or was cancelled
  and whose worktree is still there, gets a new run that continues the old one in the same worktree. The task goes back to the state
  the agent works in, unless a person moved it by hand, and the comment on the task says where it goes on. If the worktree was swept
  away or the run is gone, the task goes back in the queue and starts again, and says why. A refusal (the daily limits) changes
  nothing and is shown. A task with a pull request is checked again as before. Resume is refused while autonomy is paused.
* **The button says where.** `shared/resume-helpers.ts` (`resumePoint`) is the one place that decides where a resume goes on; the
  engine and both apps read it, so "Continue from verify, round 5" is what the run does.

## Consequences

* A run that failed in round 4 of 4 is not lost. The work stays in its worktree and the rounds so far are kept.
* A person can keep pressing Resume on a task that never passes. That is their money, and the daily limits and the budget still
  apply; the findings of the last round are the first thing to read before pressing it again.
* Round numbers grow over resumes, so a loop that escalates (`escalateAfter`) is on the strong tier from the first resumed round.
* The engine copies a few more records on a resume. Usage of copied steps is still not added again, so a factory budget starts
  from zero on a resumed run, as before.
* A resumed task takes a slot (`maxActiveTasks`) without waiting for one: it is a person's press, not a candidate for the queue.
* Tested in `tests/engine-resume-loops.test.ts`, `tests/engine-features.test.ts`, `tests/edition-orchestration.test.ts` and
  scenario H of `tests/edition-scenarios.test.ts`.

## Alternatives considered

* **A bigger `maxIterations`.** The failed run showed the same findings in the last two rounds; more rounds in the same run would
  have spent the same on the same problem, and the person has no say in between.
* **Counting all rounds against one limit across resumes.** It makes "resume as often as you like" false, and the limit stops being
  the person's.
* **Copying only the rounds, never the half-done one.** Simpler, but a failure in the second step of a round would repeat the first.
* **Starting a task from the queue and reading the old worktree.** The scheduler would run classify and implement again; the
  steps that already finished are what is worth keeping.
