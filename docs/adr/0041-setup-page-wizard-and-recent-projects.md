# ADR-0041: One Setup page, a new-factory wizard, and recent project folders

* Status: Accepted
* Date: 2026-12-05

## Context

A factory was set up across three places in an order that did not match how it is thought about: a bare "choose the
project folder" modal, a Design tab (name, description, steps, skills, safety) and a Context tab (the folder again, git,
where a run works, which files the model sees). The folder was picked twice in two different widgets, name and
description were far from the folder, and nothing remembered the folders already used, so every new factory started with
the system dialog.

## Decision

* The tabs are **Run, Setup, Schedule**. Setup is one page in the order a factory is set up: Basics (name,
  description), Project (folder, git, where a run works, the files the model sees, project files and the context
  inspector), Task (input hint, default provider and model, model strategy), Steps, Skills, Safety and budget. A section
  list keeps each part one click away (`/factory/<id>/setup/<section>`). Links to the retired `design` and `context` tabs
  open Setup.
* A new factory (blank, from a template, or an import without a folder) opens a **wizard** over the Setup page with the
  same parts one at a time: Basics (including the folder and where a run works), Task, Steps, Skills, Safety and
  budget. It edits the saved factory, so "Finish now" at any step leaves a working factory, and nothing is lost by
  closing it.
* Each part exists once (`FactorySections.tsx`, `FactorySettings`, `FactorySkills`, `WorkspaceSection`) and is used by
  both the page and the wizard. One `ProjectFolderPicker` replaces the dialog's and the Context tab's own pickers.
* **Recent project folders**: `Settings.recentProjects` (path and last use, at most 12, newest first), updated by core
  when a factory is saved with a folder it did not have. The picker offers them first, each can be removed, and the
  system dialog opens at the most recent one. The list is machine-specific: it lives only in settings, so it is never in
  an export, a template or a flow file. Older settings files simply lack it.

## Consequences

* Nothing the two tabs did is gone; only the duplicated folder pickers were merged.
* The recent list can name a folder that no longer exists; choosing it behaves like any missing folder (the Run tab and
  the file browser say so).
* Tested in `tests/recent-projects.test.ts` (helpers, core updates, the dialog's start folder, no export, route
  compatibility) and in the e2e run.

## Alternatives considered

* **A stepper that replaces the editor**: forces a linear path on people who edit a factory every day. The wizard is
  only the first look; Setup is where work happens.
* **Recent folders derived from every factory's `projectPath`**: misses folders of deleted factories and gives no order
  of use.

## Amendment (2026-12-05): tabs replace the Setup page and the wizard

Trying it showed that one long page and a dialog were both too much at once. The sections are now tabs of the factory,
in the same order: Basics, Project, Task, Steps, Skills, Safety and budget, then Run and Schedule. Each section body is
the same component as before. There is no wizard dialog: a new factory opens on Basics with a short note, each setup tab
ends with Back / Next buttons, and Basics and Steps carry a small "done" mark. Everything is optional and every tab is
one click away. Old links (`/design`, `/context`, `/setup`, `/setup/<section>`) open the matching tab.

## Amendment (2026-12-05): the task comes first, settings move to a drawer

[ADR-0043](0043-projects-inherited-by-factories.md) changes the path. The tabs are Basics (name, description and the
project), Project, Task, Model strategy, Steps, Skills and Run. The task is written on its own tab, before the model
strategy, steps and skills, and a button there proposes those from it. Safety and budget and the Schedule are no longer
tabs: a gear in the factory header opens them in a drawer (`/safety` and `/schedule` still open it). One Run button in the
header is enabled once there is a task, a step and a usable provider, and says what is missing when it is not.

