# ADR-0076: The provider time limit is a limit on silence

* Status: Accepted
* Date: 2026-12-09

## Context

`ProviderConfig.timeoutSec` (default 900) was a total wall-clock budget, enforced by `ProcessGuard`
([ADR-0006](0006-provider-abstraction.md), [ADR-0053](0053-acp-client-provider.md)). Only the time a question waited for a person
was excluded. A Claude CLI step that edits files can legitimately work for longer than that while producing a steady stream of
messages, so a healthy step was killed at 900 s, its work lost, and the run showed "No output".

## Decision

* The limit is **time without output**. `ProcessGuard.touch()` restarts the full limit; the CLI provider touches on every piece of
  stdout and stderr, the ACP provider on every byte the agent writes. `touch` does nothing while the clock is stopped (a question is
  open) or after `stop`.
* The setting keeps its name, schema and default, so stored providers need no migration. `0` still means no limit. The label and the
  timeout message now say what it is: "no output for N s".
* Cancel (Stop), the run's own budget and the daily limits are unchanged and remain the backstop for a tool that is busy but useless.

## Consequences

* A tool that prints forever is no longer cut off by this setting alone.
* A tool that thinks silently for longer than the limit still fails; raise the limit for such tools.
* Stream-json from the Claude CLI emits a line per message and tool call, so a working Claude CLI never goes silent.
