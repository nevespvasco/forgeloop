# ADR-0044: Archiving and cleaning up: a project tree, archived runs, and deleting with a choice

* Status: Accepted, amended by [ADR-0177](0177-nothing-hidden-one-purpose-per-screen.md) (the sidebar has no tree and no Archived entry; Factories and Projects have them)
* Date: 2026-12-05
* Amends: [ADR-0043](0043-projects-inherited-by-factories.md) (what deleting a project does)

## Context

Projects ([ADR-0043](0043-projects-inherited-by-factories.md)) gave factories a home, but the sidebar still listed a few
recent factories in a flat list, and the only way to tidy up was to delete one run at a time. Someone who has run a
factory a thousand times in one project needs to clear that out, to keep some of it, and to get rid of a whole project
with everything in it, without losing history by accident.

## Decision

* **The sidebar is a tree.** "Factories" becomes "Projects": pinned factories first, then each project (folded or open)
  with its factories, then a "No project" group. Each project and factory has a ⋯ menu (new factory or one from a
  template, copy to a project, clean up runs, archive, delete). It uses disclosure buttons and nested lists, so every
  row is reachable with Tab.
* **Archive is a flag, not a place.** `archivedAt?: number` on a project, a factory and a run (additive, never exported;
  an import clears it). An archived factory is hidden, is not scheduled and refuses to start a run until it is restored.
  Archiving a project archives its factories. An archived run stays in History, marked, and is hidden unless the list
  asks for `archived: 'include' | 'only'`.
* **A run remembers its project.** `RunSummary.projectId` comes from the factory snapshot the run froze, so the runs of
  a project can be found, and kept, after the factory or the project is deleted.
* **Deleting asks what to do with the runs.** `factories.delete(id, { runs })` and `projects.delete(id, { runs })` take
  `'delete'` or `'archive'` (the default, so nothing is lost by an old caller). The dialogs show a box "Also delete its
  N runs", ticked by default; unticked, the runs stay in History, archived. Deleting a project **deletes its factories**
  with it (this replaces ADR-0043's "factories keep their values and are unlinked"). The project's folder, and templates,
  are never touched.
* **Cleaning up is selecting.** History has a selection mode (checkboxes, Shift-click for a range, "select all shown")
  with Archive / Restore / Delete on the selection, and filters by project, factory and archived. "Clean up runs…" in the
  sidebar opens it already narrowed. The same calls work in bulk: `runs.archive(ids, archived)` and
  `runs.deleteMany(ids)` return `{ done, skipped }`.
* **A run that is active is never touched.** Bulk calls skip it and count it; deleting a factory or project with an active
  run is refused until the run is cancelled.
* **Copy into a project.** `factories.duplicate(id, projectId)` makes the copy in that project (an empty id takes it out
  of any project). The copy keeps the values it had, then follows the new project except what it overrides.

## Consequences

* Cleaning a thousand runs is a few clicks, and "keep in History" is always one untick away.
* The run index and summaries carry two more optional fields; older run folders read as not archived.
* `runs.list` hides archived runs by default, so a caller that wants them (the History page, tests) must ask.
* Archived runs and factories are reached from "Archived" in the sidebar and from History; there is no separate archive
  store to migrate or back up.
* Tested in `tests/archive-cleanup.test.ts` (core and the pure tree and selection helpers) and the e2e run.

## Alternatives considered

* **Move archived items to a separate store**: a second place for the same data, and a migration for nothing.
* **Delete always takes the runs**: loses history that someone only wanted out of the way.
* **Keep a deleted project's factories, unlinked**: leaves orphans the user has to find and remove one by one, which is
  the opposite of cleaning up.
