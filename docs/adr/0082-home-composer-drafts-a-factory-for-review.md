# ADR-0082: Home opens on a composer that drafts a factory for review

* Status: Accepted, amended by [ADR-0087](0087-home-a-conversation-that-drafts-a-factory.md) (the composer is a conversation; the panels below it stay)
* Date: 2026-12-10

## Context

ADR-0047 removed the task-first way to start a factory: it asked for a name and a description, then a task, and then the
proposal suggested a name again. What is left is project, then name, then an empty factory, then the Task tab, then "Set up with
AI". The first thing a person knows is what they want done, not what to call it, and the app opened on a flat list of cards
that said nothing about state.

## Decision

* The app opens on **Home** (`#/`; `#/factories` stays the list). Home has one composer: a text box, the project the factory
  belongs to, and *Draft a factory*. The project is chosen first because it owns the folder and the files (ADR-0046).
* Sending calls the existing `planner.proposeSetup` with the text as the task. No new bridge method, no new stored state.
* The result is shown in the existing review dialog, now with a **Name** and a **Description** filled from the proposal (the
  planner already returned them; ADR-0047 had the UI drop them). The user confirms or edits both; names stay unique per project.
  The model suggests a name, the user decides it. This is the one part of ADR-0047 that changes.
* Nothing is saved before **Create**. Closing the dialog discards the draft. Create builds the factory with the project's
  defaults, applies only what was ticked and opens the Steps tab.
* Below the composer Home shows what needs the user (open gates), the latest runs and the latest factories, from data the
  renderer already holds.
* The Factories page is a board: tabs by state (All, Needs you, Running, Failed, Scheduled, Drafts), search, project filter, sort,
  optional grouping by project. A card's state is one value derived by `lib/factoryBoard.ts`.

## Consequences

* A person can go from a sentence to a reviewable factory in one step; the older routes (blank, template, file, JSON, folder)
  are unchanged and the new-factory dialog gains a *Describe it* tile that opens Home.
* Planner output is still untrusted: the proposal is parsed by `planner.ts`, and a suggested name is capped at 80 characters and
  checked for uniqueness before it can be saved.
* The keyboard shortcut for Home is new (`mod+9`); the existing page shortcuts do not move.
* Tested in `tests/renderer-factory-board.test.ts`, `tests/renderer-setup-change.test.ts` (`nameFromTask`) and
  `tests/renderer-router-audit.test.ts`.

## Alternatives considered

* **A multi-turn chat that refines the factory.** Needs stored conversations and a planner that takes history. The review dialog
  already lets the user choose parts, and "Try again" asks again. Can follow if one shot proves too little.
* **The composer above the Factories list.** Keeps one page but mixes a start action with a browse view.
* **Saving the draft immediately and renaming later.** Leaves half-made factories behind and breaks the unique-name rule.
