# ADR-0122: A reviewer that gave no usable answer is not a finding about the code

* Status: Accepted
* Date: 2026-12-13
* Builds on: [ADR-0085](0085-project-autopilot.md) (a missing or malformed block was a `fail`), [ADR-0115](0115-reviewers-read-the-files-and-never-judge-a-cut-copy.md) and [ADR-0116](0116-verification-remembers-passes-and-stops-without-progress.md).

## Context

A verification loop asks a reviewer for one fenced `verification` block per category. ADR-0085 made anything but an explicit `pass` a
`fail`, which is right for merging: nothing unread may be approved. But the loop also reads a `fail` as "the code is wrong" and runs
the fix step again. When the reviewer had simply not answered (a cut diff, a reply in the wrong shape, a step that timed out), the
agent was sent to change code it was never told about, the reviewer failed again, and the rounds repeated until the limit. A run
spent 13 rounds and about six million tokens that way.

## Decision

* **A verdict has a third reading, `unjudged`.** `parseVerificationVerdict` still returns `verdict: 'fail'`, with `unjudged: true`,
  for a missing block, invalid JSON, a block that is not an object, a block for another category, or a `verdict` that is neither
  `pass` nor `fail`. A reviewer step that did not finish is unjudged too; a command or device step that did not finish is a failed
  check, as before. An explicit `fail` carries no mark.
* **Every gate stays closed.** Because `verdict` is still `fail`, `evidenceFrom`, the merge gate, the pull-request step and the audit
  trail need no change: an unjudged category is never in `passed`.
* **The loop stops at once.** When any category of a round is unjudged (a category with a real `fail` from another suite is a real
  failure, not unjudged), the verified loop fails the run with `Verification could not be judged: …` (`UNJUDGED_ERROR_PREFIX`).
  It runs no fix step, adds nothing to the stall history (ADR-0116), and a round that also has real findings stops all the same:
  the findings are in the round's event, and Resume (ADR-0113) goes on from this round once the reviewer is fixed.
* **The message does not start like a verification failure**, so a tool that tells the two apart by prefix does. The round event
  carries `unjudged` on the result for the history and for the ledger.
* **The failure ledger** (ADR-0118) has its own kind for it, `verification-unjudged`, so a repeat reads "a reviewer gave no usable answer"
  and not "verification failed". A stored record keeps its old kind; the new one is an additive value.
* **The reviewers' prompts** no longer say that a missing block "counts as a failure"; they say it is not a pass and stops the task
  until a person looks.

## Consequences

* A reviewer that cannot answer costs one round, not the loop's whole budget, and the person reads "the review gave no usable
  answer" instead of "still failing".
* A reviewer that is flaky now stops runs that used to limp on to a lucky `pass`. That is the intent; a retry of the reviewer
  alone is a later, separate change.
* Tested in `tests/verification.test.ts` (the parser's cases, a loop that stops after one round with one fix, a mixed round, and a
  real `fail` that still goes on).

## Alternatives considered

* **Ask the same reviewer once more before stopping**: it hides a broken reviewer and doubles its cost; it can come later on top of
  this.
* **A new `verdict` value**: every consumer that tests `=== 'pass'` would have needed a review for no gain.
* **Detecting a cut diff here**: ADR-0115 already covers what reviewers see; this change only stops the loop from blaming the code.
