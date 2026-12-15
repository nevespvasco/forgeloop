# ADR-0133: The engine keeps the slice ledger, and the compaction window follows the model

* Status: Accepted
* Date: 2026-12-15
* Amends: [ADR-0117](0117-large-autopilot-tasks-are-built-in-slices.md) (how a pass learns which slice to build),
  [ADR-0132](0132-the-claude-cli-continues-one-conversation-per-phase.md) (the conversation of a slice loop, and the handoff threshold)

## Context

An extra large task (six slices, Claude CLI on Opus, CLI 2.1.347) had used 16M input tokens after four slices. Most were cache reads,
so the weighted cost was nearer 4M, but one slice alone took 9.5M. Reading its transcript showed four causes, largest first:

* **Each pass pasted the whole answer of the last one** (`{{steps.slice.output}}`), with the content of every file it proposed: 73,000
  characters for slice 2, 160,000 for slice 3. Those files were already on disk. Even a pass with a fresh conversation started at about
  100k tokens of context.
* **Which slices were done was free text.** The model found the next slice by reading its own "Done so far", and the loop ended only
  when it wrote `SLICES-COMPLETE`.
* **A conversation was cut only between steps.** Slice 1 ended below 160k, so slice 2 continued it, rereading slice 1 on every turn, and
  grew to about 280k.
* **The CLI never compacted.** Claude Code's default (`auto`) gives the current 1M-window models a 400k window and compacts at about
  367k, so nothing within a slice reached it.

The same run showed that the project's checks were red after slice 1 because of failures that predated the task: slice 2 fixed them
first. A rule that holds a slice until the checks pass must not hold every slice back on such a project.

## Decision

* **The ledger is the engine's.** A loop may name an earlier step whose output lists the slices (`Step.itemsFrom`). The engine reads
  the list with `parseSliceList` (`shared/slices.ts`: a JSON array of `{ title, delivers, doneWhen }`, or a numbered Markdown list; two to
  six slices; titles and texts capped; control characters removed) and keeps `StepRun.ledger` on the loop: the slices, which are done,
  which ran out of passes with failing checks, and how many passes each had. Every change is a `step.ledger` event.
  * A pass builds the first slice that is not done. The slice is done when the loop's command step ends with `exit code: 0`, the same
    rule as the verification's project checks.
  * When the checks fail, the next pass builds the same slice again, told to fix them first. After one retry (`SLICE_RETRIES`) the slice
    counts as done with failing checks and the loop moves on: the verification that follows runs the same checks on the whole change.
  * The loop stops when every slice is done (`loopEnd.reason = 'items'`). It runs at most one pass per slice still to build and three
    spare (`SLICE_SPARE_PASSES`). With a ledger the stop text does not end the loop: the engine decides when the slices are done.
  * A list the engine cannot read leaves the loop exactly as it was before this decision (stop text, the loop's own limit).
  * A resume rebuilds the ledger from the passes it copies, with the same rule, and goes on at the next slice.
  * The pure rules (`advanceLedger`, `sliceView`, `checksPassed`) live in `shared/slices.ts`, so the engine, the mock and the UI share them.
* **A pass reads its slice, not the last pass's files.** The pass gets its slice as `{{each}}` (with `{{each.index}}` and
  `{{each.total}}`, as in a for-each copy), the titles of the slices done and to come as `{{each.done}}` and `{{each.todo}}`, and the
  last pass's notes as `{{steps.<id>.notes}}`: its "Notes for the next slice:" and "Done so far:" sections, with every proposed file taken
  out by `stripArtifacts` (the same fence reading as `extractArtifacts`), capped at 1500 characters. `{{steps.slice.output}}` is no longer
  in the slice prompt. The command output already reaches prompts shaped by `commandOutputForPrompt` (failures and the end kept), so no
  other variable was needed for it. The plan step asks for the JSON array.
