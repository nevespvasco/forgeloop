# ADR-0161: A review answers each criterion of the task

* Status: Accepted
* Date: 2026-12-21

## Context

In a recorded run the task coverage passed while its own warnings said that a series held in part could still be requested whole, which is the
duplicate download the task exists to stop, and that nothing had been seen in a browser. A warning never fails a round
([ADR-0122](0122-a-reviewer-that-gave-no-answer-is-not-a-finding.md)), and the model decided what was a finding.

## Decision

* **The criteria are read by code.** `shared/task-criteria.ts` takes the list under a heading such as "Critérios de aceitação" or "Acceptance
  criteria" from the task text (capped at 20 items and 240 characters, control characters removed). A task with none changes nothing.
* **The reviewer answers each one.** The acceptance prompt asks for `criteria`: `[{ n, status: met | partial | unmet, evidence }]`, numbered in the
  order written. A follow-up left for later is not an answer.
* **The app judges the list.** `criteriaFindings` makes into a finding, in fixed words with the *task's* text and never the model's, any criterion
  that is missing from the answer, `partial` or `unmet`, has an unclear status, or is `met` without evidence. Any finding fails the task coverage
  for the round, whatever its verdict said. A review with no usable verdict is still `unjudged` and stops the run as before.

## Consequences

* A reviewer that does not return the list fails the round and gets another, instead of passing on its own word. The rounds are bounded by the loop.
* Only the lists the code can read are checked: a task that writes its criteria as prose is judged as before.
