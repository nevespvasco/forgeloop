# ADR-0027: Custom templates: saved from a factory, never carrying trust, schedule, budget or project

* Status: Accepted
* Date: 2026-12-03

## Context

Only the shipped templates could be used to start a factory. A user who had tuned a workflow (prompts, a loop, a test
command) could duplicate or export it, but could not offer it next to the shipped ones, and duplicating copies
everything: the project folder, command trust, the schedule and the budget.

## Decision

* **A custom template is created from a factory** ("Save as template…" in a factory's actions menu), not authored in a
  separate editor. The factory editor already is the template editor; a second one would drift from it.
* **It stores the reusable shape only**: name, description, group, input hint, steps, context settings without
  `projectPath`, and default skill names. Never stored: project folder, `trustCommands`, `schedule`, `budget`, `pinned`,
  `allowUserSkills`. A factory made from a template therefore always starts untrusted and unscheduled, the same
  guarantee imports give ([ADR-0010](0010-command-steps-approval-and-trust.md)). Command text is copied literally.
* **One file per template** in `templates/<id>.json`, validated with `CustomTemplateSchema`, written with the atomic
  helpers; a file that no longer parses is skipped. Ids are `tpl_…` and must match `[\w-]+` before they touch a path.
  Shipped template ids are fixed in code and always win a lookup.
* **Same contract for both kinds**: `templates.list` returns shipped templates then the user's (`custom: true`);
  `createFromTemplate` accepts either. Only custom ones can be updated (name, description, group) or deleted.
  Factories already created keep working; `templateId` is only a label.
* **Provider choices are local**: step-level `providerId` / `model` are kept, and cleared at use time when that provider
  no longer exists (`scrubStepProviders`, also used by import). The factory-level default provider and kind mappings are
  not part of a template.
* Details from the UI are validated in core (`CustomTemplatePatchSchema`); the UI never supplies the steps. They are
  re-read from the stored factory.

## Consequences

* Sharing a template with someone else is still export/import of a factory; templates are local to the machine.
* Edits not yet autosaved in the open editor are not in the template; the factory is read from disk.
* Adding a field to the factory that should travel in a template means touching `customTemplateFromFactory`
  deliberately: the default is to leave it out.
