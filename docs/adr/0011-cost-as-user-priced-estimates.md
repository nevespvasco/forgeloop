# ADR-0011: Cost as user-priced estimates, with budgets

* Status: Accepted
* Date: 2026-12-03

## Context

Users want to know and cap what a run costs. Provider prices change and differ by plan; CLI providers report no
reliable usage; subscription use has no per-token price at all.

## Decision

* Prices are **entered by the user** per provider, USD per million tokens, per model with a `*` fallback. Hosted
  presets ship without prices (the local model preset ships `0`).
* The engine multiplies reported (or estimated) tokens by the configured price per step and sums into
  `run.usage.costUsd`. Steps without a price are excluded and the total is labelled an estimate; if nothing is priced
  it stays undefined.
* A factory `budget` (`maxCostUsd`, `maxTokens`) is checked before and after each step and before each retry; the run
  then fails with "Budget exceeded".

* Cached input (added later): `Usage.inputTokens` is always the whole input; `cacheReadTokens` and `cacheWriteTokens` are
  optional parts of it. `Price` may carry `cacheReadPerMTok` and `cacheWritePerMTok`. Unset, a cache read is priced like
  ordinary input (so a total is never too low) and a write at 1.25 × the input price. With no cache tokens the formula is the
  old one, so runs saved before these fields total the same.

## Consequences

* No stale built-in price table to maintain or get wrong; the cost of that is a one-time setup step.
* Budgets are enforced at step boundaries, so a single very long step can overshoot.

## Alternatives considered

* A bundled price list: convenient, quietly wrong after a price change.
* Fetching prices online: adds a network dependency the product otherwise avoids.
