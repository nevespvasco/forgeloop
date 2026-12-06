# ADR-0050: Step kinds get their own colours; things that open and close slide

* Status: Accepted
* Date: 2026-12-06
* Amends: [ADR-0019](0019-renderer-visual-system.md) (colour for step kinds)

## Context

Every step card looked the same whatever it did, so a long list of steps had to be read to be told apart. ADR-0019 had
removed the colour from step-kind badges because it was decoration drawn in the accent, which is the one colour that means
"you can act here". Separately, the interface switched regions on and off: a step card, a setting, a folder, a panel
appeared and vanished in one frame, which made it hard to see what had moved.

## Decision

* **A palette just for step kinds** (`--kind-*` in `tokens.css`, both themes). It is not the accent and not a status colour,
  and a test keeps it that way. Related kinds share a colour: loops and parallel groups, commands and devices.
* **One mapping**: `KIND_TONE` in `lib/steps.ts` gives each step kind a tone. An element carries `data-tone`; the rule in
  `components.css` turns it into `--kind` and `--kind-soft`. No screen picks a kind's colour by itself.
* **Small marks only**: the icon tile and a thin edge on a step card, the icon in the Add step menu, the node in the flow
  graph, a dot or icon in the run's stage strip and step list, and a dot in the AI setup proposal. Never text, never a
  filled card. The kind's name and icon stay, so colour is never the only cue.
* **Opening and closing slide and fade** through `components/Collapse.tsx`: height by `grid-template-rows`, content kept
  mounted until it has finished closing, `inert` while closed, nothing animated on first render. Native `<details>` do the
  same in CSS (`::details-content`). Disclosure arrows turn (`.chevron-turn`) instead of swapping icons. Reduced motion
  cuts all of it to nothing through the global rule in `base.css`.

## Consequences

* Adding a step kind needs a `KIND_TONE` entry (a test fails otherwise).
* Closed content is not in the page for the first moments after it closes; anything that waits for it to vanish must wait
  `COLLAPSE_MS`.
* The palette has to stay readable as an icon on the card surface in both themes (3:1, tested).
* Tested in `tests/renderer-step-kinds.test.ts`.

## Alternatives considered

* **Tint the whole card or the header.** Louder, and it competes with state (running, failed) and with the accent.
* **Reuse the status colours and the accent** (the flow graph did): the same orange or green then meant a kind in one place
  and a state or an action in another.
* **Animate with CSS only, no component.** `height: auto` cannot be transitioned out of a region that is removed from the
  page; the component keeps it there just long enough.
