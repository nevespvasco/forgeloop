# ADR-0146: Named roles that steps take

* Status: Accepted
* Date: 2026-12-17
* Builds on: [ADR-0037](0037-step-difficulty-tiers-and-loop-escalation.md) (tiers), [ADR-0135](0135-each-step-asks-the-claude-cli-for-an-effort.md) (effort), [ADR-0020](0020-skills-untrusted-instructions.md) (skills)

## Context

Three review steps that should all "review like a strict senior engineer" each carried their own copy of the same instructions, level
and skills. Changing the reviewer meant editing every copy, and they drifted.

## Decision

* **`Factory.roles`** (at most 12): `{ id, title, system?, skills?, tier?, effort?, providerId?, model? }`; **`Step.roleId`** names one.
* **A role only fills what the step left unset** (`withRole` in `shared/roles-helpers.ts`, pure and Zod-free). The role's
  instructions come first and the step's own are added after them. A provider and model are taken from the role only as a pair, and
  only when the step chose neither.
* **Applied once, when the run is created** (`createRun`): the run stores the steps as they ran, so history, resume and the audit
  trail show the real instructions. `resolveStepModel` applies the role too, so estimates and the model table agree with the run;
  applying it to an already resolved step changes nothing.
* **Portability**: `roles` travels. Like a step, it loses a level only this machine has on export, and a provider this machine does
  not have on import. Role text is instructions the user wrote; it is never template-rendered differently from a step's system text.
* Picking a role with a level on a step clears the step's own level, so the role's shows. Removing a role clears it from its steps.
* All fields are optional and additive; no `SCHEMA_VERSION` bump.

## Consequences

* One place to change a reviewer, a planner or a writer across a workflow.
* A saved workflow folder (ADR-0143) keeps a role's instructions inside `flow.json`, not as a Markdown file; a later change can move them.
* Tested in `tests/roles.test.ts` and `tests/factory-portability.test.ts`.

## Alternatives considered

* **Roles in Settings, shared by every workflow**: a role is part of how a workflow works and should travel with it; a machine-wide
  list would make an exported workflow depend on this machine.
* **Resolving roles at every step instead of once**: the run would then not record what was sent, and a role edited mid-run would
  change a running workflow.
