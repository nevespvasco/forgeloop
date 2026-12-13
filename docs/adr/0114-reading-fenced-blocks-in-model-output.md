# ADR-0114: One reader for fenced blocks in model output, and a cut-short file is never applied

* Status: Accepted
* Date: 2026-12-13

## Context

A model proposes a whole Markdown file inside a block fenced with three backticks, and the file holds fenced blocks of its own.
Strict CommonMark ends the outer block at the first bare fence, so the file was cut short. In the Autopilot edition the cut file
was written into the worktree at once (ADR-0093), the reviewers failed it, the fix step proposed it again, and a loop of
verification rounds never converged: it alternated between a whole file (four-backtick fence) and a cut one (three).

Four readers of model output each had their own rule for where a block ends (`extractArtifacts`, `fencedBlocks`, `lastFencedBlock`,
a regex in the mock), so a cut artifact also let a stray fence swallow the `verification` block that followed. And an answer that
ended before a block closed (a token limit) was accepted as a whole file.

## Decision

* `shared/fences.ts` (`scanFences`) is the one reader of fenced blocks in **model output**. It follows CommonMark, and also tracks
  nesting: inside an open block, a fence line with an info string (` ```ts `) opens an inner block that the next bare fence closes.
  If that never closes the outer block, the block is read again with the strict rule, so the old result is the fallback. An inner
  block with no info string cannot be told from a closing fence: the outer block needs a longer fence, and `FILE_PROPOSAL_RULE` says so.
* Artifacts, questions, follow-ups, verification blocks, the planner's JSON and the mock all read through it.
* Text that is rendered, sanitised or sent elsewhere (`renderer/lib/markdown.ts`, `obsidian-markdown.ts`, `pr-description.ts`,
  `notion-blocks.ts`) stays strict CommonMark, because that is how GitHub, Obsidian and Notion show it.
* A block the text ended in (`closed: false`) makes an artifact `incomplete: 'unclosed'`. It is shown as such and never applied:
  not by the Autopilot's `applyProposals`, not by `applyArtifact`. The Autopilot emits `artifact.refused`, and the next fix step reads
  why as `{{steps.file-notes.output}}`; a step that writes everything clears the note.

## Consequences

* The run above reads whole files in every round (checked against its recorded answers: 390, 357 and 357 lines, where two were 255).
* A file that really ends without a fence is refused until the model closes it. That is the intended failure: the project keeps the
  earlier version.
* Tests: `tests/fences.test.ts`, `extractArtifacts` in `tests/shared.test.ts`, the verdict after a nested file in
  `tests/verification.test.ts`, scenario B2 in `tests/edition-scenarios.test.ts`.

## Alternatives considered

* Ask models for longer fences only: a rule in a prompt is not a guarantee, and it leaves the other readers as they were.
* Apply a cut file and let the reviewers fail it: that is what looped, and it replaced a good file with half of one.
* Compare the new file's size with the old one: a heuristic with false positives.
