# ADR-0180: Every step of a task can be read in full

* Status: Accepted, extends [ADR-0069](0069-reading-provider-allowance-windows.md) (what is read from the CLI's stream) and
  [ADR-0178](0178-the-autopilot-interface-has-one-place-for-each-thing.md) (the task page)
* Date: 2026-12-23

## Context

The Autopilot works alone, so a person judges it afterwards. The drawing of a task said that a step passed, failed and what it cost, but not
what the step was told, what it ran or what it answered. Most of that was already stored with the run and shown nowhere. Two things were not
stored at all: the instructions sent beside the prompt, and the commands, reads and file changes the Claude CLI made on its own (only ACP
agents reported theirs).

## Decision

* **One press opens the step.** A card, a line of the timeline or a line of the log opens the tab *Step by step* under the drawing: the verdict
  and its findings, the command and what it printed, the answer, every tool call with its change, the prompt and what filled it, the
  instructions, the model and why, the permissions, time, tokens, cost and the log of the step. Every round of a loop is in the list.
* **It follows the work by itself.** Until something is pressed, the tab shows what runs, else what failed, else the task. A press holds it, with
  a link that goes back to following.
* **A card is not a step.** `renderer/src/lib/step-detail.ts` maps between them, and no recorded step is out of reach: one without a card is under
  the plan or in the list of the task. Cards of GitHub and the tracker say that no step of the app is behind them.
* **The CLI's tool calls are recorded** from the stream it already sends (`core/providers/claude-tools.ts`), as the `AgentToolCall` ACP agents use.
  Nothing is asked of the model, so it costs no tokens and no time.
* **What is kept is limited.** Of a read or a search only the name and the target stay, never the content. Output stays for commands and for calls that
  failed. Input, output, changes and the number of calls are capped, secrets are scrubbed, and the output and changes of a credential file are withheld.
* **`StepRun.systemPrompt`** holds the instructions as sent. It is optional: older runs have none, and the page says "not recorded", never "none".
* Everything a run holds is hostile text. The page draws it as plain text only: no Markdown, no links.

## Consequences

* No new bridge method: `runs.get` and `runs.events` carry it all. Run files and logs grow by at most the caps above.
* Both apps record the calls, since the provider is shared. Forgeloop shows them where it already shows those of ACP agents.
* A pull request keeps the link to its last fix run only, so earlier fix runs are not reachable from the task.
* Only what the app sends is shown. What the CLI adds to a session by itself is not in the instructions.
* Tests: `tests/claude-tools.test.ts` (caps, secrets, credential files), `tests/engine-step-record.test.ts` (the instructions are the ones sent),
  `tests/edition-renderer-step-detail.test.ts` (no step out of reach, verdicts, choices).

## Alternatives considered

* **The drawing kit's own side panel**: too narrow for a prompt or a diff, and it covers the drawing.
* **A window over the page**: hides the drawing, and moving between rounds means closing and opening.
* **Reading the CLI's own session files**: another format to follow, outside the app's folder, and they hold the content of every file read.
* **Keeping what was read**: it is most of the bytes, it is where secrets are, and the file is in the repository at the recorded commit.
