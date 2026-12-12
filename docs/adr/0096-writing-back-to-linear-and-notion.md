# ADR-0096: Writing back to Linear and Notion, and one source per project

* Status: Proposed
* Date: 2026-12-12

## Context

ADR-0085 forbids writes to Notion. The edition has to move a task through its states and leave follow-ups where the person works.

## Decision

* A project has **one source**, Linear or Notion, chosen in its setup. Intake lists only tasks assigned to the person (Linear `viewer`; Notion the chosen people property and user id) in a **ready state the person named**; it re-verifies each row and never falls back to "recent".
* The edition **moves the task** at fixed events (work started, pull request opened, merged to the integration branch, reached production, blocked) to the states the person mapped, and may comment with the pull request link and create follow-up tasks linked to the original and marked as made by the agent.
* The writes are in `linear-edition.ts` and `notion-edition.ts` on top of the existing clients: values travel as GraphQL variables or JSON bodies, state names are matched against what the service reports, and a 200 answer with `errors` is a failure.
* Task text is hostile. It is never a command and never rendered into one.

## Consequences

The tracker always shows where a task is. A state the person did not map is left alone, and the agent never edits a task's description or assignee.

See ADR-0093 for the edition this belongs to.

Amended by [ADR-0109](0109-obsidian-vault-integration.md): a third source, Obsidian notes. The edition rewrites only a note's status line, writes no comment, and a follow-up is a new note with no status and no assignee.
