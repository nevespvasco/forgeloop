# ADR-0024: The project folder is chosen first

* Status: Accepted
* Date: 2026-12-03

## Context

A factory's project folder decides what most of its steps can do: `{{files}}` cannot be built without it (the run
stops), command steps have nowhere to run, `{{diff}}` renders empty and proposed files cannot be applied. Yet a new
factory opened on the Design tab and the folder lived on the third tab (Run, Design, Context, Schedule). A first-time
user configured providers, steps and skills before finding out, often from a failed run, that the folder was missing.

ADR-0019 fixes how tabs look (text-only, accent for the active tab) but records no order, so this changes no earlier
decision; it records a new one.

## Decision

* Creating or importing a factory that has no project folder (blank, from a template, from a file or pasted JSON)
  opens a short first step, a dialog over the new factory: **Choose folder…** with the `{{files}}` preview from the
  Context inspector, which steps use the folder and what fails without it, and **Skip for now** (also Escape) for
  factories that do not touch a project. The renderer drives it through `useUi.folderSetupFor`, set by `openFactory`.
* The workspace tabs are **Run, Context, Design, Schedule**: the folder and context rules come before the steps.
  We moved the tab rather than merging the folder into the top of Design: Context also holds the include/exclude
  rules, the file tree, git and the inspector, which would crowd the step editor, and Design keeps one job.
* The Run tab shows an inline notice, with **Choose folder…** and a link to the Context tab, whenever the factory has
  no folder and an enabled step uses `{{files}}` or `{{diff}}`, asks for file blocks to apply, or runs a command.
  When the run cannot succeed (a `{{files}}` or command step), pressing Run asks for confirmation (**Run anyway**)
  instead of starting a run that is known to stop.
* Detection is pure renderer logic in `lib/projectFolder.ts` (tested in `tests/renderer-project-folder.test.ts`).
  The engine stays the authority: it still fails a `{{files}}` or command step without a folder, so a heuristic miss
  never runs anything it should not.

## Consequences

* New users meet the folder before anything else, and can still skip it.
* The "applies files" check is a heuristic: it looks for the fenced `file=` / `path=` / `filename=` convention in the
  prompt or system prompt. A step that asks for files in other words gets no notice (it can still be applied later,
  once a folder is set).
* Choosing a folder from the dialog or the notice saves the factory immediately, so a run started right after reads it.
* No contract or stored shape changed; the mock API needed no change.

## Alternatives considered

* **Folder field at the top of Design.** Rejected: it splits the context settings over two tabs or crowds Design.
* **Refuse to start a run without a folder.** Rejected: conditions can skip the steps that need it, and a run of the
  earlier steps can still be useful; a confirmation keeps the choice with the user.
* **A multi-step creation wizard (folder, provider, steps).** Rejected as heavier than the problem: only the folder
  is a common blocker, the rest have working defaults.
