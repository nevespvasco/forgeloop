# ADR-0028: Daily limits per provider and in tokens, with a forecast before each run

* Status: Accepted
* Date: 2026-12-03
* Extends: [ADR-0017](0017-run-start-guards-idempotency-and-daily-budget.md) (daily budget), [ADR-0011](0011-cost-as-user-priced-estimates.md) (cost as estimates)

## Context

ADR-0017 added one daily ceiling: estimated USD for all runs together. Using it showed three gaps:

* Spending is per provider. A paid API key and a subscription CLI have different allowances, and one should not use up
  the other's room.
* A CLI on a subscription has no per-token price, so a USD limit never counts it. What matters there is how many
  tokens a day it uses.
* The limit was only visible as a refusal. Nothing showed how much of the day was used, or that the next run was about
  to pass the limit.

## Decision

* **Two measures, two scopes.** A daily limit can be set in USD and/or in tokens, for all providers together
  (`settings.dailyBudgetUsd`, `settings.dailyMaxTokens`) and per provider (`ProviderConfig.dailyBudgetUsd`,
  `dailyMaxTokens`). All optional and additive: older files stay valid. Tokens count whether or not a step is priced.
* **One pure module.** `src/shared/spend.ts` tallies usage per provider from the step runs (steps a resume copied from
  an earlier run are left out: that run already counted them), builds today's report (local midnight until now),
  estimates the next run and checks the limits. Core enforces with it, the UI and the mock API show it, so numbers and
  wording are the same everywhere.
* **Refuse only at start, and only for what the run uses.** Before a run starts (manual, re-run, resume, scheduled,
  CI fix) the start guard refuses when a limit is already reached: the all-providers one, or that of a provider the
  run will call. Which providers a run calls comes from the same resolver the engine uses (ADR-0025), with "first
  ready provider" resolved by core. A running run is never stopped by a daily limit (unchanged from ADR-0017).
* **Forecast, not a guess.** `spend.forecast(factoryId, override)` estimates one more run from the factory's own recent
  runs: the mean of the last 10 successful runs (or of any finished runs that used a model, when none succeeded), with
  the costliest as the upper end, overall and per provider. A limit a typical run would pass is a *warning* (the Run tab
  asks to confirm); one only the costliest run would pass is a *caution* (shown, no question). Without history there
  is no estimate and nothing is guessed.
* **Visible.** Settings → General shows today's use against each limit, all providers and per provider. Each provider
  shows its own in its editor. The Run tab shows the forecast and any limit in the way before the run starts.

## Consequences

* A factory that runs on a subscription CLI can now be held to a daily token allowance.
* The estimate is only as good as the history: a factory whose runs vary a lot gets a wide range, a new factory gets
  none. A provider the run will use but never used before is estimated at zero.
* Still a seat belt, not accounting (ADR-0017): estimates, local time zone, checked at start. Two runs started at the
  same moment can both pass the guard.
* The report reads today's runs in full (step runs carry the provider). That is a few files a day; the run index is not
  changed.
* Tested in `tests/spend.test.ts` (tally, report, estimate, checks, planned providers, and through the app services:
  per-provider refusal, unpriced tokens, forecast warning then refusal), `tests/renderer-spend.test.ts` and the e2e
  smoke test (bridge, Run tab warning, refusal).

## Alternatives considered

* Stop a run in progress when a daily limit is passed: turns a surprise into a lost run; the factory budget already
  does that for one run (ADR-0011).
* Count per-provider spend in the run index: faster, but changes a stored shape for something a day's worth of files
  answers.
* Estimate from the prompt size before the run: misses loops, retries and output length, which dominate; the factory's
  own history is a better predictor.
* Read the provider's own quota or rate-limit headers: a network dependency, different per provider, and not available
  for CLIs.
