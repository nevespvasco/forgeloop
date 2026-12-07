# ADR-0051: Model presets and one tier table per provider; the per-kind mapping is gone

* Status: Accepted
* Date: 2026-12-06
* Supersedes: the per-kind mapping and the resolver order of [ADR-0025](0025-model-strategy-per-step-kind.md)
* Amended by: [ADR-0059](0059-presets-carry-models.md) (a saved preset also carries the models)
* Amends: [ADR-0037](0037-step-difficulty-tiers-and-loop-escalation.md), [ADR-0042](0042-defaults-for-new-factories.md), [ADR-0045](0045-editable-templates-and-the-two-creation-flows.md)

## Context

The Model strategy card showed a "model per step kind" section away from the steps. It listed kinds, not the user's steps (a
device or command step never appeared), and it repeated what each step's own Model row already says: a tier, or "always use
this provider and model". Three ways to say the same thing (kind, tier, step) made it hard to tell which one won.

What people actually want to choose is how demanding the work is (cheap, balanced, or the best model) and, separately, which
model that means for the provider they use.

## Decision

* **A preset sets each step's tier; it never names a model.** Economy (plan and review balanced, everything else fast),
  Balanced (plan and review strong; generate, refine, test and custom balanced; document fast) and Quality (everything strong
  except document, balanced). `src/shared/model-presets.ts` holds them, with the helpers to apply, compare and derive them.
  Balanced is also what an **Auto** step (no tier) resolves with, so `RECOMMENDED_TIERS` is `PRESET_TIERS.balanced`.
* **The preset is stored on the factory** (`factory.modelPreset`) and the app default in Settings → New factories
  (`factoryDefaults.modelPreset`). Choosing one writes the tier on every model step (loop and group bodies included); a new step
  gets the preset's tier for its kind. Which preset a factory is on is *derived* from its steps (`matchingPreset`): a hand edit
  shows as **Custom**, and choosing a preset over a Custom setup lists what changes and asks first.
* **Presets can be saved and reused.** Settings keeps up to 20 (`settings.savedPresets`: name, a tier per kind, an optional
  provider). "Save as preset…" takes the most common tier per kind; Settings → Models can also make one from scratch
  ("New preset…") and apply it to factories the user ticks ("Use in factories…"), the same write as picking it in each factory. Saved presets live only in Settings: an export or flow file
  keeps `modelPreset` only when it is a built-in id, and an import never gets a machine's saved presets.
* **Each provider has its own tier table** (`settings.providerTierModels`: provider → tier → model), edited in Settings →
  Models (the default for a level when a preset names none). Frozen on each run as `run.providerTierModels`.
* **The per-kind mapping is removed everywhere** (factory, Settings, template, run, resolver). The factory's own
  `tierModels` stays as "this factory's overrides per tier".
* **One resolver, new order** (`resolveStepModel`):

  Provider: `step > run override > factory tier row > factory provider > app default > first ready provider`.
  Model: `step > run override > factory tier row > the provider's tier table > an exact tierFit suggestion > factory model (only when the provider is the factory's, and no tier applies) > the provider's default`.

  `ModelLayer` is now `step | run | factory-tier | factory | app | auto`; the model source adds `provider-tier`,
  `tier-suggested` and `provider-default`. History keeps showing runs recorded with the old layer names (`layerLabel` falls back).
* **`modelStrategy` keeps its stored values** `single` and `by-kind`. `by-kind` now means "difficulty tiers apply"; the UI says
  "One model for every step" or a preset.
* **"Add steps with AI" fills every field.** The planner asks for a tier and reason, a `ref`, per-step `skills`, `remember` and
  a `when` condition on an *earlier* step. Model output is hostile: skills are filtered to ones that exist, a condition is
  dropped unless it can run (known earlier ref, a value under 200 characters, a regex that passes `conditionRegexProblem`),
  and `remember` counts only when it is literally `true`. The dialog fills a missing tier from the factory's preset, always
  offers the strategy ticked, and shows each step's skills, memory and condition. Applying prunes a condition whose source the
  user left out.

## Consequences

* A step with a tier now uses that tier's model even when the factory names a model of its own (the tier wins; before, the
  factory model won). A step whose only override is a provider takes that provider's model *for the step's tier*.
* ADR-0037 rejected suggesting a model for a tier on its own; this reverses it for exact matches only (`tier-suggested`), so a
  provider with no table row still gets a sensible model. A weaker match is never used silently.
* No `SCHEMA_VERSION` bump ([ADR-0048](0048-no-compatibility-with-pre-release-data.md)): the old keys are stripped on load and
  disappear on the next save; old runs keep them as unused data. The new Settings fields fall back to unset on a bad entry
  instead of resetting all settings.
* One place to say how demanding a step is (the step, or a preset that writes it), and one to say which model that is (the
  provider's table), instead of three.
