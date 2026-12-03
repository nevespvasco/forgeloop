# ADR-0017: Run start guards: idempotency key and daily budget

* Status: Accepted (daily budget extended by [ADR-0028](0028-daily-limits-per-provider-and-forecast.md): per provider, in tokens, with a forecast)
* Date: 2026-12-03

## Context

Starting a run costs money and can have side effects (commands, files). Two failure modes showed up once runs could
start from a work item: a double click or a retry after a timeout starts the run twice, and a day of many runs can pass
the spending a person is comfortable with even though each run is inside its own budget (ADR-0011).

## Decision

* `StartRunOptions.requestId` is an optional idempotency key (`[\w.:#/@-]`, at most 100 characters). The run manager
  keeps in-flight starts by key, and otherwise looks the key up in the persisted run index (`RunSummary.requestId`).
  A second start with the same key returns the first run instead of creating another, including for simultaneous calls
  and after a restart. Callers that do not pass a key behave exactly as before.
* `settings.dailyBudgetUsd` is an optional ceiling on estimated cost from local midnight. Before any run starts
  (manual, re-run, resume or scheduled) the manager adds up the cost of today's runs; at or above the ceiling it refuses
  with a message that says how much was spent and where to change it. Runs without a price add nothing, so the guard is
  only as good as the user's price list (ADR-0011). It is checked at start only: a running run is never killed by it.

## Consequences

* The Work page starts runs with a key derived from the item, so repeated clicks and retries are safe.
* The budget is a seat belt, not accounting: estimates, local time zone, start-time check.
* Tested in `tests/integrations-services.test.ts` (simultaneous and later starts with one key, invalid keys, refusal,
  re-run refusal, raising the budget, unpriced runs). The lookup reads the persisted index, which is why a key also
  holds after a restart; that path is not exercised by a restart test.

## Alternatives considered

* Deduplicate by input text: wrong, the same task text is legitimately run twice.
* Enforce the budget while a run is in progress: would turn a surprise stop into a lost run; the per-run budget
  already does that for a single run.
