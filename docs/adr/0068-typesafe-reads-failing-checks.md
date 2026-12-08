# ADR-0068: TypeSafe can read a failing pull request's logs and suggest a re-run, behind its own switch

* Status: Accepted. Extends [ADR-0066](0066-typesafe-judged-conditions.md), [ADR-0067](0067-typesafe-in-the-planner.md) and [ADR-0022](0022-following-pull-request-checks-and-proposing-fixes.md) (following checks, fix runs)
* Date: 2026-12-08

## Context

An automatic fix run is the expensive answer to a red build, and often the wrong one: a timeout, a registry hiccup or a flaky
test is cured by running the checks again. Telling the two apart is a judgment over log text, which is what TypeSafe's yes/no
answers are for. The logs are hostile input and may hold more than the user wants to send out, so this is a third, separate switch.

## Decision

**Its own switch.** `settings.integrations.typesafe.ci` (default off), with the integration on and a saved key
(`IntegrationService.ciAssist.available()`). Off means nothing is sent and the watcher behaves exactly as before.

**Two yes/no questions** about the report the fix run would get (`renderCiFailureReport`: scrubbed, capped, fenced, templates
defused): would running the same checks again probably pass, and is it infrastructure rather than the code? Both numbers are
compared in code with `CLASSIFY_ABOVE` (0.8); the larger one at or above it gives `flaky` or `infra`, anything else is `code`.

**It only suggests.** For an *automatic* fix, `flaky` or `infra` means no run is started this time and no attempt is used;
the watch shows why (`lastSkip`, "Re-run the checks first, or press Fix now…") and keeps the verdict in `lastFailure` for that
commit, so it is asked once per commit. *Fix now* is the person's decision and always runs, without asking TypeSafe.
Nothing is re-run, pushed or written by this feature, and pushing stays `gitPush` with confirmation (ADR-0021).

**Failure is no opinion.** Any error, an unavailable service or unanswered questions mean the fix goes ahead exactly as before.

## Consequences

* Fewer wasted fix runs and attempts on flaky builds, at the price of one small request per red commit.
* A wrongly "flaky" verdict delays an automatic fix until the person presses *Fix now*; it never blocks one.
* Three TypeSafe switches (conditions, planner, CI); each setting says what it sends.
