# ADR-0100: Limited sub-agents and a model per role

* Status: Proposed
* Date: 2026-12-12

## Context

Parallel agents and strong models multiply cost.

## Decision

* Sub-agents are used only when the task is large and the projection allows it, at most two at a time by default (the setting is capped at four). Reading and exploration use the cheapest model TypeSafe judges enough; the strong model implements and does the security and architecture reviews. Everything else is balanced. Context is cut to what is needed.
* A sub-agent here is a parallel group of cheap, read-only readers before the implement step (`explore`), at most `maxSubagents` of them (never more than four), for L and XL tasks and only when the last evaluation left at least 40% of the window. The implement step receives their notes.
* The roles and tiers are a table in `subagents.ts`, so a new role cannot be added without choosing a tier.

## Consequences

Cost follows risk. More parallelism is a deliberate setting, not a default.

See ADR-0093 for the edition this belongs to.
