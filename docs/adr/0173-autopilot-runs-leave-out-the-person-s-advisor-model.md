# ADR-0173: Autopilot runs leave out the person's advisor model

* Status: Accepted
* Date: 2026-12-22

## Context

An unattended call loads the person's own Claude CLI settings (`--setting-sources user`, ADR-0140). When those name an `advisorModel`, the
CLI lets the step's model ask that second, stronger model, which reads the whole conversation each time. In one Autopilot run it was asked
8 times and cost about 4.42 of 11.36 dollars at list prices. The app did not choose it, does not show it and does not count it: a step
runs on the tier the factory gave it, and a review already has its own.

## Decision

* On a run whose trigger is `autopilot` (a resumed one keeps it) the engine sets `GenerateRequest.disableAdvisor`, and the CLI provider
  starts the Claude CLI with `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1`, the CLI's documented switch. The variable is in the child's environment
  only.
* The person's settings are never written. Attended, scheduled and CI runs, and other providers, are as before.
* No setting: a stronger model for a step is chosen with its tier.

## Consequences

* The usage the app shows for an Autopilot step is closer to what the step costs.
* A step loses the second opinion. The rounds of verification are what checks the work.
* An older CLI that does not know the variable ignores it.
* Calls outside a run (the manager, the planner, rubric scores) carry no trigger and are unchanged.
* The effect on cost and quality was not measured on a real run when this was written.
* Tested in `tests/claude-cli-run.test.ts`.

## Alternatives considered

* `--setting-sources` without `user`: it would also drop settings the person needs, such as how they sign in.
* Count the advisor's calls and keep them: the usage would be right and the cost the same.
