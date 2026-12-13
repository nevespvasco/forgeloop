# ADR-0127: A small evaluation harness for the verification loop

* Status: Accepted
* Date: 2026-12-13
* Builds on: [ADR-0085](0085-project-autopilot.md) (the verification loop), [ADR-0116](0116-verification-remembers-passes-and-stops-without-progress.md) (stalls), [ADR-0122](0122-a-reviewer-that-gave-no-answer-is-not-a-finding.md) (unjudged reviewers)

## Context

Each change to the verification loop (what counts as a pass, when it stops, what is sent to fix) was tested by a few scenarios written
for that change. Nothing showed, for a change, which of the other behaviours moved with it. The loop decides whether unattended work
is merged, so a quiet change in what it does with a reviewer that failed or stayed silent matters more than most.

## Decision

* **A dozen recorded behaviours** (`eval/cases.ts`): what reviewers answered round after round (a pass, a finding, prose with no
  verdict block, a block for the wrong category, broken JSON, "pass" in plain words, a provider error, two reviewers that disagree) and what the
  run must then have done. They run on the real engine with scripted reviewers: no model, no network, no disk.
* **A trajectory, not a transcript** (`shared/trajectory.ts`, pure): how the run ended (`succeeded`, `unjudged`, `verification`,
  `stalled`, `failed-other`, `cancelled`), how many rounds, how many calls each step made, and which categories failed per round. It
  is read from the engine's own record, never from a model's words. A case states the facts it cares about; the rest is not checked.
* **Old against new**: `npm run eval` checks every case against its expectation; with `EVAL_OUT=<file>` it also writes what each case
  did. Run it on the older build and on the newer one, then `node scripts/eval-compare.mjs older.json newer.json` lists only the
  cases that behave differently, and how.
* **Opt-in and outside `npm run check`**: it has its own config (`vitest.eval.config.ts`), so adding a case does not slow the usual
  run. A change to the loop's rules is expected to run it and to say in its description which cases moved.
* Results go to `eval/results/` (git-ignored). The helper that matches and compares has its own tests in `tests/trajectory.test.ts`,
  which do run with the rest.

## Consequences

* A case is a statement of intent: when the loop changes on purpose, the case changes in the same commit and the diff of `eval/cases.ts` is the review of the new rule.
* Only behaviour of the loop is covered. Nothing here judges how good a model's answers are, and no case calls a model.
* More cases come from real runs: when a failure in the ledger (ADR-0118) shows a reviewer behaviour no case covers, add it.

## Alternatives considered

* **Replaying whole recorded runs against live models**: slow, costs money, and a different answer from the model would look like a regression.
* **Putting the cases in `tests/`**: they would run with every check and could not be run on two builds without the rest.
