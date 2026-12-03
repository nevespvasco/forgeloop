# ADR-0018: Workflows as files in the project

* Status: Accepted
* Date: 2026-12-03

## Context

Factories live in the app's data folder. A team that wants to share a workflow, review a change to it, or keep it next
to the code it works on has to export and import by hand. A workflow file in a repository is also input from someone
else, exactly like an imported export.

## Decision

* A factory can be saved into its own project folder as `.factory/flows/<name>.flow.json` and listed and imported back
  from there. Only that folder and the `*.flow.json` names are accepted.
* The file is the normal export envelope, written **stable**: no project path, `exportedAt`, `createdAt` and
  `updatedAt` are zero, `pinned` is false, two-space JSON with a trailing newline. Saving twice produces the same bytes,
  so git diffs show only real changes.
* All file access reuses the confined readers and writers (`writeArtifact`, `readProjectFile`): relative path,
  realpath inside the root, no symbolic links (a linked `.factory` or `flows` folder is treated as absent),
  size caps, at most 100 files listed.
* Importing is an ordinary import: new id, `trustCommands` off, schedule disabled, unknown providers cleared. The only
  difference is that the project folder is attached to the imported factory, because the file came from there.
* Invalid files are listed with a reason and a location: JSON syntax errors carry line and column; schema errors carry
  the path (`factory.steps.2.title: ...`).

## Consequences

* Workflows can be reviewed in pull requests and shared through git; a hostile repository cannot turn on commands or a
  schedule by shipping a file.
* The file contains prompts and commands in clear text; do not put secrets in prompts (they are never exported from
  the app's own stores, but a prompt is whatever the user typed).
* Tested in `tests/integrations-services.test.ts` ("workflows saved in the project").

## Alternatives considered

* Watch the folder and load flows automatically: convenient, but then opening a repository would add runnable
  workflows without a deliberate action.
* Store the app's own factories in the project: couples private drafts to the repository.
