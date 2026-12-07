# ADR-0052: A narrower limit is never above a wider one, and a run stops at a daily limit

* Status: Accepted
* Date: 2026-12-07
* Amends: [ADR-0017](0017-run-start-guards-idempotency-and-daily-budget.md) ("a running run is never killed by it"),
  [ADR-0028](0028-daily-limits-per-provider-and-forecast.md) (refuse only at start)

## Context

Spending can be limited in four places, each enforced on its own: the daily limit for all providers, each provider's daily
limit, the factory's run budget, and the run budget new factories start with. Nothing compared them. A user could set a
daily budget of $5 for all providers and $50 on one factory's run, or a provider limit above the all-providers one, and
the looser value looked as if it applied. Worse, the daily limits only refused a run at start, so one run with a high (or
no) budget could spend far more than the whole day allows.

## Decision

* **The daily limits for all providers are the ceiling.** A provider's daily limit and a factory's run budget (and the
  default for new factories) cannot be saved above them: the field refuses the value and names the limit that is lower
  (`ceilingProblem` in `shared/spend.ts`). A value saved before the wider limit was lowered stays stored, and the field
  says what applies (`cappedNote`). Lowering the wider limit is always allowed: it is the restrictive one.
* **A run freezes the daily limits when it starts** (`Run.dailyLimits`: all providers, and each provider that has one;
  `runDailyLimits`), resumes and re-runs included, since they take the limits as they are now. The engine stops the run as
  failed once *its own* spending passes one of them (`runLimitExceeded`), checked with the factory budget before and after
  every step. A provider's limit counts only that provider's steps. Steps a resume copied are the earlier run's money and
  are left out, as in the daily totals.
* The run's budget meter shows the lower of the factory budget and the daily limit for all providers (`effectiveRunBudget`),
  and the stop reason starts with "Budget exceeded" like the factory budget's.
* A run is capped by a *whole* day's limit, not by what is left of today: the start guard already refuses a run once a
  limit is reached, and cutting a run at "what is left" would make the same factory stop at a different point every time.

## Consequences

* No configuration can make one run spend more than a day may, and every limit shown is one that can actually apply.
* A run already over half of today's budget can still use a whole day's budget on its own; two such runs pass the daily
  limit. The daily limit stays a seat belt, not accounting (ADR-0017).
* The ceiling is only the all-providers limit for a run budget, not a provider's: a run may use several providers. The
  provider's limit is enforced on that provider's steps inside the run instead.
* `Run.dailyLimits` is optional and additive; runs from before simply have none.
* Tested in `tests/spend.test.ts` (ceilings, notes, frozen limits, own spending), `tests/engine-features.test.ts` (stop at
  the all-providers and at a provider's limit) and `tests/backend.test.ts` (through the services).

## Alternatives considered

* **Warn only.** Leaves the looser value looking real; the user asked for it to be impossible.
* **Refuse to lower the wider limit while a narrower one is above it.** Blocks the restrictive change people make in a
  hurry; capping the narrower one is safer.
* **Cap the run at today's remaining budget.** Strictest, but makes runs stop at unpredictable points.
