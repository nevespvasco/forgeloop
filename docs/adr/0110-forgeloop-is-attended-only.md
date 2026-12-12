# ADR-0110: Forgeloop is attended only

* Status: Accepted
* Date: 2026-12-12
* Supersedes: [ADR-0085](0085-project-autopilot.md) for the assisted app. Amends [ADR-0052](0052-autonomy-policies.md).

## Context

Two apps are built from this repository (ADR-0093). Forgeloop is the one where a person follows the steps and approves them.
Forgeloop Autopilot is the one where everything is authorised up front and runs on its own. Forgeloop still carried two ways
to run alone: the per-project autopilot of ADR-0085, and the `autonomous` preset with its switches (steps and pull requests
approved by passing checks, gates skipped, pushes without asking, changes applied without a diff, commands and web access allowed).

## Decision

* The project autopilot is removed from Forgeloop: the panel, the intake loop, `Project.autopilot`, `autopilot.json` and the
  `autopilot.*` bridge methods.
* Forgeloop never approves on its own. `assistedPolicy` forces `gates` to ask, `unmatched` and `network` to ask, file writes to a
  diff first, and `unattended.whenNobody` to deny. It runs when a default or factory policy is saved, and when a run freezes its
  policy, so an imported or older policy cannot bring it back. The editor offers Supervised, Guarded and Custom, without the switches.
* Older data is cleaned on start: `autopilot.json` is deleted, the project field is dropped and stored policies are clamped.
* The edition is unchanged. `createAppServices` takes `autonomy: 'assisted' | 'unrestricted'`, default `unrestricted`; only
  Forgeloop's entry passes `assisted`. The `autopilot` trigger, verification, the template, `pushAutopilotFix` and the Notion
  client stay in shared code because the edition uses them.

* The vault source of ADR-0109 for the project autopilot goes with it (panel, `autopilot.vault`). What stays is what the edition reads: `listAssignedNotes`, `describeVault` and the filter helpers in `shared/autopilot-helpers.ts`; the assisted app still reads, publishes to and gives context from a vault by hand.

## Consequences

* A scheduled or CI run in Forgeloop that reaches a gate is refused, as under `supervised`.
* Run history keeps old runs with the `autopilot` trigger.
