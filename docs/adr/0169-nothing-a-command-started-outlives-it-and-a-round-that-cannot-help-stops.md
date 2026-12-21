# ADR-0169: Nothing a command started outlives it, and a round that cannot help stops

* Status: Accepted
* Date: 2026-12-21

## Context

A task was blocked after six verification rounds with "Project checks failed in each of the last 3 rounds". Its code was fine. What happened:

1. An earlier task of the same project was stopped by its person while the end-to-end specs ran. `runCommand` signals the command's process group ([ADR-0010](0010-command-steps-approval-and-trust.md)). The test runner had started its two servers in a group of their own, so the signal never reached them and they kept `127.0.0.1:4010` and `:4020` for hours, with nobody owning them.
2. In the next task the specs could not start: the runner printed that the address was already used and exited with 1 before running a test.
3. The round reported `Project checks: the command exited with code 1`. The project's checks had passed; the specs step verifies the same category ([ADR-0156](0156-the-app-runs-the-end-to-end-specs-a-change-touches.md)) and the finding carried neither its name nor what it printed.
4. The fix step was asked five times and answered five times that there was nothing to fix. A resume ran every reviewer again on files nobody had changed.

Three things were wrong, none of them the model's: a leak, a finding that said nothing, and a loop that could not tell "the code is wrong" from "the machine is in the way".

## Decision

### What a command started is stopped with it

* Every command gets a mark in its environment, `FORGELOOP_COMMAND_ID`, a random value per command. It is not a secret and carries nothing: it is how a process is recognised as started by that command after its parents are gone, because a child inherits the environment and keeps it when it moves to another group or session.
* On a cancel or a timeout, `runCommand` reads what is below the command (parent links, `src/core/process-tree.ts`) before the first signal and signals those too; when the command has closed it stops whatever still carries its mark, and waits for it, so the next command finds the addresses free. This is what ADR-0010 already promised ("killed on cancel or timeout"); the group alone did not keep it.
* A command that ends by itself keeps today's behaviour, unless the request says `reap`: a person's own factory may start a server for its later steps. `RunManager` sets `reap` for every command of a run whose trigger is `autopilot`, where nobody watches and nothing may hold an address after its command.
* Second net, in the edition only: before a run of a project starts, when a run in a worktree ends, before a worktree is removed and when the app starts, the processes that **work in one of the app's worktrees and carry a command's mark** are stopped (`leftoversIn`), unless a run works in that folder. Both conditions must hold. A person's shell, editor or server in a worktree carries no mark and is never touched; neither is the task's app ([ADR-0134](0134-a-task-s-app-runs-from-its-worktree-on-a-press.md)), which `startProcess` starts without one. This covers a crash or a quit in the middle of a command.
* Everything is read-only until the signal: `/proc` on Linux, `ps` and `lsof` as argument vectors with a fixed environment elsewhere. A list that cannot be read is an empty list. Never this process, its parent or pid 1, never by port, at most 200 processes a sweep.

The rule of [ADR-0065](0065-running-the-app-web-several-platforms-on-demand.md) and ADR-0121 stands: a server the app did not start is never stopped. The mark is what says the app started it.

### A failed command says which step and why

A command suite judged on its exit line (the specs, a benchmark) now reports `<step title>: the command exited with code N. Last output: <line>`. The verdict is still the engine's last line and nothing else. The line is the last one that reads like an error (else the last one printed), from the 60 lines above the exit line, with colours and control characters removed, secrets masked, `{{` opened, cut at 300 characters (`src/core/command-failure.ts`). It is the command's own output, so it is text to show: it goes into the round's findings, never into a command, a template, a pull request or a tracker.

When that line says an address is taken (`EADDRINUSE`, "address already in use", "is already used", "port N is in use"), the finding says so in fixed words and the result carries `environment: true`, next to `unjudged` ([ADR-0122](0122-a-reviewer-that-gave-no-answer-is-not-a-finding.md)). It never turns a failure into a pass.

### A round another round cannot help ends the loop

After a round in which only command suites failed (no reviewer, no finding of the app's own about the diff):

* every failing suite could not start on a taken address: the loop stops in that round. The fix step is not asked; nothing a model writes frees an address.
* otherwise, when the fix step of this round ran and the changed files are byte for byte what they were after the round before (`changeStamps`, [ADR-0155](0155-the-last-verification-round-reruns-only-what-the-fixes-touched.md)): the loop stops. The same command on the same files fails the same way. Without stamps of both rounds this rule does nothing.

While a reviewer also found something, the loop goes on: that is work a fix can do. Both stops keep `Verification did not pass` and "so the loop stopped after", so the ledger files them with the stalls ([ADR-0116](0116-verification-remembers-passes-and-stops-without-progress.md)), and each carries fixed words (`ADDRESS_IN_USE_MARK`, `NO_CHANGE_MARK`) that the edition reads.

### The edition does not spend on it

* A run that failed with one of those two marks blocks the task at once. The manager ([ADR-0120](0120-the-edition-manager-retries-a-failed-task-once.md)) is not asked: no diagnosis call, no retry.
* `parseDiagnosis` turns `fix-and-retry` into `needs-person` for the causes `environment` and `limit`, in both apps.
* When the manager's fix cannot be applied, its reading is kept in the task's reason instead of being lost.
* The task page shows what each round's failing checks said (a few lines, capped, as plain text), and for these two stops a note that says what happened and what to do next, chosen from the engine's line and never from a model's.

## Consequences

* A stop or a timeout in the middle of a test run frees its addresses within about two seconds. The task that follows is not failed by the one before.
* The incident's second task would have stopped in round 2 with "could not start because an address it needs is already in use", one fix call instead of five, and no manager call. After this change the address would not have been taken in the first place.
* Commands get one more environment variable. A command that scrubs its children's environment hides them from the mark; they are still found below it on a cancel while the parents live.
* A process a command deliberately leaves running in an autopilot run is stopped when the command ends. Project checks that need a server start it themselves, as test runners do.
* A resume into the same taken address still runs every reviewer once before the loop stops again: what a loop knew is not kept across a resume ([ADR-0113](0113-resume-continues-inside-loops-and-groups.md)). Remembering it needs the stamps stored on the loop, and is left for its own decision.
* macOS uses `ps -E` and `lsof` where Linux reads `/proc`. The parsers are tested on recorded lines; the calls themselves only run on a Mac.
