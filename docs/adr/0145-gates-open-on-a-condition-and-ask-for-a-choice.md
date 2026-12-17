# ADR-0145: Gates open on a condition and may ask for a choice

* Status: Accepted
* Date: 2026-12-17
* Builds on: [ADR-0007](0007-sequential-engine-gates-loops.md) (gates), [ADR-0052](0052-autonomy-policies.md) (policies), [ADR-0144](0144-route-steps-choose-the-next-step.md) (routes)

## Context

A step's gate is `none`, `before` or `after`, and opens on every run. A team that wants a person to look only when the plan touches a
database schema had to stop on every run, and learned to click through. And the only answers were approve, edit, retry or stop: there was
no way to say "send it back to the spec" and have the flow act on it.

## Decision

* **`Step.gateWhen`**: the step's own gate opens only when this text condition holds, on the step's input for a `before` gate and on its
  output for an `after` gate (`previous` then means that output). Text conditions only; a judged one that came in anyway opens the gate.
  Gates the app always opens (a command or device without trust, an untrusted skill, a pull request) ignore it.
* **`Step.gateChoices`** (2 to 5 `{ value, label }`, `value` matching `[a-z0-9][a-z0-9-]{0,39}`): at the step's own gate the person picks
  one instead of a plain Approve. The value is kept on the step's record (`StepRun.gateAnswer`) and in `approval.resolved`.
* **A choice is a person's.** No autonomy policy settles a gate with choices, in either app; with nobody there to answer (a scheduled or CI
  run whose policy does not wait) the step fails: `"<step>" needs a person to choose, and nobody was there.` `RunManager.resolveApproval`
  refuses an approval without a choice, or with one that was not offered, and drops a choice sent to a gate that has none. The engine
  checks again and asks again on a wrong one.
* **`Condition.of: 'gate'`**: a step's `when`, a route, or a gate's own condition can read the choice made at an earlier step's gate. It is
  compared as text (`contains`, `not-contains`, `matches`), never judged by an AI; with no choice made yet it does not hold. The value
  comes from the run's own records (`gateAnswersOf`), never from the UI.
* All fields are optional and additive; no `SCHEMA_VERSION` bump. They travel with a factory like the rest of a step.

## Consequences

* "Stop only when it matters" and "send it back" are settings, not workarounds; with a route (ADR-0144) a choice can change the path.
* A factory with a choice gate cannot run unattended to the end: that is intended.
* Tested in `tests/engine-gate-choices.test.ts` and in `tests/api-contract-runs.test.ts` (the same refusals on the core and the mock).

## Alternatives considered

* **The policy picking the first choice**: a choice exists so a person decides; an automatic one would sign off what the gate was there
  to check.
* **Free-text answers read by a condition**: text a person types is not a fixed set; a condition on it would be brittle and could be
  mistyped into the wrong path.
