# ADR-0165: A trial says what the merge gate would do

* Status: Accepted
* Date: 2026-12-21

## Context

Switching `mergeWithoutApproval` on ([ADR-0112](0112-solo-projects-merge-without-an-approval.md)) is a leap: nothing says how often the gate would have merged, or when it would have been wrong, until it does.

## Decision

* A project setting `mergeTrial` (off by default). With it on, `decideMerge` runs exactly as for a real merge, with the same inputs and the same TypeSafe question for the comments, and when it says yes the task stays in `waiting-review` with a fixed-words reason that begins with "Trial: the gate would merge". Nothing is merged, nothing is pushed, nothing is written to a tracker.
* It spends nothing on the model beyond what the gate already asks.

## Consequences

* A project can read, task by task, what the gate would have done before it lets it act.
