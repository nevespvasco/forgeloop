# ADR-0087: Charts, run pieces and indicators are the kit's items, fed with the app's real data

* Status: Accepted
* Date: 2026-12-11

## Context

ADR-0084 and ADR-0086 moved controls and pages to the component kit. What was still drawn by hand were the pieces the kit
also has finished versions of: the usage charts and meters, the run console's tool calls, plan and timeline, the audit
table, the memory list, the sidebar navigation, the drafted plan on Home, and the small animated indicators. The kit
(0.4.0) lets an app own an item's state (`x` and `onXChange`), receive its actions as callbacks and translate its text, so
these can show real data.

## Decision

- **Usage:** `StatCard` (runs, tokens, cost, time, with the change against the period before), `KpiChart` (a line per factory,
  per day), `UsageMeter` (today against a daily limit) and `DataTable` (the breakdown).
- **Run console:** `ToolCallGroup` (an agent's tool calls), `AgentTrail` (an agent's plan) and `TraceWaterfall` (the run on one
  time axis, nested like its loops and parallel groups; the playhead is the run's own clock).
- **Work inbox:** each group is a `DataTable` with the item's state and labels in its title cell; the title still opens it.
- **Work board:** the runs are an `AgentInbox` by state; "Open run" opens the run, where the decision is made.
- **History:** the audit trail and the list of runs are `DataTable`s (the list picks runs with the table's own checkboxes).
- **Settings:** the setup checklist is a `SetupGuide`, grouped by what the checks look at; every card heading is the kit's
  `CardHeader`; the integration cards, the skill lists and the list of levels are the kit's card parts and data tables; the
  context patterns are a `TagInput`.
- **Needs you:** the list is a `DecisionInbox` ("Answer here" opens the same panel under it, "Open run" goes to the run).
- **Approvals:** before a step runs, its command, device, copies or prompt are an `ApprovalCard`; a CLI provider's request to run a command or use a tool is a `PermissionRequest` (allow once, or for the rest
  of the run when the provider lets it); a model's questions are a `DecisionCardView`, one at a time, with the suggested
  answer marked and a line for your own words. The schedule's time of day is a `TimePicker`.
- **Memory:** `MemoryPanel`, by scope.
- **Sidebar:** the navigation is the kit's `AppNav`.
- **Home:** the latest draft is an `AgentPlan` in its edit phase; renaming or reordering its steps changes the factory that is
  created.
- **Indicators:** the number ticker, shimmer, text reveal and status badge are the kit's.
- Each conversion from the app's data to the kit's props is a pure function in `src/renderer/src/kit/` with its own tests. The
  kit's `autoPlay`, `live` and `animate` are never turned on, so nothing invented is shown.
- The kit is not changed. Where it lacks something the page does without it (below).

## Consequences

- Less chart and list code to keep; the same look as the rest of the kit.
- Lost on purpose: the daily chart's keyboard navigation and forecast; the diff and terminal views inside a tool call (its
  files, line counts and output are shown as the call's result); a note's title, pin, edit and the pause switch in Memory (the
  kit's list has one line of text); the per-event expansion in the audit table (the JSON view has everything); the tooltips
  with shortcuts on the sidebar links.
- Chart lines are painted through SVG attributes, which do not resolve CSS variables, so the series colours are real colours
  in `kit/usage.ts`, kept equal to the app's data colours.
- Every kit item needs its `source/<name>.css` import in `styles/index.css`, or it renders without styles and without an error
  (the number ticker's digits showed as a column of 0 to 9 until its source was added).

- Also lost: the reason typed when stopping a run at an approval or denying a request, `j`/`k`, Enter and the leaving animation on
  the needs-you list, and the typed answer to an agent's own question (that one keeps the old
  panel, since the kit's prompt has no text field); the card's project name and cost on the board, shift-click ranges and the `j`/`k` keys on the history list, and the
  hover preview.

## Not converted

The review of a step's output after it ran (edit it, give feedback, try again), the stage strip and the run header of the run
console; the flow and
the step list;  skills, models and schedules; the rest of settings. The kit has items for some of
them (approval card, decision card, permission request, flow builder, scheduled runs, settings screens), but each is a
recording of a demo that cannot hold the app's data without losing what the app does (editing a command before approving,
loops and parallel groups, cron-like schedules). They stay as they are until the kit can carry that.
