# ADR-0057: Forgeloop as an ACP agent

* Status: Accepted
* Date: 2026-12-06

## Context

[ADR-0053](0053-acp-client-provider.md) made Forgeloop a client of ACP agents. The protocol also works the other way: an editor or another
ACP client can drive an agent. Forgeloop's factories are exactly that for a project: a named workflow with steps and gates. Running one
from the editor should not need a second app, a second set of rights or a second copy of the run history.

## Decision

* **The running app is the agent.** `forgeloop-acp` (`out/main/forgeloop-acp.mjs`, Electron's binary run as Node, started by the editor) is
  only a pipe between its stdin and stdout and a unix socket. The app serves ACP on that socket (`core/acp-agent/`), so secrets stay in the
  keychain, there is one run manager, and the run appears in the UI and in History like any other.
* **It is off by default** (`settings.acpAgent`, machine-local, never exported). While on, the app listens on a socket (`0600`) in a `0700`
  folder; a connection must send a random token first (timing-safe comparison, 5 s to do it, 4 connections at most) or it is dropped without
  an answer. The socket path, token and how to start the relay are written to `acp-agent.json` (`0600`) in the data folder; the file and the
  socket go away when the setting is turned off or the app quits. If the app is not listening, the relay says so and exits.
* **Mapping**:
  * `session/new { cwd }` → the project whose folder is `cwd` (real paths compared); any other folder is refused, so a client cannot reach a
    folder the user did not add. At most 16 sessions per connection.
  * The project's factories are a `select` configuration option (`factory`, category `_forgeloop.factory`) and one slash command each
    (`/review-pr the task`).
  * `session/prompt` → a run started through the same `RunManager.start` as the UI, with the new trigger `acp` (attended, so the factory's own
    gates and autonomy policy apply unchanged). Only text and embedded text resources are read; 100 000 characters at most; one prompt at a time.
  * The run is a `plan` (one row per top-level step), a `tool_call` per step run, and the model's words as message chunks.
  * A gate (`before`, `after`, `command`) is a `session/request_permission` with *Approve* and *Reject*. Only an explicit *Approve* approves;
    *Reject*, a cancel, an error or a client that went away reject. A question a model asked a person (`human_ask`) needs typed text this
    client cannot give, so it is declined.
  * `session/cancel`, or the connection closing, cancels the run.
  * `session/list` and `session/load` give back the editor runs (`trigger: 'acp'`) of a project, replayed from the stored events.
* **Everything a client sends is untrusted**: ids and options are checked against what was offered, sizes are capped, and every string sent
  back is a single line or capped text.

## Consequences

* An editor reaches the same factories, gates, budgets and history as the UI, and nothing it cannot already do by opening the app.
* The task is the editor's text and is not templated; what a factory does with it is the factory's business, as with a manual run.
* Not done: sending a step's file changes to the editor's buffers (`fs/write_text_file`) for review (the normal *Apply to project* gate is
  used), `usage_update` for the run's cost (the protocol needs a context size the run does not have), starting the app when it is closed,
  and any validation against a real editor.
