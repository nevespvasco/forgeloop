# ADR-0056: Forgeloop's tools, plans, questions and screenshots for ACP agents

* Status: Accepted
* Date: 2026-12-06

## Context

An ACP agent works inside one step. It does not know the run's task, the project's memory notes or the trusted skills, it cannot ask the
person a question, and it sees nothing a device step captured. It also reports a plan that nothing kept.

## Decision

* **Forgeloop is an MCP server for the agent** (`core/mcp/`). When a step uses an ACP provider, the app starts a small stdio script
  (`out/main/forgeloop-mcp.mjs`, the Electron binary run as Node) and passes it in `session/new.mcpServers`. The script relays every
  call to the app over a unix socket in a `0700` folder (socket `0600`), with a per-step token compared in constant time; calls are
  serialised, a line is capped at 1 MB and an error or a missing answer is a refusal. The socket closes when the step (or a shared
  session) ends.
* **Tools**: `run_context` (task, step, previous output; capped), `memory_read`, `memory_save`, `skills_list`, `skills_get` and
  `human_ask`. Every argument is validated and every result capped.
  * `memory_save` goes through the autonomy policy like any other write; unattended and not allowed, it is refused.
  * Skills are **trusted ones only**, their text is returned as data and never rendered ([ADR-0020](0020-skills-untrusted-instructions.md)).
  * `human_ask` raises an approval gate that carries the question; the answer is the text typed. Unattended, it answers "nobody is
    available" instead of waiting.
* **Plans**: a `plan` update becomes `StepRun.plan` (50 entries, 300 characters each, unknown status → `pending`) and one persisted
  `step.plan` event per report. The step shows it as a checklist.
* **Elicitation**: a request for a single text value becomes the same question gate; forms with several fields, and any request when
  nobody can answer, are declined. The agent is told "declined", never an error.
* **Screenshots**: with the factory switch `attachScreenshots` and an agent that advertises `promptCapabilities.image`, the screenshots
  of the previous device step are sent as image blocks (capped in number and size). Otherwise nothing is sent.

## Consequences

* An agent gets the run's memory and skills without a new way to reach files or the network.
* Not done here: publishing to GitHub or Notion from a tool, `{{files}}` as resource blocks, and expanding a plan into loop iterations.
  Not validated against real agents.
