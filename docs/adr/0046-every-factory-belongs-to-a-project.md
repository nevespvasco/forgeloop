# ADR-0046: Every factory belongs to a project, chosen when it is created

* Status: Accepted; amended by [ADR-0048](0048-no-compatibility-with-pre-release-data.md) (no migration of older factories)
* Date: 2026-12-05
* Amends: [ADR-0043](0043-projects-inherited-by-factories.md) (no per-factory overrides, a project is required),
  [ADR-0041](0041-setup-page-wizard-and-recent-projects.md) (the Project tab and Basics are gone)

## Context

A factory could live without a project, with its own folder, and any factory could override the project's file and
workspace settings. The project was picked, and changed, on the Basics tab, and the Project tab edited the same settings
a second time, quietly turning every edit into a per-factory override. The same setting could therefore be set in three
places, and "which files does this factory read?" had no single answer.

## Decision

* **Every factory belongs to exactly one project, chosen before it is created.** "New factory" first asks which project:
  one of the saved ones, or a new one (a folder, with its name prefilled from the folder and editable). Entry points that
  already know the project (the sidebar's "+" on a project, "New factory here") skip the question. The templates page
  needs a project too.
* **The project is final.** `factories.save` refuses a factory without a project and refuses to move a stored factory to
  another project. Inside the factory the project is neither shown nor changed: nothing about it in the setup and no Project tab (it is visible in the sidebar tree). The Basics tab is gone too: the name and description are asked in a small dialog when the factory is created (also when it is imported, made from a template or from a task) and are not edited later (changed by [ADR-0047](0047-one-way-to-start-names-are-unique-and-editable.md): they can be renamed, and names are unique per project). Only an unassigned older factory, or one whose project is gone, gets a notice.
* **The project owns the folder, the files the model sees and where a run works.** They are edited only on the project
  page, which now also has the git panel, the project files browser and the context inspector that the factory's Project
  tab used to hold. A factory stores none of them; `resolveFactory` always takes them from the project and
  `toStoredFactory` drops them. `projectOverrides` is still read from older files so they parse, and is ignored.
* **Copying stays.** `factories.duplicate(id, projectId)` copies into another project (omitted: the same project; an empty
  or unknown id is refused). It is the only way a factory ends up in a different project, from the sidebar, the
  factory's actions menu and the factories page.
* **Imports and templates go into a project too.** `createFromTemplate(templateId, name, projectId)`,
  `importFromFile(projectId)`, `importFromText(json, projectId)`; `importFromProject(folder, file)` goes into the project
  for that folder, creating it if needed. Template context choices and the app-wide file and workspace defaults do not
  apply inside a project (the project decides), which is how ADR-0042 already treated workspace.
* **Older data migrates once, without a stored-shape bump.** A factory saved without a project but with its own folder
  joins the project for that folder (created from the factory's own file and workspace settings if there is none).
  A factory with neither stays unassigned: the sidebar lists it under "Needs a project" and its setup shows a notice that asks for one,
  once. A factory that only carries a folder (an old file, a script) joins the project for it on save.

## Consequences

* One place for each setting, and the run that happens in a project always reads that project's settings.
* Changing the files or workspace for a project changes every factory in it. Someone who wants a factory to see different
  files needs a second project on the same folder, which is a deliberate cost of the model.
* The factory no longer has "its own folder": run-time code still reads `context.projectPath`, but it is always filled
  from the project. Exports still carry no project and no paths; an import is placed into the project the user chose, and
  the file's context rules are not kept, because the project decides them.
* Tested in `tests/projects.test.ts` (resolve ignores overrides, stored form, never moves, migration, project required),
  `tests/archive-cleanup.test.ts` (copying), `tests/recent-projects.test.ts` (tabs and flow) and `e2e/smoke.mjs`.

## Alternatives considered

* **Keep "No project" as an option.** Rejected: it keeps a second way to hold a folder and the migration, import and run
  paths that go with it.
* **Keep overrides but hide them.** Rejected: invisible state that differs between factories in one project is the
  problem being fixed.
* **Allow moving a factory between projects.** Rejected: copying already covers it and keeps the history of the original
  tied to its project (runs record the project they started in, ADR-0044).

## Amendment: one Task tab that also runs

The Run tab is gone. A factory has four tabs, in the order it is walked through: **Task, Steps, Model strategy, Skills**. The Task
tab holds the task box, "Propose setup from task", the provider for this run, the Run button and, below, the run's console with
its steps. Old links to `/run` and `/run/<runId>` open the Task tab.
