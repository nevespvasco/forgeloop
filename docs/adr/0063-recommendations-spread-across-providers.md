# ADR-0063: Recommended models are chosen together and spread across providers that fit equally

* Status: Accepted
* Date: 2026-12-08
* Amends: [ADR-0029](0029-recommended-models-across-provider-families.md)

## Context

"Apply recommended…" picked the best provider for each level one at a time. The Claude CLI scores 3 on every level (its aliases
are known), and a tie went to the app default, then a CLI, then list order, so the first provider took every level. Other
providers rarely did better: a list of local models (`qwen3:8b`, `qwen3:32b`, `llama3.1:70b`) has no tier words, so all read as
"balanced" and the first one was picked for every level. People with Codex and Gemini, or only local models, got a single
provider back although a preset can mix them (ADR-0060).

## Decision

* **Models of one provider are ranked by size when their names say nothing else.** `modelSize` reads the parameter count from
  the id (`8b`, `1.5b`, `8x7b` is 56). When at least two models of a provider have no tier word and different sizes, the largest
  is the most capable level, the smallest the fast one and the rest balanced. A name with a tier word (`pro`, `flash`, `mini`,
  `astra`, `terra`…) keeps it.
* **A provider with no model list scores 2, not 3.** Its own default model is not known to fit a level, so a provider that lists
  a model of the level wins; a lone provider still takes every level.
* **The three levels are chosen together** (`bestAssignment`). Every ready provider offers its best model per level and all
  combinations are compared by: total fit (spreading never costs quality), how well each level suits hosted or local (the most
  capable level on a hosted provider, the fast one on a free local one: `isLocalProvider` is an OpenAI-compatible server on
  localhost or priced at zero), the number of different providers, the most capable level on the app default provider, then
  default, CLI, API and list order.
* **The preview says why.** `RecommendedTierPreset.reasons` has a few words per level ("a model of this level; fits as well as
  Codex CLI"), shown by `describeTierPreset`. Nothing is applied until the user confirms, and built-in presets are not filled
  automatically.
* The same `tierFit` feeds "Use suggested" in a provider's table and the "model of exactly that tier" a run picks when nothing
  is set, so a provider with sized local models now gets its largest one for a strong step and its smallest for a fast one.

## Consequences

* With Claude CLI, Codex and Gemini the recommendation is opus, gpt-6.2-sol and gemini-3.5-flash-lite; with only local models it
  is the 70b, 32b and 8b of the list; with no Claude at all it still spreads over what is ready.
* A provider the user prefers can still be given every level by making it the only ready one or editing the rows.
* The vendors' flagships are still not ranked against each other (no catalogue, as in ADR-0029): equal fit is shared out.
* Tested in `tests/model-strategy.test.ts` (scenario matrix, `modelSize`, `isLocalProvider`).

## Alternatives considered

* **Round-robin over ready providers:** ignores fit, so a weak model could get the most capable level.
* **A catalogue of vendor models with a quality rank:** out of date quickly and wrong for local models.
* **Filling the built-in presets by themselves:** would change which provider runs for existing factories without a confirmation.
