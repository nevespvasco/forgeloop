# ADR-0104: Fixes from submitted reviews, with a hold for sensitive paths

* Status: Proposed
* Date: 2026-12-12

## Context

A pull request that is green but has review comments only waited for a person. The comments were already the clearest statement of what to
change, and the fix machinery for failing checks (ADR-0094, ADR-0103) can act on them. Review text is hostile input, and a fix that edits
how the project is built or released must not be pushed because a comment asked for it.

## Decision

* **Who can start a fix.** Only a *submitted* review that asks for work (changes requested, or inline comments) from a requested reviewer, or
  from a person whose write access (`write`, `maintain`, `admin`) is confirmed through the repository's permission endpoint. The
  `author_association` field is never used. Loose comments and approvals start nothing. Bots are not included.
* **One review, one fix run, one attempt** against `maxFixAttempts`. The ids of the reviews already handled are kept on the task, so two
  ticks never start two fixes.
* **The comments are data.** They go through `renderReviewReport` (control characters removed, `{{` neutralised, fenced, capped) and become
  the fix run's input, never a command.
* **A hold for sensitive paths.** If the fix touches CI workflows and other pipeline configuration, the `scripts` of a `package.json`,
  lockfiles or `.env*`, nothing is pushed. The proposed diff goes into the thread (inert, capped), the task keeps waiting, and a person
  decides. For a fix of failing checks the same hold blocks the task with the reason.
* **After the push**, one reply in the thread with the commit and a one-line summary built by the app. The agent never resolves a thread.
* Review comments are only used as evidence in a pull request; they never become text in a learned skill (ADR-0101).

## Consequences

* A reviewer can close the loop by writing comments. The loop stays bounded and the pipeline files stay with people.
* One more GitHub read per tick for each open pull request with reviews (`submittedReviews`, and `canWrite` per unknown author).
