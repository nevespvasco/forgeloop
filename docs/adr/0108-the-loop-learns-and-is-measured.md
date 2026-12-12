# ADR-0108: What the loop reads, what it learns, and how it is measured

* Status: Proposed
* Date: 2026-12-12

## Context

A task got a new factory each time, so notes kept for a factory never reached the next task; the model that wrote the change did not see the
project's own instruction files or decisions; learned skills came only from failing check names; and nothing counted how often the loop
needed a fix.

## Decision

* **Project notes.** A memory entry with the scope `project:<id>` is read by every factory of that project (`buildMemoryBlock`), and the
  autopilot template's `implement` and `fixes` prompts carry `{{memory}}`. The notes are marked as notes, not instructions.
* **Context.** The task's context starts with `AGENTS.md`, `CLAUDE.md` and `CONTEXT.md`, adds `docs/adr` when the task's words are about
  architecture, a public contract or stored data (the rules that choose the checks), then the source. Missing paths are skipped.
* **Learning from reviews.** A review category that did not pass on a commit is counted as `review found: <category>`. The same pattern on
  enough tasks proposes a skill by pull request, as in ADR-0101. The text is made only from the category (a fixed set) and task ids, never
  from a comment or a model's words.
* **Measuring.** The Usage screen shows counts per board: tasks merged, merged with no fix, blocked, fix runs by kind (checks, review,
  merge) and tasks at high risk. They come from what the app recorded (`fixCounts`, phases, evidence).

## Not decided here

Scheduled scans of the integration branch with a local queue of findings, and curation of stale learned skills, are not part of this change.
