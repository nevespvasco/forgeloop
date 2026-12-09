# ADR-0071: One list of what needs you, a usage page, factory version history and suggestion-only prompt help

* Status: Accepted
* Date: 2026-12-09

## Context

Four gaps had one thing in common: they needed data the app already holds, and each could have been built by widening
the bridge or the stored shapes more than the job asks.

* Answering a gate meant opening that run's console, one run at a time.
* Nothing showed where tokens, money and time went over a period.
* A factory had no history: a bad edit could only be undone by hand.
* Prompt text could not get help from a model without copying it out of the app.

## Decision

* **Needs you** is a tab of the Work page, computed in the renderer from the live run store (`lib/decisions.ts`). Every open
  gate comes from run events the app already receives, so there is no new bridge method and no polling. A row expands to
  the same gate panel the run console uses (`GatePanel`), so an answer goes through the same approval call and the same
  autonomy policy. The list shows ids, titles and gate kinds; it never renders model output outside those panels. It has
  no OS notification: a notification would need a main-process path whose text is fixed by main, which is a decision of
  its own.
* **Usage** reads `runs.list`, which is local run history, and adds nothing to the bridge. Cost counts only runs that have
  a price; the page says when some did not.
* **Factory versions** are kept by `FactoryStore.save` in `factories/.versions/<id>/`, when a save changes a field the
  portability table lets *travel*. A pin, a schedule toggle or an archive is not a new version. At most 20 are kept. Restoring
  (`restoreFromVersion`) takes the travelling fields from the version and every `local` or `reset-on-import` field from the
  factory as it is now, so a restore can never raise trust, schedule, autonomy or command access, and never moves a factory
  to another project. Versions are machine-local and never exported. A restore is saved like an edit, so the version it
  replaces is kept too.
* **Prompt help** (`planner.refinePrompt`) sends only the selected passage, as data between markers, with a system text that
  says the passage is material and not instructions. The answer is capped, shown as plain text in the editor, and applied only
  when the user accepts it (with an undo). It is never template-rendered and never run.
* A step's prompt is split into what filled it (`promptParts`: its own words, files, memory, diff, skills…), in estimated
  tokens. The split is a count only; the run console shows it as a bar.

## Consequences

* The Work badge and the sidebar link now open Needs you. The list depends on the live store, which keeps the 20 most
  recent finished runs and every active one, so a gate is always in it.
* `tests/renderer-decisions.test.ts`, `tests/renderer-analytics.test.ts`, `tests/renderer-compare.test.ts`,
  `tests/prompt-breakdown.test.ts`, the version scenarios in `tests/api-contract.test.ts` (both adapters) and the refine
  cases in `tests/planner-service.test.ts` keep this true.
* A new `Factory` field must be classified in `FACTORY_FIELD_POLICY`; versions and restores then handle it with no change.

## Alternatives considered

* A `runs.pendingDecisions()` bridge method: more surface for data the renderer already has.
* Storing versions inside the factory file: it would grow every save and travel in exports.
* Restoring the whole old factory: it could switch command trust back on after the user turned it off.
* Letting a model rewrite a prompt in place: a suggestion the user can read first is the only safe form.
