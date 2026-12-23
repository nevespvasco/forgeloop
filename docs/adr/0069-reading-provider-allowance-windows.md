# ADR-0069: Reading provider allowance windows

* Status: Accepted, amended by [ADR-0177](0177-nothing-hidden-one-purpose-per-screen.md) (the sidebar card of limits is now one figure on its Usage row, and the list is on the Usage page)
* Date: 2026-12-09
* Amends: [ADR-0028](0028-daily-limits-per-provider-and-forecast.md) (it rejected reading the provider's own quota), [ADR-0006](0006-provider-abstraction.md) (CLI usage was only estimated)

## Context

Daily limits (ADR-0028) count what this app ran since local midnight. That is the wrong clock for most providers:

* A **subscription** (the Claude CLI on a Pro or Max login) limits use in a rolling 5-hour window and a weekly window, each
  with its own reset. The app could not tell how close either was, or when it would reset, and it only guessed tokens
  from character counts because the CLI ran with `--output-format text`.
* An **API key** has no balance the key itself can read. Per-minute headroom comes back in response headers, and money spent
  is only in an organisation report that needs a separate admin key.

ADR-0028 left reading the provider's own figures out because it was a network dependency, different per provider and "not
available for CLIs". For the Claude CLI that last part is no longer true: its stream-json output reports both windows.

## Decision

* **A window is one limit with its own clock** (`QuotaWindow` in `src/shared/spend.ts`): kind (`five-hour`, `weekly`,
  `weekly-model`, `per-minute`, `daily`), used fraction, reset time, status (`ok`, `warning`, `blocked`) and where the figure
  came from (`provider` or `local`). A provider's allowance is its windows plus the daily limit counted here; the tightest
  window is the one closest to its limit.
* **The Claude CLI is asked for `--output-format stream-json --verbose`**, set in `buildCliArgs` as the skill switch already
  is, because a saved provider keeps the arguments it was saved with. `core/providers/claude-stream.ts` reads it: the final
  answer, real token counts (cache reads and writes included) and the `rate_limit_event` windows. Output that is not
  stream-json is shown as the answer with the old estimate, so an older CLI still works.
* **No new network calls.** A window is only read from output the provider already sent during a run, and kept per provider in
  `quota.json` (machine-local, never exported). Nothing polls. The note on each meter says how old the report is, and a
  window whose reset time has passed is shown as unused instead of still full.
* **`ProviderConfig.billing`** (`metered` or `subscription`, optional) says how a provider is paid for. On a subscription the
  CLI's dollar figure is what the tokens would cost on the API, not what was paid, so it is left out of the usage and never
  counts against a dollar limit; tokens still count.
* **Hostile input.** Everything on those lines comes from another program: each line is parsed against a schema, numbers are
  checked, unknown shapes and over-long lines are dropped, and a bad line never fails a run.

## Consequences

* Meters show real use and reset times for the Claude CLI (Settings → Providers, overview and each provider). Providers that
  report nothing show only their daily limit.
* A CLI that stopped printing plain text means the answer now comes from the `result` line; the print mode already held the
  answer until the end, so streaming does not get worse.
* **Always visible, at any number of providers.** The sidebar shows one card whose size does not grow: a summary chip
  ("2 used up", "3 close", "All clear"), the three providers closest to a limit with their reset time, and *View all N*.
  That opens a dialog with search by name, an All / Close / Used up filter and a list that draws only the rows in view
  (equal row height, `sliceWindow` in `lib/allowance.ts`), with the arrow keys, Home and End moving through all of it, so a
  thousand providers cost what ten do. A provider that reports no limit shows what it used today instead of nothing.
* The Claude CLI's figures are only as new as its last run. A run-start check, per-minute headroom
  and cache tokens for the Anthropic API, and an opt-in organisation spend report (a new network destination, so its own
  decision) follow separately.

## Alternatives considered

* Poll the provider for its limits: new background network traffic for something runs already tell us for free.
* Ask the user to type their plan's limits and count against them: the real figures are known to the provider, and the plans
  change.
* Keep `--output-format text` and parse the interactive usage screen: not a stable interface.
