# ADR-0060: Model levels are configurable, and every preset can mix providers

* Status: Accepted
* Date: 2026-12-07
* Amends: [ADR-0037](0037-step-difficulty-tiers-and-loop-escalation.md), [ADR-0059](0059-presets-carry-models.md)

## Context

With several providers connected, people wanted a preset to use different ones at once (the most capable level on one, the
cheap level on another). Only presets they saved could name a provider per level, and the built-in ones (Economy, Balanced,
Quality) named no models at all, so a factory on one used a single provider: the factory's or the app's. The three levels were
also fixed in code, so nobody could rename them or add a level such as "deep reasoning" with its own model.

## Decision

* **Levels are data.** A level is `{ id, label, description? }`. The three built-in ones keep their ids (`strong`, `balanced`,
  `fast`) and can be renamed and redescribed; they cannot be deleted, because a loop escalates to `strong` and "Auto" reads the
  Balanced preset. The user can add up to `MAX_MODEL_LEVELS` (8) levels in all; their ids start with `level-`. They are stored
  in `settings.modelLevels` (optional, additive: absent means the three built-in ones). `ModelTier` is now a string; the
  schema accepts the built-in ids and `level-…` only.
* **Every provider has a row per level** in Settings → Models → "Default model per level". It is the fallback when a preset
  or a step names a provider but no model. The suggestions (`tierFit`, "Use suggested", "Apply recommended") only know the
  three built-in levels; a level of the user's with no row uses the provider's default model.
* **Every preset can mix providers.** A saved preset already had `tierModels` (ADR-0059); built-in presets now have theirs in
  `settings.builtInPresetModels` (preset id → level → provider and model), edited with *Edit models…* in Settings. Their tier
  per kind of step stays fixed, so "Auto" and the preset match keep meaning what they did. `withPresetModels` reads both, and a
  factory with no preset follows Balanced. The resolver is unchanged: the preset's rows arrive as the factory's tier row.
* **A level that is gone is Automatic.** `resolveStepModel` takes the list of levels; a step on one that is not in it resolves
  with the tier its kind usually needs and says so in `notes`. Deleting a level removes its rows from the provider tables and
  from every preset, sends a preset's kinds of step back to the Balanced preset's level, and leaves steps as they are.
* **Levels the user made stay on this machine,** like a saved preset's id: exports, committed flow files and saved templates
  drop the step's `tier` and the tier row of such a level, and an import drops them as well. Agents (ACP) get the thought level
  only for the three built-in levels. The planner and *Suggest tiers* only know the built-in ones, so a model never sees or
  returns a local id.
* **The explainer card is gone.** "How a step's model is chosen" was five lines of text in Settings with nothing to
  configure; the order lives in `docs/architecture.md`, and a factory's Task tab already shows which model each step will use
  and why. Its one extra fact (runs keep a copy of the tables) moved into the tip of the per-provider table.
* **A provider that was deleted or switched off is never swapped silently in an attended run.** Deleting a provider first lists
  what names it (`providerUsage` in `shared/provider-usage.ts`: the app default, the new-factory default, presets and factories),
  then clears only the two defaults. Presets, factories and steps keep naming it and show it as deleted or disabled; a preset
  is not saved, and a run started from the UI (Task tab, header, Work inbox, CI panel) does not start, until another provider
  is chosen for every place the run would reach (`providerBlockers`, preset rows included). Core is unchanged: an unattended
  run still skips a stale preset row with a note, as ADR-0037 says.
* **No new data on the run.** The tier tables are still frozen on the run; the levels are read from Settings when a step
  resolves, so a level deleted between a run and its resume turns that step into Automatic, with a note.

## Consequences

* One preset can send planning to one provider and docs to a local model; a factory still only picks a preset.
* Editing a built-in preset's models changes every factory on it from its next run; *Reset* returns it to the provider defaults.
* `ModelTier` loses its compile-time union; the three built-in ids are `BuiltInTier`, and code that needs exactly those three
  (`TIER_LABELS`, the Claude aliases, the planner's schema) uses that type.
* A levels list the user made is part of Settings, which is never exported.

## Alternatives considered

* **A single global table "level → provider and model" for the built-in presets.** Simpler, but then Economy and Quality could
  not differ in which providers they use, and it adds a third layer beside the provider tables and the presets.
* **Freezing the levels on the run.** Would keep a resume identical after a delete, at the cost of another field copied through
  the run manager, the mock and every resolver caller; an Automatic step with a note is an acceptable result for a rare case.
