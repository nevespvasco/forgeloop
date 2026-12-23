# ADR-0129: A task tells what it used, never stops for it, and can be written to

* Status: Accepted
* Date: 2026-12-14
* Builds on: [ADR-0113](0113-resume-continues-inside-loops-and-groups.md), [ADR-0116](0116-verification-remembers-passes-and-stops-without-progress.md), [ADR-0125](0125-a-wall-clock-limit-for-each-kind-of-model-step.md), [ADR-0128](0128-verification-stops-polishing-documents-and-conceptual-tasks-are-asked-about.md)

## Context

One Autopilot task of ordinary size went through eight runs (seven of them resumes) and used about 38 million input tokens, 24 rounds of
verification and many hours, with no verified result. The runs recorded why: each round a different category failed (`ui`, then `design`,
then `data`), the last round that looks at everything again found new notes in categories that had passed, and every Resume gave a full set
of rounds again (ADR-0113). `fixes` alone took 69 of about 125 minutes. Nobody could see this while it happened, and nobody could say
"leave the animations out" to the task without cancelling it.

What the person asked for is not a limit that fails the run: a task that is going well should be left alone. They want to be told, every so
many tokens and minutes, to see what happened when a task stops, and to be able to write to it.

## Decision

* **Notices, never stops.** A run says how many tokens and minutes it has used: one `run.notice` event per `notifyEveryTokens` new tokens (what was read again from the prompt cache is left out) and
  per `notifyEveryMinutes` minutes (`core/engine/notice.ts`). The wall clock looks (every 20 s), so a step that waits quietly on a model still
  gets its notice. Under the Autopilot edition's policy `budget.onExceed` is `warn`: no budget and no default wall-clock limit (ADR-0125)
  applies, and a step's own `maxDurationSec` still wins. The thresholds and an off switch are project settings (`notify`), and a person can
  hide the notices of one task on its page.
* **What still stops a task, and why.** The daily limits a person set (ADR-0058) refuse to *start* work; a CLI that is silent for 15 minutes
  and a command that outlives its `timeoutSec` are hung processes; pending checks older than six hours ask a person (the task lifecycle); the round
  limit and the stall rules of a verification loop end loops that go nowhere (ADR-0116, ADR-0128). None of these is a token or time budget.
* **Writing to a task.** `RunManager.steer(runId, text)` queues a message; the next model step that starts reads it once, after its own text,
  framed as a note from a person (`shared/steer.ts`). It is capped, stripped of control characters and its template braces are defused, so
  it is data: it cannot become a command, a template or a change to the task, and it does not skip a check. A stopped task goes on with the
  message as it resumes. Both are recorded as `run.steer` events (`queued`, then `applied` with the step's path). The edition method is
  `work.steerTask`; the assisted app gets nothing new (ADR-0110).
* **A message to a stopped task is delivered or refused, never dropped.** What cannot go with a resumed run is kept on the task's row
  (`TaskRow.messages`, cleaned and capped the same way). A task that starts again (its worktree or run is gone, a wrong base, a question
  before the start) gives it to the new run; the row keeps it until the pull request opens, so a task that starts again by itself is told
  again. The step that picks the checks and the parallel readers pass it over: the step that plans or writes the code reads it. A resumed run
  takes over what the stopped one had and no step that succeeded had read (from its `run.steer` events). A task with a pull request gives it
  to its next fix run (checks, review or merge), which takes it off the row. Writing never starts a run of its own, so no model call is
  added: when nothing on the pull request needs a fix, or its worktree is gone, the message is refused and the task is left as it was. Checks
  that turn green before a fix run read it stop the task instead of merging it, and the person is told.
* **Why a task is where it is.** The task page shows, for a stopped task, the rounds of its loops: what failed in each, the tokens and the
  time, and a note when the failing checks keep changing (`autopilot/shared/report.ts`, built only from what the run recorded).
* **Fewer reviewers that cannot agree.** Per project, `modelChecks` (off by default) decides whether the model may add review categories.
  Off, the checks are the project's own commands, the task coverage, the code review, and what rules and the changed files ask for
  (`Step.classifyKeeps`). `fixes` runs on the middle tier: it is the step that runs most.
* **Size is visible and can be set.** A person sets S to XL on the task page; a size that could not be judged is said in the scheduler's
  notes and is no longer a silent `L`.
* **Measured.** A call's `turns` (the CLI's own tool rounds) is kept on its usage, to tell a call that costs much from one that is long.

## Consequences

* A task can now run for a long time without anything failing it; what protects the person is the notice and the chance to write or stop.
* The stall rule of ADR-0116 is unchanged: on the recorded runs it already stops a category that fails three rounds in a row, and what
  defeated it was the Resume that starts counting again (ADR-0113). The cause that is addressed here is the number of reviewers that
  disagree, not the rule.
* Tested in `tests/run-notice.test.ts`, `tests/engine-steer.test.ts`, `tests/engine-classify-keeps.test.ts`, `tests/edition-report.test.ts`,
  `tests/step-time-limits.test.ts` and `tests/edition-orchestration.test.ts`.

## Alternatives considered

* **A token budget that pauses the run.** It stops a task that may be doing well, and a person who is away comes back to a paused task.
* **Interrupting a call that is under way with the message.** The engine is sequential and a provider call cannot be edited; a message read
  at the next step is the same as the person finishing a sentence a moment later.
* **Changing the stall rule to count the failing total.** The existing test says a loop that fixes one different thing each round is
  progressing, and the recorded runs were stopped by the rule where they had the history for it.
