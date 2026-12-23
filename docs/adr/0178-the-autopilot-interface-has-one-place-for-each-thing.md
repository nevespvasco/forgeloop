# ADR-0178: The Autopilot interface has one place for each thing

* Status: Accepted, amends [ADR-0091](0091-kit-screen-bodies.md) (where this edition shows the cost and context cards) and, for this edition,
  the hover rule and the colour values of [ADR-0019](0019-renderer-visual-system.md)
* Date: 2026-12-23

## Context

A review of every screen of the Autopilot edition ([ui-review-autopilot.md](../ui-review-autopilot.md)) found actions nobody could press, sentences
cut with no way to read the rest, states that said something false (a failed test in green, "Connected" with no key), and the same number or
state shown up to seven times. A person who had not built the app could not follow it without help.

## Decision

* **Four screens, one purpose each**: Work (which task needs me), Projects (which run by themselves), Usage (am I near a limit, where did it go),
  Settings (what the whole app needs).
* **A page uses the whole window.** One header row (title, filters or tabs, actions), then panes that scroll on their own. A task and a project
  open next to their list. Under 900 px of room one pane shows at a time, with a way back. Only prose and single fields keep a reading width.
* **Pause autonomy is in the header of every page**, on every screen and at every width. "Pause" means the whole app and nothing else; one task is *stopped*
  and *resumed*.
* **One function decides the group of a task** (`groupOf`): Needs you, Working, Waiting, Done. The list, the counts and the search all read it. A
  reason it does not know goes to *Needs you*, never to *Waiting*.
* **The list of Work shows tasks, and what a person has to know.** A filter shows one group (kept on this computer) with the count of each. A row is
  its title, state, id and project, with one line of the reason when it needs somebody; the rest is one press away. The answer to *Look for tasks
  now* shows after the press only. Notes stay when something is wrong, waits for an answer, or the allowance holds everything back.
  Repeated failures are on Usage, and projects that are off are on Projects.
* **The reason comes first and whole**, as plain text, with the action it needs next to it. It is hostile text (never Markdown, never a link).
* **Nothing is reachable only by hover, a shortcut or the search.** Rare actions sit in a ⋯ button that always shows. ADR-0019 let row
  actions appear on hover; this edition does not.
* **A state is only claimed when it was checked.** A provider or an integration says *Not checked*, *Key saved*, *Works* or *Test failed*; opening an
  integration never switches it on.
* **Leaving never loses work, and a switch never saves a form.** A project with unsaved changes asks before leaving; its autonomy switch saves
  only itself. Everything that deletes asks, and says what goes and what stays.
* **The kit's cards appear once.** `CostWaterfall` and `ContextWindow` are in a task's *Cost* tab only, no longer in a project or in Usage. The
  drawing of a run (`AgentOrchestration`) is once on a task. Usage has one `TrendChart`, tables and bars of the same numbers.
* **A task is a drawing first, and there is no list of steps.** Under the reason and its action comes the whole task on the kit's canvas, from edge to
  edge, with timeline, tokens and log folded under it. In a narrow pane it opens on the stage that needs somebody, failed or runs, large enough
  to read. A drawing answers *where is it* well and *what is wrong* badly, so the reason always comes before it, in words.
* **A project draws the way of its tasks** from its own unsaved form: source, branch, checks, pull request, approval, merge, and production, which is never
  touched. Each place opens the tab that decides it.
* **A drawing never says more than what was recorded.** A check whose command failed is failed, even though its step ended; a task held for a person
  says that an approval is not enough; an allowance is always said as *used*.
* **A message box is only offered where the message arrives.** A paused or blocked task keeps it for its next run or fix, or refuses it with the
  reason and the text stays in the box (ADR-0129). A pull request whose worktree is gone always refuses, so the box is not there.
* **One wheel of ten colours, and each has one job** (`styles/palette.css`). It changes values in this window only; Forgeloop keeps its orange and
  its own colours. The surfaces are a blue slate in clear steps: lists and header forward, what is open behind them, a drawing deepest. Teal, from
  the Autopilot's mark, is pressed; amber waits for a person, blue is at work, green went well, red failed. Cyan, indigo, violet, pink and orange
  tell things apart (kinds of step, parts of a chart) and never say how something went. So the kinds of step no longer have the colours of ADR-0050
  here: a check was lime there, and a check that failed had a green edge. Two earlier versions failed: one tone of green under everything, then
  colours that were right one by one but meant two things at once.
* **In a drawing the state wins.** The kind colours the tag and the mark of a card; its edge is grey, or the colour of failed, at work or waiting.
* **The kit's own fixed colours are put back on the wheel** (`styles/kit-colors.css`). It writes some into its parts, so one state had three colours on
  one screen. They are found by the name of the class, which a new version may change: a test then fails and names it.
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
* **Steps as a list with the drawing in a tab of its own.** Built first. The same steps twice, and the picture that explains them was the hidden one.
* **An advanced mode that hides settings.** A second state to explain. A named *Advanced* tab does the same and is always there.
