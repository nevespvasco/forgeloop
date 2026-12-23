# ADR-0091: The kit's screens come as frameless bodies; the board uses one, the others stay as they are

* Status: Accepted, amended by [ADR-0177](0177-nothing-hidden-one-purpose-per-screen.md) (this app now uses the kit's shell) and by [ADR-0178](0178-the-autopilot-interface-has-one-place-for-each-thing.md) (where the Autopilot edition uses the cost and context cards); amends [ADR-0088](0088-pages-composed-from-kit-primitives.md) and [ADR-0089](0089-kit-charts-and-agent-items.md)
* Date: 2026-12-11

## Context

The kit has finished screens for an agent inbox board, an agent orchestration canvas, an assistant home, an AI chat with an
agent board and an analytics dashboard. Each one draws its own sidebar (`AgentFrame`, `ProductApp`, `AssistantShell`, or the rail
of `ChatLayout`), has no way to hide it, and plays a scripted scenario (`autoPlay` / `live` on by default, fixed messages,
pixel positions per card, a revenue vocabulary). Mounted as they are, they would put a second sidebar inside Forgeloop's own and
show invented data (ADR-0088, ADR-0089).

## Decision

* **Kit 0.6.0 exports each screen's body without the frame**, additive, so the screens and their stories are unchanged:
  `AgentInboxBoard`, `AgentOrchestration`, `AssistantHomeBody` (and `composerProps` on `AssistantHome`), `ChatPane` and
  `AnalyticsBody` (with `ChartCard`, `AnalyticsKpiTile`, `BreakdownCard`, `ProductBarsCard`). A body has no sidebar, takes
  `className` and HTML attributes, and keeps `autoPlay` / `live` off unless the app turns them on (this app never does).
* **Work › Board is the kit's `AgentInboxBoard`.** It replaces the plain board and adds what the old one lacked: filter tabs
  with counts, a board/list switch (remembered), and a detail panel (state, models, steps). `kit/board.ts` makes `toBoardTask`
  from a run.
* **The panel never answers a gate.** A task has no `approval`; the panel's only action is *Open run*. What a run waits for (a
  command to edit before it runs, a pull request plan, a model's question, a reason typed on a denial) is decided in the run,
  as ADR-0089 already did for the old board. Inline approve and reject stay out of Forgeloop.
* **Not adopted, on purpose:**
  * *Usage ← `AnalyticsBody`.* The page already has the kit's `StatCard`, `KpiChart` and `DataTable` (ADR-0089). The body's chart
    is static (no hover, no metric switch), its breakdown needs a series per row that the run history does not give cheaply, and
    its fixed header carries a date range and an export the app has no use for. The swap would lose features and gain a look.
  * *Run console ← `AgentOrchestration`.* Its trace axis is a fixed 7 px per second, so a run of minutes is a strip of thousands
    of pixels, and its cards are a fixed size. Runs here have loops, parallel groups and copies with real durations; the
    waterfall of ADR-0089 already shows that data on its own axis.
  * *Home ← `AssistantHomeBody` and `ChatPane`.* Home already is a greeting, a composer on the kit's `ChatComposer`, examples
    and, once a message is sent, a log with a docked composer and the kit's `AgentPlan`. The kit's home forces its own mode menu,
    workspace chip and app list on the composer; the app's composer picks a project. No code would be removed.
  * *AI chat with agents.* A scripted single reply and a blocker card: it cannot hold the draft conversation.

## Consequences

* The kit tarball is `vendor/nevespvasco-dark-ui-kit-0.6.1.tgz` (built from the kit's `forgeloop-components` work). The five
  bodies are there for the next page that can use one; none of them is imported by the app except the board.
* Lost on the board: the old column-only layout's per-card expansion and its *Approve* button (it only opened the run).
* The kit's board draws lists with markers and margins and expects a reset; `.board__inbox` in `work.css` removes them.
* `source/agent-inbox-board.css` is imported in `styles/index.css`, as every kit item needs.
* The Autopilot edition also uses two kit cards, both read-only and built from stored runs (`renderer/src/lib/cost.ts`):
  * `CostWaterfall`: the task page's *Cost* tab, the project's *Last task* section and the Usage screen ("Where 30 days went": a
    group per project, its costliest tasks inside, no durations). `UsageSeries` carries `inputTokens` / `outputTokens` next to `tokens`.
  * `ContextWindow`: the task page and the project's *Last task*, from the last model step's `promptParts`. It needs the window
    the agent reported (`StepRun.context.size`); without it the card says so instead of guessing a model's limit. No remove
    or compact buttons: the app does not edit a run's prompt. Usage has none, as it has no single window to fill.

## Alternatives considered

* *Adopt the kit's shell for the whole app.* Every page, the sidebar tree, the allowance dock and the e2e would change for one
  list of runs.
* *Rebuild the screens from kit parts in the app.* More app code for the same result as exporting the bodies once.
* *Mount the screens as they are.* Two sidebars and a recording instead of the run history.
