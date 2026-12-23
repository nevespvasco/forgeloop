# ADR-0053: ACP agents as a provider (the app is the client)

* Status: Accepted
* Date: 2026-12-06

## Context

Every coding agent that can run on its own (the Claude and Codex agents, Gemini, Copilot, OpenCode…) used to need its own preset:
arguments that allow editing, a flag for the model, a way to read its output and, for permissions, a bridge that only the Claude
CLI has ([ADR-0034](0034-cli-command-access.md)). The Agent Client Protocol (ACP, version 1) is the common language for this: JSON-RPC
over the agent's standard input and output, with the same messages for text, reasoning, tool calls, permission questions, cost
and cancel.

## Decision

* **Forgeloop is an ACP client only.** It starts the agent the user installed (`kind: 'acp'`, a command and arguments) and
  speaks ACP v1. Any other version is refused with a message that names both. The official SDK
  (`@agentclientprotocol/sdk`, pinned) is a dev dependency bundled into the main process, like every other package here.
* **`AcpProvider` sits next to the other providers** (`core/providers/acp/`), shares the process handling of the CLI provider
  (`core/providers/process.ts`: own process group, timeout that stops while a person is being asked, kill of the whole tree) and
  appears wherever a CLI does (`isCommandProvider`): doctor, status, model pickers, command access. It has two presets,
  `claude-acp` and `codex-acp`, offered but not added by default.
* **One process and one session per model step.** Sessions that span steps are a later step.
* **The client declares no `fs` and no `terminal` capability.** The agent uses its own tools in the project folder; edits happen
  where the agent makes them, under the rules of [ADR-0031](0031-cli-providers-may-edit-the-project.md). Without a project folder the agent
  gets an empty scratch folder that is removed afterwards.
* **One approval engine.** Every `session/request_permission` is judged by the autonomy policy
  ([ADR-0052](0052-autonomy-policies.md)) with the tool kind the agent gave (read, edit, execute, fetch…). An ACP step is always
  judged, by the run's policy or by `supervised` when it has none: the policy allows or refuses and records it, otherwise a
  person is asked through the usual command gate; with nobody there the answer is a refusal. `trustCommands` keeps its meaning
  (command *steps*) and does **not** apply to what an agent asks.
* **The agent only ever hears `allow_once` or `reject_once`.** "Always allow" is kept by the app, in memory, for the rest of the run
  and only when the policy says `allowAlways: 'run'` (the gate then shows an "Always allow this (this run)" button). The ask-first list still wins.
* **Cost is read as it happens.** `usage_update.cost` in USD arrives as increments of the agent's running total; the provider's own
  figure beats the price table, and a final usage chunk carries the token counts (estimated when the agent reports none).
  When the policy sets `budget.midStream` or `perStepUsd`, the engine checks after each increment and, past the limit, stops the call
  through its own abort signal: the provider sends `session/cancel`, waits a moment, then stops the process. The step fails with
  "Budget exceeded", it is not shown as cancelled by the user. Under `supervised` the budget is still checked between steps
  ([ADR-0011](0011-cost-as-user-priced-estimates.md)). `budget.onExceed: 'pause'` is in the contract and not wired yet.
* **Everything the agent sends is hostile** ([AGENTS.md](../../AGENTS.md)). Our own Zod schemas (`acp/schemas.ts`) parse a
  second time what the SDK has already parsed: a message chunk is capped at 256 KB, a title at 500 characters, the input shown in the timeline at
  2000, a line at 4 MB (the connection ends beyond it), control characters are removed, unknown kinds become `other`, and an
  update that does not fit is dropped. A permission question that cannot be read is refused. Its text is not capped here:
  the run's gate judges all of it and refuses one too long to show ([ADR-0034](0034-cli-command-access.md)).
* **Reasoning and tool calls are recorded**, not shown yet: `step.thought` and `step.tool` events in the audit trail, with their own
  labels in the history. A timeline in the step view comes with the work that adds the app's own files and terminals.
* **The step's model is ignored for now**: the agent uses its own default. Choosing a model through ACP's configuration options comes with sessions.
* **Sign-in belongs to the agent**: if it needs one, the error tells the user to open it once in a terminal. The app never sees credentials.

## Consequences

* A new agent is a command and a name, not a preset with its own flags, and gets the same permissions, cost and cancel as the others.
* Under `supervised` nothing changes for existing providers; ACP steps ask about every call the agent does not own a rule for.
* The fake agent used by the tests (`tests/fixtures/fake-acp-agent.mjs`) speaks the protocol by hand, so the client is checked
  independently of the SDK. Tests: `tests/acp-provider.test.ts` (answer, cancel, kill after grace, permissions, never `allow_always`,
  cost increments, hostile input, version, crash, oversize) and `tests/acp-engine.test.ts` (supervised, policy answers, unattended
  refusal, remember for the run, mid-stream budget stop, parity under supervised).
* Not validated here against the real agents (`claude-agent-acp`, `codex-acp`): they need accounts. Try both before relying on them.

## Alternatives considered

* A new preset per agent with its own flags: no common permissions or cost, and every agent's output has to be scraped.
* Answering `allow_always` to the agent: the agent would remember what the app can no longer audit or revoke.
* Declaring `fs` and `terminal` now: it would move the agent's edits through the app, which needs the staging layer first.
