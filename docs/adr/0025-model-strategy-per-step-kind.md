# ADR-0025: Model strategy: provider and model per step kind, one resolver, a recommended preset

* Status: Accepted. The per-kind mapping and the resolver order are superseded by [ADR-0051](0051-model-presets-and-provider-tier-tables.md)
* Date: 2026-12-03

## Context

Different phases of a workflow want different models: a strong one to plan and review, a balanced coder to write and
fix, a fast cheap one for docs. Until now a factory had one default provider/model and every step that wanted something
else had to override it by hand, step by step, in every factory. Nothing showed which model a step would really use,
and the resolution rules lived inside the provider registry (core), out of reach of the UI.

## Decision

* **A kind mapping** `StepKind → { providerId?, model? }` exists at two levels: app-wide in Settings
  (`settings.kindModels`, Settings → Models) and per factory (`factory.kindModels`). Only model step kinds
  (`plan`, `generate`, `review`, `refine`, `test`, `document`, `custom`) can be mapped. A factory's
  `modelStrategy` is `single` (kind mappings ignored) or `by-kind`; unset means `by-kind`, so an existing factory
  follows the app mapping, which is empty until the user fills it. All fields are optional: no schema version bump.
* **One pure resolver**, `resolveStepModel` in `src/shared/model-strategy.ts`, decides the provider and model and says
  why. The order, most specific first:

  `step override > run override > factory kind mapping > app kind mapping > factory default > app default > first ready provider`

  The first layer that names a provider supplies the provider; the model is the first model named at or above that
  layer, else the provider's default. So a layer that names only a model ("same provider, cheaper model") changes the
  model of the provider chosen below it, and a step that picks a provider without a model gets that provider's default,
  as before. The run override (chosen when starting a run) stays above the kind mappings: it is an explicit,
  per-run choice.
* **Stale mappings are skipped, explicit overrides still fail.** A kind mapping whose provider was deleted or disabled is
  skipped and the reason is recorded (`modelSource.notes`), so one stale Settings row cannot break every run. A step or
  run override, or a factory default, that names a missing or disabled provider fails the step with the same message as
  before.
* **The same function runs everywhere.** The provider registry calls it for every model step; the Design tab and the
  in-memory mock API call it to show "what each step will use and why". There is no second copy of the rules.
* **Runs are reproducible.** A new run freezes the app mapping (`run.kindModels`) next to the frozen factory, which
  already carries the factory's own mapping. Resume and re-run reuse the frozen copy, never the current Settings. Each
  step run records `providerId`, `providerName`, `model` and `modelSource` (`{ provider, model, notes? }` layers), and
  `step.started` carries it into the audit trail.
* **The recommended preset is a suggestion the user applies.** `recommendedKindModels` maps plan + review to the most
  capable tier, generate + refine + test to a balanced tier and document to a fast tier, leaves `custom` alone, and
  only uses providers the user has enabled (an API provider also needs its key). Today it knows the Claude family:
  the Claude CLI takes the aliases `opus` / `sonnet` / `haiku`; the Claude API takes full ids, taken from the
  provider's model list when it has one of the family, else `claude-opus-5-5` / `claude-sonnet-5-5` /
  `claude-haiku-5-5`. It prefers the app default provider, then a CLI, then an API. Kinds it cannot fill stay unset and
  the dialog says so. It is never applied by itself: the user clicks **Apply recommended…** and confirms a dialog that
  lists every row it will set.
* **Imports** keep the factory's mapping but drop entries whose provider does not exist on this machine (like step
  overrides).

## Consequences

* The UI and the engine cannot disagree about which model a step uses: both call `resolveStepModel`
  (tests: `tests/model-strategy.test.ts`, `tests/renderer-models.test.ts`, e2e step 6f2).
* A user can switch a whole factory to "one model" with a single toggle, or give every factory a sensible split from
  Settings once.
* Model names in the preset age. They live in one table in `src/shared/model-strategy.ts`; when a family changes, that
  table and its tests change. Families other than Claude get a preset only when someone adds their tiers there.
* Settings changes do not affect runs already started, resumed or re-run, which is what history needs, but it means a
  re-run of an old run does not pick up a new mapping. Start a new run for that.

## Alternatives considered

* **Kind mappings above the run override.** Rejected: the run override is the most deliberate choice a user makes
  ("run this one with X"); letting a Settings row silently beat it would be a surprise.
* **Resolution inside the registry only (core).** Rejected: the Design tab could then only guess, and the mock API
  would keep a third, drifting copy of the rules.
* **Failing a run when a kind mapping names a missing provider.** Rejected for mappings (a stale app-wide row would
  break every factory); kept for explicit overrides, where failing is the honest answer.
* **Applying the recommended preset on first run or when a provider is enabled.** Rejected: it changes which model
  (and so what it costs) behind the user's back. One click plus a confirmation is cheap enough.
* **Re-reading Settings on resume / re-run.** Rejected: a resumed run must reuse the models of the run it continues.
