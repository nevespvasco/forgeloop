# ADR-0178: The Autopilot interface has one place for each thing

* Status: Accepted, amends [ADR-0091](0091-kit-screen-bodies.md) (where this edition shows the cost and context cards) and, for this edition,
  the hover rule of [ADR-0019](0019-renderer-visual-system.md)
* Date: 2026-12-23

## Context

A review of every screen of the Autopilot edition ([ui-review-autopilot.md](../ui-review-autopilot.md)) found actions nobody could press, sentences
cut with no way to read the rest, states that said something false (a failed test in green, "Connected" with no key), and the same number or
state shown up to seven times. A person who had not built the app could not follow it without help.

## Decision

* **Four screens, one purpose each**: Work (which task needs me), Projects (which run by themselves), Usage (am I near a limit, where did it go),
  Settings (what the whole app needs). A task and a project each open as a page of their own.
* **Pause autonomy is in the top bar**, on every screen and at every width. "Pause" means the whole app and nothing else; one task is *stopped*
  and *resumed*.
* **One function decides the group of a task** (`groupOf`): Needs you, Working, Waiting, Done. The list, the counts and the search all read it. A
  reason it does not know goes to *Needs you*, never to *Waiting*.
* **The reason comes first and whole**, as plain text, with the action it needs next to it. It is hostile text (never Markdown, never a link).
* **Nothing is reachable only by hover, a shortcut or the search.** Rare actions sit in a ⋯ button that always shows. ADR-0019 let row
  actions appear on hover; this edition does not.
* **A state is only claimed when it was checked.** A provider or an integration says *Not checked*, *Key saved*, *Works* or *Test failed*; opening an
  integration never switches it on.
* **Leaving never loses work, and a switch never saves a form.** A project with unsaved changes asks before leaving; its autonomy switch saves
  only itself. Everything that deletes asks, and says what goes and what stays.
* **The kit's cards appear once.** `CostWaterfall` and `ContextWindow` are in a task's *Cost* tab only, no longer in a project or in Usage. The
  drawing of a run (`AgentOrchestration`) is behind *Diagram and log*; the steps are a readable list first. Usage has one `TrendChart` and tables.
* **Tokens stand in for dollars** when no model has a price, and the screen says so. An allowance window whose use is not reported is never
  drawn as 0%.
* **Three stored settings keep having no control**: `requireEvidence`, `gateRules` and `prodKeyExceptions`. They loosen or tighten safety rules,
  and no message of the app sends a person to them.

Contracts, services, the engine, policies, merge rules, defaults and stored shapes did not change. The renderer adds no model call. *Get started*
reads the computer check and the integrations' state, which are local lookups.

## Consequences

* Every bridge method the old interface called is still called; `work.setProjectEnabled` is new to it (the switch used to save the whole form).
* The edition's own styles are one file per screen (`ui`, `work`, `projects`, `task`, `settings`). `edition.css` keeps the document rules only.
* A few pieces are the edition's own because the kit has none: page header, list row, save bar, error note. They are in `components/ui.tsx`.
* The pure rules are tested in `tests/edition-renderer-*.test.ts` and `tests/edition-usage.test.ts`; `e2e/autopilot.mjs` drives the screens.

## Alternatives considered

* **Keep the board with columns.** It needs a wide window, cuts the reason, and a task that waits for a person looks like one that does not.
* **Actions on hover, as in ADR-0019.** Calmer to look at, and the reason half of the actions were never found.
* **An advanced mode that hides settings.** A second state to explain. A named *Advanced* tab does the same and is always there.
