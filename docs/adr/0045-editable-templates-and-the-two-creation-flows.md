# ADR-0045: Editable templates and the two ways to create a factory

* Status: Accepted
* Date: 2026-12-05
* Amends: [ADR-0027](0027-custom-templates-from-factories.md) (what a template keeps, how it is edited)

## Context

A template should be a factory that is already set up, so that all the user writes is the task. That only works if the
user can change anything in it. Creating a factory also had one path: a blank factory, configured tab by tab. Someone who
knows the task but not the setup had no shortcut, and the sidebar could only archive or delete one factory at a time.

## Decision

* **Everything in a template is editable**, shipped or not, on its own page (`#/templates/<id>`): details, model
  strategy, steps, skills, and the files a factory will send. It reuses the factory editor's sections over an in-memory
  draft (`useTemplateDraft`) that never autosaves and never creates a factory.
* **Saving asks which.** *Update template* overwrites a template of yours (id and creation date kept). *Save as new
  template* adds a separate one. Both go through `templates.saveFromShape`, which re-derives the template with
  `customTemplateFromFactory`, so nothing the UI sends can bring back a project folder, a task, trust, a schedule, a
  budget, a pin or the credential-file switches.
* **A shipped template is never edited in place.** Updating it saves your own template with `replaces: <shipped id>`;
  the gallery shows yours instead and `createFromTemplate` uses it. **Restore original** (`templates.restoreShipped`)
  deletes that copy.
* **A template now keeps the model strategy** (`modelStrategy`, `kindModels`, `tierModels`), additively. Providers that no
  longer exist are cleared when a template is used, like step providers.
* **Two ways to create a factory.** *Start from a task*: write the task and pick a project, `planner.proposeSetup`
  proposes the setup, the user reviews it (ticking or unticking each part, changing nothing or everything), and only then
  is the factory created and opened on Run. Cancelling creates nothing. *Set it up yourself*: the blank factory, with the
  guided tabs ending at the task. Templates and imports stay as secondary choices.
* **The sidebar can select several factories.** Cmd/Ctrl-click toggles one, Shift-click selects the range in the order
  shown; neither opens the factory. A bar offers Archive and Delete…, which call the existing per-factory operations, so
  every rule of [ADR-0044](0044-archiving-and-cleaning-up.md) holds (one confirmation sums the runs; a factory with a run
  in progress is refused and reported). There is no bulk API.

## Consequences

* The template gallery can show one template in place of a shipped one; `templates.list` hides the replaced id.
* The proposal is only a suggestion: the same `applySetupChange` applies it on the Task tab and in the new flow.
