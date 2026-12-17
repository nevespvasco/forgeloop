# ADR-0116: Verification remembers what passed and stops when it goes nowhere

* Status: Accepted. The last round that runs every category again is superseded by [ADR-0155](0155-the-last-verification-round-reruns-only-what-the-fixes-touched.md): it reruns only what the fixes touched, and the task coverage
* Date: 2026-12-13

## Context

A verified loop ran every selected category again in every round, passes included. Each round fixed one or two findings and the next
round found new ones somewhere else, so the failing set moved around (rounds 9 to 13 of one task: 4, 4, 4, 5, 5 failing checks) and the
loop only ended at its round limit. Every Resume gave a full set of rounds again (ADR-0113). Reviewers also reported taste points as
failures: a model asked to find problems always finds something.

The official guidance is to cap iterations, give reviewers narrow criteria with a way to say "nothing blocks", and judge the end state
with a last full check rather than every step.

## Decision

* A category that passed in a round is **not run again** in the next rounds (`skip` reason "Passed in round N…", counted as a pass in the
  round's result). The project checks (`baseline`) always run. The fix step runs as before.
* When a round has no failure but some categories were only remembered, **one last round** runs every category again and skips the fix
  step. It may come one round past the limit, once. A category that fails there goes back to being fixed. Only a round that ran
  everything can end the loop as verified.
* **Stalled loops stop** (`verificationStalled`, `shared/verification.ts`): when, over the last three rounds of this run, no round had fewer
  failing categories than the first and one category failed in all three, the loop ends with the usual verification failure and says so.
  Rounds of an earlier run are not counted, so a person who resumes always gets a fresh start (ADR-0113 stays as it is).
* Reviewers are told that a finding is only what makes the change wrong or breaks a rule the project records; style and taste go in
  their text and do not fail the round (`BLOCKING_ONLY`, `core/templates/index.ts`).

## Consequences

* Fewer review calls per round once some checks have passed; one extra round when anything was remembered. A change that a later
  round makes to a remembered category's files is caught by the last round, not before.
* The memory lives in the running loop only; a resume starts with an empty one and reviews everything once.
* Tested in `tests/engine-resume-loops.test.ts` and `tests/verification.test.ts`.

## Alternatives considered

* Remember a pass per file hash: every category looks at the whole diff, so any fix would invalidate all of them and nothing is saved.
* Compare the text of findings between rounds: models word the same problem differently each time.
