# ADR-0047: One way to start a factory, unique and editable names, one AI setup dialog

* Status: Accepted (the AI never proposes a name: amended by [ADR-0082](0082-home-composer-drafts-a-factory-for-review.md), which lets it suggest one the user confirms)
* Date: 2026-12-05

## Context

"New factory" offered *Start from a task* and *Start blank*. Start from a task asked for a name and a description, then for a
task, and then the proposal suggested a name and a description again. A blank factory began with a placeholder step, so the
proposal offered "Add to the current steps / Replace them" when there was nothing to replace. "Break down a goal with AI" on the
Steps tab did almost the same thing as "Propose setup from task" on the Task tab. The Task tab also carried a "Provider for this
run" override nobody asked for. ADR-0046 made the name final, so a typing mistake could not be fixed, and nothing stopped two
factories in a project from having the same name.

## Decision

* **One way to build from nothing.** *New factory → project → Start a new factory* asks for the name (required) and the
  description (optional) and opens the factory on its Task tab with **no steps**. Templates, files, pasted JSON and a project
  folder stay as "Or start from". The task-first dialog is gone.
* **Names are unique per project**, ignoring case and the spaces around and inside the name. `factories.save` refuses a clash
  ("A factory named … already exists in this project."). The app's own creations (duplicate, template, import) never fail: a
  taken name gets a suffix, `(copy)`, then `(copy 2)`. A factory that already has a clashing name (made before this) keeps it
  until it is renamed. Helpers: `isFactoryNameTaken`, `uniqueFactoryName` in `shared/domain-helpers.ts`.
* **Name and description can be changed.** A pencil in the factory header and *Rename…* in the sidebar menu open the same dialog
  that asks at creation, filled in, with the same uniqueness check shown as the user types. This replaces the sentence in
  ADR-0046 that said they are not edited later.
* **One AI setup dialog.** *Set up with AI* (Task tab, factory with no steps) and *Add steps with AI* (Steps tab, and Task tab
  once there are steps) open the same dialog: a brief ("What should the steps do?", filled with the task), then a review of the
  proposed model strategy, steps and skills. It never proposes a name or a description. *Add to current / Replace them* appears
  only when the factory already has steps, and Add is the default. "Break down a goal" is gone from the UI; `planner.breakdown`
  stays in the API for now.
* **No "Provider for this run" on the Task tab.** A factory's provider and the model strategy decide. `runs.start` still accepts
  an override for schedules, CI and scripts.

## Consequences

* A new factory is honestly empty; the Task tab's readiness list says "Add a step" until there is one.
* The dialog asks for a model when the chosen provider ships none (Ollama), instead of failing with "no model selected". The
  model list opens upward when there is no room below it.
* Tests: `tests/renderer-factory-names.test.ts`, `tests/services.test.ts` (uniqueness), `tests/renderer-multiselect.test.ts`.

## Alternatives considered

* Unique across all projects: rejected, two projects can reasonably each have "Release notes".
* Keeping both AI dialogs with different names: rejected, the difference between a task and a goal is too subtle for a user.
* Letting the model propose the name: rejected, the user names the factory first and that name stands.
