# ADR-0059: A preset carries the models too; a factory picks one and follows it

* Status: Accepted
* Date: 2026-12-07
* Amends: [ADR-0051](0051-model-presets-and-provider-tier-tables.md). Built-in presets carry models too: [ADR-0060](0060-model-levels-and-built-in-preset-models.md)

## Context

After ADR-0051 the Model strategy card of a factory showed, under Advanced, three layers at once: the steps, the provider's
model per tier (shared by every factory, also in Settings) and "this factory's overrides per tier". People could not tell which
one won, and they were editing app-wide settings from inside one factory. What they wanted was to prepare a few complete
setups in Settings and pick one per factory, with a simple way to make a different one.

## Decision

* **A saved preset holds the models as well as the tiers.** `SavedPreset.tierModels` (tier → provider and model, optional and
  additive; no `SCHEMA_VERSION` bump) sits next to `kindTiers`. A level left empty uses the provider's default model for it,
  from the tier tables that stay in Settings → Models ("Default model per level").
* **A factory follows its preset.** `withPresetModels` (`src/shared/model-presets.ts`) returns the factory with the saved
  preset's `tierModels` in place of its own rows. The core applies it where a run starts, where spend is checked, and for export
  and "Save as template", so the run's frozen `factory` holds the models it used (resume and re-run reproduce them) and an
  exported flow keeps them although the saved preset id never leaves the machine (ADR-0051). The stored factory is never
  rewritten with the preset's rows, so editing the preset changes every factory on it. The resolver is unchanged: the preset's
  rows arrive as the factory's tier row.
* **Tiers still live on the steps.** Saving an edited preset writes its new tiers on the factories that were on the previous
  version (`factoriesFollowing`); a factory whose tiers were set by hand shows as Custom and keeps them.
* **One editor.** `PresetEditorDialog` (name, tier per kind of step, model per level) is used by Settings → Models (new, edit)
  and by the factory's **Customize…**, which saves a *new* preset and switches the factory to it. Presets are listed in Settings
  first (built-in ones read-only), then the default model per level for each provider.
* **The factory card shows less.** Preset, a hint, Customize…, a link to Settings, and a read-only "What each step will use".
  The provider table and the per-factory tier rows are no longer edited there. A factory that still has its own rows (from a
  template or an import) shows a note with a way to remove them; they still apply when its preset names no models.
* **Deleting a preset** leaves the factories on it with the tiers their steps have and with the provider's default models.

## Consequences

* Choosing models is a Settings task done once; a factory only picks. Changing a model for many factories is one edit.
* A run started before an edit keeps its models; the next one uses the edit. Tested in `tests/backend.test.ts`.
* A factory's own `tierModels` remain in the data model (templates, imports, e2e) but have no editor: that is deliberate, and
  the way to get different models for one factory is Customize….
* Built-in presets name no models until the user gives them some (ADR-0060), so a factory on one uses the provider defaults unless it carries its own rows.

## Alternatives considered

* **Tiers-only presets, hide the two tables in the factory.** Simplest, but a "set" would still not be able to say which model
  it means, so the user would keep editing a global table to change one factory's behaviour.
* **Copy the preset into the factory when picked.** Simple to reason about, but editing a preset would silently change nothing
  for the factories already using it.
