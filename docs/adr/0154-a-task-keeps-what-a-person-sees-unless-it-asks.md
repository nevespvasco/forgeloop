# ADR-0154: A task keeps what a person sees unless it asks to change it

* Status: Accepted
* Date: 2026-12-17

## Context

A task asked to remove a navigation link and said that the header's brand "continues to lead to the main page". The implementation
pointed the brand somewhere else and wrote in its answer that, under the other reading, the line should go back. The task coverage passed
it without opening the new destination. The rule "say so when the plan changes how something behaves" exists only in the slice planner,
which small tasks never reach.

## Decision

* The task factory adds `KEEP_WHAT_EXISTS` to the implementation step (and so to every slice). It says to keep where links and buttons
  lead, what a page shows and who sees what, unless the task asks for the change in plain words. When the task can be read two ways, the
  model keeps the current behaviour and says which reading it chose.
* It adds `UNASKED_BEHAVIOUR` to the task coverage. Such a change, when the task does not ask for it in plain words, is a **finding**,
  not an extra. Code that moves without changing what a person sees is not a finding.

## Consequences

* An ambiguous task now ends with the old behaviour and a line in the pull request, instead of a silent change. A person who wanted the
  change asks for it in the task.
* The wording is narrow on purpose. A broad "nothing may change" would fail refactors and trip the stall rule (ADR-0116).

## Alternatives considered

* **Ask a person on every ambiguity.** Rejected for now: the autopilot runs unattended, and a question parks the task.
