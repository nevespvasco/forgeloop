# ADR-0042: Defaults for new factories

* Status: Accepted
* Date: 2026-12-05

## Context

Some choices are the same for nearly every factory a person makes: where a run works (a worktree, say), the provider
and model, a budget, skills, and which files the model should not see. Each new factory started blank, so they were
set again every time.

## Decision

* `Settings.factoryDefaults` (optional, additive) remembers: provider, model, model strategy, where a run works, budget,
  skills and the file limits (`exclude`, `maxBytes`, `includeTree`).
* A default is saved from the factory ("Use for new factories" beside each block on the Setup page) or edited on
  Settings → New factories. Both write the same value through `withSection` in `@shared/factory-defaults-helpers`.
* `applyFactoryDefaults` runs when a blank factory is made in the renderer and in core's `createFromTemplate`. A default
  only fills what is still unset, so a template's own context, steps and skills win. Imports are not touched.
* **Left out on purpose**: `trustCommands`, `commandAccess` / `unattendedCommandAccess`, `afterOpen.autoFix` and
  `allowUserSkills`. They are safety switches that must be chosen on each factory
  ([ADR-0010](0010-command-steps-approval-and-trust.md), [ADR-0034](0034-cli-command-access.md)). The schema has no
  field for them, so a hand-edited settings file cannot switch one on.
* Defaults live in settings and are never part of an exported factory or flow file.

## Consequences

Starting a factory takes fewer steps. Changing a default never changes existing factories. A new defaultable field must
be added to `FactoryDefaultsSchema`, `sectionValue` and the Settings tab together.

## Amendment (2026-12-05): inside a project

A factory made in a saved project ([ADR-0043](0043-projects-inherited-by-factories.md)) does not take the file limits or
the workspace from these defaults: the project decides them. Provider, model, strategy, budget and skills still apply.

