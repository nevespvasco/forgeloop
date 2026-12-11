# ADR-0086: The factory, work and list pages are composed from the kit's primitives

* Status: Accepted
* Date: 2026-12-11

## Context

ADR-0084 moved the shared controls to the component kit but left the large pages as they were: the factory
workspace, the step editor, the flow graph, the work page and the card lists were drawn with their own markup and
roughly four thousand lines of BEM CSS. The kit's larger "domain" items (flow builder, task board, agent graph,
scheduled runs, model router) are scripted recordings: their state is driven by their own timers, their cards have a
fixed size, some text is 8px, and they cannot show a run's real state, reorder or hold loops and parallel groups. They
cannot show Forgeloop's data.

## Decision

- The factory page (tabs Task, Steps, Model strategy, Skills, the flow view and the settings drawer), the work page
  (Needs you, Inbox, Board) and the lists of factories, projects and templates are rebuilt from the kit's primitives:
  card with header, stats and footer, tabs, segmented control, switch field, form field, scroll area, breadcrumb, code
  block, empty state.
- What the kit has no item for is Forgeloop's own code, built on those primitives: the flow graph (nodes are
  buttons laid out by `lib/flowLayout`, the edges are one SVG behind them), the step list with its drag grip and
  Alt+arrow reordering, and the board's columns. The logic in `lib/` does not change.
- The kit is not changed to fit. Where an item does not fit, the page keeps its own control: selects that need an
  accessible name or an "All" choice stay on the native select (the kit's select takes neither), the step-by-step
  plan of models stays a table (the kit's data table truncates every cell to one line and a row is 40px tall), and the
  inbox keeps its pixel-width splitter (the kit's resizable panels are percentages with no single-pane fallback). Layout
  and sizing are Forgeloop's own unlayered CSS: the kit's utility classes are only generated for the kit items
  imported in `styles/index.css`.
- `RunConsole` stays as it is: the history page shares it.

## Consequences

- Fewer hand-written components and less CSS to keep in step with the kit; the pages look like the rest of the kit.
- The kit's breadcrumb carries two greys that the palette bridge cannot map; they sit slightly off the app's greys.
- The word "collapse" in the breadcrumb's code makes Tailwind emit a `.collapse` utility (`visibility: collapse`), which
  would hide the app's own `Collapse`; `components.css` sets `visibility: visible` on it.
- Every new kit item used needs its `source/<name>.css` import, or it renders without styles and without an error.

## Alternatives considered

- *Use the kit's flow builder and task board as they are.* Loses loops, parallel groups, reordering and real run state,
  and the text is unreadable.
- *Change the kit to make those items controllable.* Rejected: the kit is only consumed here.
- *Resizable panels for the inbox.* Percent sizes, and no way to fall back to one pane on a narrow window.
- *A master and detail layout for the step editor.* The template editor shows the same editor in a normal scrolling
  page, steps nest, and the kit's tree swallows Alt+arrows.
