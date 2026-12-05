# ADR-0043: Projects, inherited by factories with per-field overrides

* Status: Accepted; amended by ADR-0046 and [ADR-0048](0048-no-compatibility-with-pre-release-data.md) (`projectOverrides` removed)
* Date: 2026-12-05

## Context

A factory pointed at its folder through `context.projectPath` and kept its own file settings and workspace. People who
work in the same few folders set them up again for every factory, and a change (a new ignore pattern, a worktree) had
to be repeated everywhere. The task was typed late, in the Run tab, and nothing could suggest a model strategy or steps
from it.

## Decision

* **A saved `Project`** (`projects/<id>.json`, one file each, `ProjectStore`) holds a name, an absolute folder, the files
  the model sees (`include`, `exclude`, `disabledDefaults`, `maxBytes`, `includeTree`), the workspace, and the ids of
  the templates suggested for it. Model, budget and skills are not in it: they stay in the app-wide defaults
  ([ADR-0042](0042-defaults-for-new-factories.md)).
* **A factory may belong to one project** (`projectId`). It inherits the project live, except the fields it lists in
  `projectOverrides` (`PROJECT_FIELDS`: the context fields and the workspace fields). Nothing ever flows from a
  factory to its project.
* **One place resolves it.** `resolveFactory` (`@shared/project-helpers`) is applied by `factories.get` / `list` in
  core, so the engine, scheduler, CI service, context preview and export see a plain factory with the project's folder.
  `toStoredFactory` removes the inherited values on save. The renderer's draft pins any inherited field an edit changed
  (`pinChangedFields`), and the Project tab offers "Back to the project" per field.
* **Deleting a project** deletes its factories with it, and the user chooses whether their runs are deleted or kept in
  History, archived ([ADR-0044](0044-archiving-and-cleaning-up.md); this first kept the factories, unlinked, with the
  values they had). Saving a factory that names a missing project is refused.
* **Templates and projects are many to many.** A project's `templateIds` only order and suggest (its templates come
  first); every template works in every project. A template made from a factory never keeps the project or the task.
* **The task is kept with the factory** (`task`) and is what a run is given. It is never exported to a template.
* **Proposing a setup.** `planner.proposeSetup` asks a model for a name, description, model strategy, steps and skills
  that suit the task. The task is framed as data. Only the *names* of skills that could be used are sent, and the answer
  is filtered to names that exist ([ADR-0020](0020-skills-untrusted-instructions.md)). Model output is parsed leniently:
  a bad field is dropped, not fatal. It only suggests: a review dialog applies what the user ticks, and never replaces
  steps without asking.
* **Machine-specific and not exported.** A project holds an absolute path, so projects are never exported and an
  imported or exported factory carries its effective values but neither `projectId` nor `projectOverrides`.
  Safety switches (`trustCommands`, command access, `allowUserSkills`, schedule) stay per factory and are untouched by a
  project.

## Consequences

* Setting a folder up once is enough; a change to the project reaches its factories at once. A factory can still deviate
  on any inherited field, visibly.
* `context.projectPath` of a factory in a project is not stored; code that reads a factory through the services never
  sees the difference. Code that reads the factory store directly must use the resolved form.
* A new inheritable field is added to `PROJECT_FIELDS`, `ProjectSchema`, `PROJECT_FIELD_LABEL` and the Project page together.
* Tested in `tests/projects.test.ts`, `tests/propose-setup.test.ts` and the e2e run.

## Alternatives considered

* **Copy the project's settings into the factory when it is created**: simple, but a later change to the project never
  reaches existing factories, which is the main reason to have one.
* **Edits on a factory write back to the project**: surprising, and one factory could change another's behaviour.
* **Applying the proposed setup automatically**: it would overwrite work; a model's guess must be reviewed.
