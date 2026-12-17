# ADR-0143: Workflow folders with prompts as Markdown

* Status: Accepted
* Date: 2026-12-17
* Amends: [ADR-0018](0018-workflows-as-files-in-the-project.md)

## Context

A workflow saved into the project is one JSON file (ADR-0018). Its prompts are JSON strings with escaped newlines, so a change to a
long prompt shows in a pull request as one unreadable line. Reviewing prompts is the main reason to keep workflows in git.

## Decision

* **Save into project** writes a folder: `.factory/flows/<name>/flow.json` and one Markdown file per non-empty `prompt` or `system`
  in `.factory/flows/<name>/prompts/`. In `flow.json` the text is replaced by `{ "file": "prompts/<name>.md" }`, with
  `"trailingNewline": false` when the prompt did not end in a newline (a file always does), so the round trip is exact.
* A file name **never comes from a step id**: an id has no pattern and may hold `/`, `..` or `.`. The name is the step's position
  (`03-01` for the first child of the third step) and a slug of its title, deduplicated. A reference may only name
  `prompts/<name>.md` directly in that folder (`FLOW_PROMPT_FILE`); at most 400 files and 4 M characters per workflow.
* Reading goes through `readProjectFile` like the single file: relative path, real path inside the project, no symbolic link,
  size cap. The prompt text is put back in place before the ordinary import, so it is data, never rendered on reading, and the
  import's rules apply unchanged (commands untrusted, schedule off, local fields dropped).
* A save removes prompt files an earlier save wrote and this one did not: only regular `*.md` files directly in that `prompts/`,
  never a link and never another file.
* A factory already committed as `.factory/flows/<name>.flow.json` keeps being saved to that file, so a save never leaves two copies.
  Both shapes are listed and imported.
* The split and join are pure (`shared/flow-folder.ts`), shared by the core and the mock.

## Consequences

* A prompt change is a text diff. A flow is a few files instead of one; moving a step renames its prompt file.
* Tested in `tests/flow-folder.test.ts` (round trip, names never from ids, refused references) and
  `tests/integrations-services.test.ts` ("workflows saved in the project").

## Alternatives considered

* **YAML**: readable multi-line strings, but a parser and a second format to keep strict; Markdown files need neither.
* **Names from step ids**: shorter, but an id can hold path characters and two ids can collide once cleaned.
* **A choice between one file and a folder on every save**: one more question for little gain; an existing file decides.
