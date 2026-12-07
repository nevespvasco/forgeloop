# ADR-0054: An agent's files and terminals go through the app, with a staging layer

* Status: Accepted
* Date: 2026-12-06

## Context

An ACP agent started under [ADR-0053](0053-acp-client-provider.md) edits and runs commands with its own tools, inside the project
folder. That is fine for a supervised run, but a run that works alone needs more: a change should be a proposal first, protected
paths and file counts should be enforced, a command should be judged before it starts and be gone when the step ends. ACP lets the
client offer `fs/read_text_file`, `fs/write_text_file` and the `terminal/*` methods, so the agent asks the app instead of doing it itself.

## Decision

* **Offered only when the policy asks for it.** The client declares `fs` when `files.writes` is not `direct` (or terminals run in the
  app), and `terminal` when `terminals.via` is `app`. Under `supervised` nothing is declared and nothing changes.
* **Reads and writes go through `StagingOverlay`** (`core/acp/overlay.ts`): a plain relative path or an absolute one inside the
  workspace, the same checks as every other file the app touches (`readProjectFile`: real path inside the root, no links, size cap), and
  **credential files are neither readable nor writable** by the agent ([ADR-0030](0030-context-ignore-defaults.md)). A write is judged by
  `decide` (`protectedPaths`, `allowEdits`, and a person when it is left open), then limited (512 KB a file, 4 MB a step,
  `files.maxFilesPerStep`).
* **What `files.writes` means.** `overlay-gate`: the write is staged, kept on the step (`StepRun.staged`) and offered through the same
  **Apply to project** path as files in an answer, so applying re-derives the content from the stored run and ignores what the UI
  sends ([ADR-0009](0009-artifact-application-safety.md)). `overlay-auto`: staged, then written through `writeArtifact` at the end of a
  step that succeeded, each recorded as `artifact.applied`. `direct`: written at once through `writeArtifact`. The staging layer lives
  for the run, so a later step reads what an earlier one proposed before anything is applied.
* **Terminals are run by the app** (`core/acp/terminals.ts`) when `terminals.via` is `app`: each start is judged like any command
  (the command access level, the ask-first list, "always allow", a person or a refusal when nobody is there), then run with
  `runCommand` as an **argument vector, never a shell**: a bare `npm test` is split into words, `echo a; echo b` prints `a; echo b`.
  The folder must stay inside the workspace, the environment is the allow-listed one (the agent's `env` is ignored), output is capped
  by the policy's limit and the time by `terminals.timeoutSec`. Every terminal is stopped when the step ends.
* **Tool calls are kept on the step** (`StepRun.toolCalls`, last known state of each, at most 200) with the edits the agent described
  (capped) and the tail of the terminal output the app ran. The step shows them as a timeline. The audit trail gets `step.tool`
  once when a call appears and once when it ends, not for every update in between; that is why there is no separate ephemeral
  event for tool updates: the view is live at those two moments, and the step's snapshot carries the rest.

## Consequences

* A run can be fully autonomous without the agent ever writing outside what the policy allows, and every change can be reviewed
  as a diff first. The agent's own tools are still used when the policy offers nothing.
* The agent can no longer reach credentials, links or paths outside the workspace through the app, but an agent that edits with its own
  tools (supervised) still can, as before: use the policy to move it onto the app's files.
* Staged content is stored in the run (bounded), so a run file can grow by up to 4 MB per step.
* Tests: `tests/acp-workspace.test.ts` (overlay confinement, links, credentials, limits; terminal argv, folder, output cap, disposal),
  `tests/acp-engine.test.ts` (capabilities, the three write modes, protected paths, unattended refusal, terminals, tool calls on the step),
  e2e (staged, proposed and applied from the stored run).

## Alternatives considered

* A separate ephemeral event per tool update: more code in the store, the coalescer and the stale-event check for little gain.
* Letting the agent write straight to disk and diffing afterwards: no way to refuse a write, and the agent's own tools can follow links.
