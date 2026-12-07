# ADR-0037: Step difficulty tiers, a tier mapping, and escalation inside loops

* Status: Accepted. The tier mapping is now one table per provider ([ADR-0051](0051-model-presets-and-provider-tier-tables.md)); the levels are configurable ([ADR-0060](0060-model-levels-and-built-in-preset-models.md))
* Date: 2026-12-04

## Context

ADR-0025 picks a step's model from its **kind**: plan and review get the most capable tier, generate, refine and test a
balanced one, document a fast one. The kind says what a step does, not how hard it is. Two `generate` steps, one that
renames a variable and one that writes an OAuth flow, get the same model, and nothing that knows the task has a say: the
planner that writes the steps never comments on models, and the recommended preset never looks at the steps.

Two observations shape the answer. A strong plan already carries the hard thinking, so the step that follows it can
usually be balanced. And when a balanced model is not enough, it shows: a review or test loop keeps going round. Paying
for the strong model only then is cheaper than paying for it up front.

## Decision

* **A step may carry a difficulty tier.** `Step.tier` is `strong`, `balanced` or `fast`; `Step.tierReason` (at most
  300 characters) says why, for people. Both are optional. A step without a tier behaves exactly as before.
* **A tier mapping** `tier → { providerId?, model? }` exists at the same two levels as the kind mapping: per factory
  (`factory.tierModels`) and app-wide (`settings.tierModels`). It has three rows, so choosing concrete models is done
  once, not per kind and not per step.
* **The resolver gains two layers, above the kind layers**, because a tier belongs to one step and is more specific:

  `step override > run override > factory tier > app tier > factory kind > app kind > (kind's usual tier) factory tier > app tier > factory default > app default > first ready provider`

  The first tier layers apply only to model steps that have a tier, and only when the strategy is not `single`. A step
  with a tier whose tier has no mapping at either level falls through to the kind layers, with a note saying so.
* **"Auto" means the kind's usual tier.** A step without a tier that no kind mapping covers uses the tier its kind
  usually needs (`RECOMMENDED_TIERS`: plan and review most capable, generate, refine and test balanced, document fast;
  custom none) through the same tier mapping. So the label the editor shows for Auto ("Review: most capable") is what
  the step gets once the tier mapping is filled, while a kind mapping someone already set keeps winning. A stale row
  in these fallback layers is reported only when the step actually reaches them.
* Stale tier rows (missing or disabled provider) are skipped with a note, like kind rows. `modelSource` records the
  tier, whether it came from escalation, and whether it was the kind's usual tier (`tierFromKind`).
* **Loops can escalate.** `escalateAfter: n` on a loop step makes every model step in its body resolve as `strong` from
  pass `n + 1` on. A step's own override still wins; with no `strong` row mapped, escalation changes nothing and the
  step records why. Planned providers and the spend guard count the escalated passes too.
* **Runs freeze the app tier mapping** (`run.tierModels`) next to the app kind mapping. Resume and re-run reuse the
  frozen copy. A run started before this change has none, so its resume resolves as it did.
* **The planner suggests tiers.** Its proposal may carry `tier` and `why` per step; both are checked (enum, length cap)
  because model output is hostile, and the prompt tells it that the step after a strong plan is normally balanced.
  The planner never names a provider or a model.
* **Existing steps can be rated on request.** `planner.suggestTiers` sends the steps' titles, kinds and raw prompts
  (never rendered, so no `{{files}}`, `{{memory}}` or secrets) to the provider the user picks and returns
  `{ id, tier, why }` for ids that were asked about. The UI shows what would change and applies it only after the user
  confirms. Nothing is ever applied by itself.
* **The recommended preset also fills the tier mapping** (`recommendedTierModels`), from the same `tierFit` as the kind
  preset, behind the same confirmation.
* **Imports** keep step tiers (they are not secrets or machine-specific) and drop tier rows whose provider this machine
  does not have, as for kind rows.

## Consequences

* Difficulty is decided where the task is known (planner, or the user looking at the steps), and the model is decided
  in one three-row table. Filling those three rows alone gives every step a sensible model; the kind mapping keeps
  working, and winning for steps without a tier, for anyone who set it.
* The Design tab shows a tier per step next to what it will use, so the choice is made with the steps in view.
* Escalation makes a loop's later passes more expensive by design. The forecast and the daily-limit guard include the
  `strong` provider when a loop can escalate.
* Tests: `tests/model-strategy.test.ts` (resolver, preset, import, freezing), `tests/engine-features.test.ts`
  (escalation), `tests/services.test.ts` (planner parsing), `tests/renderer-models.test.ts` (table rows).

## Alternatives considered

* **The planner picks the provider and model.** Rejected: model output would land in `providerId`, the planner does
  not know which providers the user has or what they cost, and model names age.
* **Resolve a tier straight to a model with `tierFit` at run time, without a mapping.** Rejected: adding a provider
  would silently change which model (and what cost) every tiered step uses, which ADR-0025 already ruled out.
* **Replace the kind mapping with the tier mapping.** Rejected: it would break every factory and Settings that already
  map kinds, for no gain to the factories that do not set tiers.
* **A local heuristic (prompt length, `{{files}}`, kind) to set tiers.** Rejected as the main source: it is easy to
  fool and hard to explain. The kind's recommended tier stays the default shown for steps without one.
* **Escalate on any failure, not by pass number.** Rejected: a loop's passes are its retry mechanism; "pass n + 1 and
  later" is predictable, shows in the editor, and needs no judgement of what counts as failing.