* **Each slice starts its own conversation.** In `by-phase` mode, the scope of a conversation in a loop with `itemsFrom` is one pass
  (`phase:build#3`), not the loop. The ledger and the notes carry what the next pass needs. The verification loop keeps one conversation
  for its rounds, as ADR-0132 decided.
* **The compaction window follows the model, as in the person's Claude Code.** The app passes no `--autocompact`: the CLI uses its own
  setting, `auto` by default or what the person chose with `/autocompact`. `autoCompactWindow` (`shared/claude-cli-windows.ts`) works out
  the same window from Claude Code's documented rules: 400k for models with a native 1M window, 200k for Sonnet 4.6 and Opus 4.6 without
  `[1m]`, the whole window for any other model, and the value of a `--autocompact` the person put in the provider's arguments. The stream names the bare model id, never the `[1m]` alias, so a 4.6 model that reports a 1M window is taken as `[1m]`. The model
  is read from the CLI's last turn and only matched against those patterns. `StepRun.context.compactWindow` records it, and the UI shows
  the context against it.
* **The handoff follows the window.** A conversation is not continued past 40% of that window (`HANDOFF_SHARE`): 160k for a 400k window,
  as before, and 80k for a model compacted at 200k. Providers that report no window keep the 160k rule.
* **Compaction is recorded.** The CLI's `system/compact_boundary` line is read with a tolerant schema (a token count and `auto` or
  `manual`, nothing else; the line and `compact_metadata.pre_tokens` appear in CLI 2.1.347, the `trigger` values are not documented and
  were not seen in a real run, so an unknown or missing field only drops the detail) and becomes a `compacted` chunk: the step counts it (`StepRun.compactions`) and says so in its notes.

## Consequences

* A slice pass starts from its slice, short notes and the files on disk, instead of the last pass's answer: its prompt is about a fifth
  the size, and no pass rereads another's conversation.
* A project whose checks were red before the task costs at most one extra pass per slice, and the loop always ends.
* The model can no longer merge or reorder slices on its own; it can still adapt the slice it is building to the code it finds.
* A ledger is model text: it is capped, shown as plain text, and only ever a template value (rendered once), never a command or a path.
* `StepRun.ledger`, `StepRun.compactions`, `StepRun.context.compactWindow` and `Step.itemsFrom` are optional fields: stored runs and
  factories load as they are. The assisted app's editor does not offer `itemsFrom`; a factory that carries it is read and linted.
* When Claude Code changes its default, only the table in `shared/claude-cli-windows.ts` changes. A window set outside the app
  (`/autocompact`, `CLAUDE_CODE_AUTO_COMPACT_WINDOW`) cannot be seen in advance; the step's compaction note shows when it acted.
* Tests: `tests/slices.test.ts` (parser, ledger rules, notes, the window table), `tests/engine-slice-ledger.test.ts` (one pass per slice,
  retry then move on, a project that always fails, an unreadable list, resume, events), `tests/claude-cli-sessions.test.ts` (scope per
  pass, handoff per window, model and `compact_boundary` in the stream, the engine starting each slice fresh), `tests/edition-factory.test.ts`
  (the prompt and the loop), `tests/renderer-slices.test.ts` (run view, editor lint, the edition's slice cards).

## Alternatives considered

* **A task list file in the worktree that the agent keeps up to date.** It would end up in the pull request, the model could mark a slice
  done that is not, and its text would be the model's again. The ledger in the run has neither problem.
* **Sending `/compact` between slices.** The app turns the CLI's commands off (`--disable-slash-commands`), a compaction is one more call
  that rereads the whole conversation, and its summary is the model's choice. Between slices the app already knows exactly what the next
  pass needs.
* **Passing a smaller `--autocompact` by default (200k).** It would make the app behave unlike the person's own Claude Code, and with the
  smaller prompts a slice stays well under the default anyway. A person who wants it sets it in the provider's arguments.
* **A `{{steps.<id>.tail}}` variable for long command output.** Command output already reaches prompts shaped for them.
