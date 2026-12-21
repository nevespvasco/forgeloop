# ADR-0162: The model may add the cheap review categories

* Status: Accepted
* Date: 2026-12-21
* Amends [ADR-0129](0129-a-task-tells-what-it-used-and-can-be-written-to.md)

## Context

ADR-0129 switched the model's choice of review categories off (`modelChecks`, off by default) to have fewer reviewers that cannot agree.
In a recorded run the classifier asked for data, performance and architecture, all of it was dropped, and a change that sent a whole library
list to the browser got no performance review. The step still ran and cost a call, and its text still went to the build step.

## Decision

* With `modelChecks` off, `classifyKeeps` is `data`, `performance`, `api` and `dependencies` (`CHEAP_MODEL_CHECKS`): the categories whose reviewer
  runs on the cheap tier and effort. Security, architecture and design still come only from rules and the diff. With `modelChecks` on, all.

## Consequences

* A task may get up to four cheap reviewers more. Each is one short call on the cheap tier; the stall rules of ADR-0116 and ADR-0128 still end a loop that goes nowhere.
* If reviewers that cannot agree come back, set the list to `[]` again: it is one constant.
