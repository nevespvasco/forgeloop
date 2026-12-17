# ADR-0149: Factories follow their template's versions

* Status: Accepted
* Date: 2026-12-17
* Changes: [ADR-0045](0045-editable-templates-and-the-two-creation-flows.md) (editable templates)
* Keeps: [ADR-0010](0010-command-steps-approval-and-trust.md) (command trust)
* Builds on: [ADR-0027](0027-custom-templates-from-factories.md) (templates leave the machine's switches out)

## Context

A team improves a template (a better review step, a new check) and the factories made from it last month never hear of it. Copying
steps by hand is tedious and easy to get wrong, and silently changing running workflows would be worse.

## Decision

* **`CustomTemplate.version`** (default 1) goes up by one each time the template's shape is saved again (`saveFromShape` with
  `update`); renaming does not change it. A shipped template is version 1, so the user's edited copy that replaces it starts at 2.
* **`Factory.templateVersion`** is set when a factory is made from a template (unset = 1). It travels with an export, like `templateId`.
* **`factories.templateUpdate(id)`** says what a newer version would change: step titles added, removed and changed (kind,
  instructions, review, condition, command, routes), and whether the model choices differ. The template followed is the user's copy that
  replaces a shipped one, else the template with that id (`templateFor`).
* **`factories.applyTemplateUpdate(id, version)`**, on a press after a confirmation, takes the template's steps, task hint, skills and
  model choices, and sets `templateVersion`. It is refused when the template moved on since the person looked, or the factory already
  has that version. The steps are made safe like an import: providers this machine does not have are cleared, levels only another
  machine has go back to "Auto", and a pull request never fixes checks by itself.
* **Never touched**: command access, the autonomy policy, the budget, the schedule, the project, the workspace, the files the model
  sees, roles and scorers. The previous steps stay in the factory's version history.
* **Command trust**: kept, except when the new version holds a command or device step whose text the factory does not already have.
  Trust is then switched off, as on import (ADR-0010), and the confirmation says so: text nobody here has read never runs unasked.
* **Nothing is applied by itself**: the factory's steps view shows a notice with "Not now" and "Update the steps…".

## Consequences

* An improved template reaches its factories with one press each, and the person sees what changes first.
* A factory whose steps were edited by hand loses those edits on update; the confirmation says so and the version history keeps them.
* Tested in `tests/template-updates.test.ts` and in `tests/api-contract.test.ts` (the same answers from the core and the preview).

## Alternatives considered

* **Merging the template's changes into edited steps**: three-way merges of prompts are hard to show and easy to get wrong; replacing,
  with the old version kept, is predictable.
* **Updating factories automatically**: a workflow would change under a person without them deciding it.
