# ADR-0029: Recommended models across provider families, and shipped providers that are added

* Status: Accepted
* Date: 2026-12-03
* Amends: [ADR-0025](0025-model-strategy-per-step-kind.md) (the preset knew only the Claude family). Amended by [ADR-0063](0063-recommendations-spread-across-providers.md): the levels are chosen together and spread over equal fits

## Context

**Apply recommended** could only produce Claude models. A default provider that was not Claude (Codex, Gemini, OpenAI,
a local model) was filtered out before the default was even preferred, so the Claude CLI always won, and one provider
took every kind.

Separately, Settings → Providers always listed all six shipped providers, while **Add provider** offered three blank
kinds that looked like repeats, and the default-provider select in General listed whatever the catalogue held.

## Decision

* **Per-kind best fit.** `tierFit(provider, tier)` scores how well a provider serves a tier: 3 for a model of that tier
  (or no known models, so its own default is assumed to suit any tier), 2 or 1 for the closest other tier it has.
  Claude keeps its table (CLI aliases, API ids). Any other provider is judged by `modelTier(name)`, a name heuristic
  (`mini`, `lite`, `haiku` fast; `opus`, `pro`, `ultra`, `max`, `o<n>` strong; the rest balanced) over its model list
  and default model, including the family words OpenAI and Google use for tiers (`astra`, `carbon`, `terra`, `luna`).
  The shipped Codex, Gemini and OpenAI lists hold one current id per tier from each vendor's own model page; they
  are suggestions (free text is always allowed), and the user's own list is what the recommender reads.
* **Choice per kind**: highest score, then the app default provider, then a CLI before an API, then list order. One
  ready provider therefore takes every kind, and a non-Claude default no longer loses to the Claude CLI.
* **Ready** means added, enabled and, for a keyed API, with a key stored.
* **Shipped providers are added, not always listed.** `ProviderConfig.added` (optional, additive): `false` means a
  shipped preset the user has not added. The list and the default-provider select show `isProviderAdded` providers;
  **Add provider** offers the rest, then custom entries. Removing a shipped provider saves `added: false, enabled:
  false` (its key stays) and clears the default if it was one; custom providers are still deleted. A file written before
  the flag keeps presets the user enabled and drops untouched ones from the list.
* Presets moved to `src/shared/provider-presets.ts` so the dev:ui mock seeds the same list.

## Consequences

* The preview dialog may name several providers; a user who wants one provider for everything makes it the only ready
  one or edits the rows.
* The name heuristic can misread an unusual id; the rows stay editable and the dialog shows every pick first.
* Tests: `tests/model-strategy.test.ts` (scenario matrix), `tests/renderer-models.test.ts`, `tests/provider-store.test.ts`.

## Alternatives considered

* A catalogue of vendor model ids with tiers: out of date quickly, and wrong for local models.
* Default provider first for every kind: simple, but a local balanced model would plan and review.
* Hiding shipped providers by deleting them: they would need to be recreated by hand, losing their command and flags.
