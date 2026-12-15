# ADR-0132: The Claude CLI continues one conversation per phase

* Status: Accepted
* Date: 2026-12-15
* Amended by: [ADR-0133](0133-the-engine-keeps-the-slice-ledger.md) (each pass of a slice loop has its own conversation; the handoff follows the window the CLI compacts at)

## Context

An autopilot task of size XL used about nine million tokens. Every model step started a new `claude -p` process with no memory of the
steps before it, so the agent read the same project again in each one: the classify step, the readers, up to six slice passes, every
fix round. On top of that, the implement and fix prompts pasted the project (`{{files}}`, up to 120 KB) even when the readers had already
mapped it and the agent opens files itself. Sharing a conversation across steps existed only for ACP agents
([ADR-0055](0055-agent-sessions-across-steps.md)), and the autopilot factories never turned it on.

The Claude CLI can keep a conversation in print mode: `--session-id <uuid>` starts one under an id the caller chooses, and `--resume <id>`
continues it (checked against CLI 2.1.346). Two details matter: on a resumed call `total_cost_usd` and `modelUsage` are the session's
running totals, while `usage` is the call's own; and a window may be a million tokens, so a share of the window says little about cost.

## Decision

* **The Claude CLI continues conversations** when the engine asks (`GenerateRequest.session`), like an ACP agent. A new conversation gets
  `--session-id` with a UUID the app makes; a continued one gets `--resume`. Only a UUID ever reaches the command line. A resume that fails
  before any answer starts a new conversation once, with the whole prompt, and the step says so. The provider remembers, for the life of
  the process, each conversation's running cost (so a resumed call reports only what it added; unknown after a restart, it reports none and
  the price table counts the tokens) and the digest of the stable start of the prompt already sent, which is then not sent again.
* **A fourth sessions mode, `by-phase`**: shared like `by-kind` (review and test steps start fresh), but a conversation lives only inside one
  top-level step: the passes of the slice loop share one, the rounds of the verification loop share another. Steps inside a parallel group
  or a for-each never share, because they run at the same time. The rules are pure, in `core/engine/sessions.ts`.
* **Handing off instead of growing.** Before continuing, the engine reads how full the last conversation was (`StepRun.context`, which the
  CLI now reports from its last turn and `modelUsage[*].contextWindow`). Past 160k tokens, or 85% of a smaller window, the step starts a
  fresh conversation and notes it; its prompt already carries what was done (the loop's "done so far", the readers' map).
* **The autopilot uses it.** Task and fix factories set `sessions: 'by-phase'`. When the readers ran, every later model step gets their
  notes as the project map instead of the pasted project; the readers still read `{{files}}`. Without readers (small tasks, a tight budget)
  the project is pasted as before.

## Consequences

* The project is read once per phase, not once per step, and a long phase cannot grow without bound. Reviews still judge with clean eyes.
* A continued conversation sees what earlier steps of its phase did. That is the point for building and fixing, and why reviews stay apart.
* Cost and tokens stay per step. Token counts already were; the cost is now the difference of the CLI's running total.
* The session memory is in-process. After a restart a resumed run's first continued call sends everything again and reports no dollar figure.
* Tests: `tests/claude-cli-sessions.test.ts` (parser, provider against a fake CLI: new, resume, deduped start, failed resume, flags; the
  phase rules; the engine continuing inside a loop, starting fresh at the next phase, keeping reviews apart, and handing off past the
  threshold), `tests/edition-factory.test.ts` (map and mode in the autopilot factories), `tests/acp-sessions.test.ts` unchanged.

## Alternatives considered

* One conversation for the whole run: it would carry every phase's history into the next and fill even a large window.
* Relying on the CLI's own compaction: it keeps the conversation going but summarises on its terms, at a moment the app does not choose.
* Making the CLI an ACP agent for this: it would bring the workspace, MCP and permission paths along, which the CLI does not need here.
