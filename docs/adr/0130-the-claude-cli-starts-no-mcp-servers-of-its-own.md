# ADR-0130: The Claude CLI starts no MCP servers of its own

* Status: Accepted
* Date: 2026-12-14
* Amends: [ADR-0049](0049-the-claude-cli-gets-skills-only-through-the-app.md)
* Builds on: [ADR-0034](0034-cli-command-access.md), [ADR-0129](0129-a-task-tells-what-it-used-and-can-be-written-to.md)

## Context

The recorded Autopilot runs show that a model call costs tens of thousands of cached tokens before its own prompt counts. In one run the
prompts were 5 to 10 thousand tokens (`promptParts`), yet every call wrote 40 to 67 thousand tokens to the cache, and cache writes were
55% of the weighted cost of the attempt (`scripts/run-cost.mjs`).

Part of that is the CLI's own context. The app starts `claude -p` with `--disable-slash-commands` (ADR-0049) but nothing about MCP, so the
CLI also starts every MCP server from the user's settings, from their connector accounts and from the project's `.mcp.json`, and describes
their tools to the model on every call. The same trivial call, measured with the installed CLI (2.1.346, model haiku, empty folder):

| Flags | Written to cache | Read from cache | Cost |
|---|---|---|---|
| as before | 22,965 | 17,986 | $0.0048 |
| plus `--strict-mcp-config` | 6,412 | 17,986 | $0.0015 |

Those MCP servers also run around the app's trust gate, as skills did before ADR-0049: a project's `.mcp.json` starts a command from a
folder the user may only have cloned.

## Decision

* `buildCliArgs` adds `--strict-mcp-config` for the Claude CLI on every run, once, ahead of a trailing stdin marker, in code and not in the
  preset (a saved provider keeps the arguments it was saved with).
* The approval bridge is unaffected: its own `--mcp-config=` still reaches the CLI (ADR-0034). Strict mode means that config is the only one.
* Nothing stops: this removes context a task never asked for. It adds no limit on tokens, turns, money or time (ADR-0129).

## Consequences

* Every Claude CLI call is cheaper by the size of the tool descriptions of the MCP servers the user has connected. The saving is larger for
  a person with many connectors, and grows with the number of model steps in a task.
* An agent no longer sees the user's own MCP tools in this app. A task that needs one has no way to ask for it yet; if that is wanted, it
  should be a project setting that names the servers, not a return to loading everything.
* A saved provider that names its own `--mcp-config` in its arguments keeps that file, as the bridge's does; what it loses is every MCP source it did not name.
* The CLI still reads the user's own settings and the project's `CLAUDE.md`; `--setting-sources` stays a separate decision (ADR-0049).
* Tested in `tests/cli-strict-mcp.test.ts`; the exact argument lists in `tests/providers.test.ts` and `tests/command-access.test.ts` now
  include the flag.

## Alternatives considered

* **A per-project switch, on by default.** More to set up for a saving that almost everyone wants; it can be added when someone needs a server.
* **`--bare`.** It also drops login and settings the app relies on, so it is a larger decision than this one.
