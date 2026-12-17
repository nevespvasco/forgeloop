# ADR-0086: The renderer is built on a shared component kit, in the app's own colours, dark only

* Status: Accepted
* Date: 2026-12-11

## Context

The renderer draws every control itself: about 25 hand-written components in `src/renderer/src/components/` and
roughly ten thousand lines of BEM CSS. ADR-0019 fixed what they look like (tokens, one signal colour, a type
scale) and ADR-0019's motion addendum ruled out an animation library. That has worked, but the same controls
(buttons, menus, tooltips, tables, dialogs) are now also needed in other projects, and keeping several
hand-written copies in step is more work than the controls are worth.

The author maintains a component kit, `@nevespvasco/dark-ui-kit`: React components on Radix primitives and
Tailwind utilities, with a fixed set of shapes, sizes and spacings. It is published privately; only its compiled
output is distributed. Using it here means the renderer shares one set of components with those projects.

Three things in the renderer pull against that and need a decision: the kit is dark only, its sizes were written
in pixels, and two lines of ADR-0019 (no animation library, a light theme) no longer fit.

## Decision

* **Components come from the kit where it has an equivalent.** Each shared component in
  `src/renderer/src/components/` keeps its name and props and renders the kit's component inside, so screens do
  not change. Where the kit lacks something the renderer needs, the property is added to the kit, not worked
  around here. Components with behaviour the kit does not have (the command palette's ranking, the file and
  project trees, the history table's row selection, the run panels) keep their logic and take the kit's shapes
  and parts.
* **The look keeps the app's colours.** Surfaces, text, accent and status colours stay those of `tokens.css`
  (warm graphite, one signal orange). A bridge stylesheet, `styles/kit-bridge.css`, points the kit's colour
  names at these variables, so the kit renders in the app's colours and the accent keeps the meaning given to it
  in ADR-0019. Shapes follow the kit: radii (6, 8, 10, 12 and 16px), control heights (28, 32 and 36px) and shadows are the kit's
  values, kept in `tokens.css` so feature CSS still reads tokens only. The type scale already matches the sizes the
  kit uses (11 to 15px) and is unchanged.
* **Dark only.** The light theme is removed: the `light` colour block, the system option, the animated switch
  and the setting. A stored `light` or `system` value is read as `dark`. The kit has no light palette and
  carrying a second palette through every shared component costs more than the option is used for.
* **Utility classes only inside kit markup.** Tailwind v4 is added without its global reset, and only the
  utilities of the kit components in use are generated (`@nevespvasco/dark-ui-kit/source/<item>.css`). The
  renderer's own CSS stays plain CSS and BEM. The app's base stylesheet moves into a lower cascade layer so it
  never overrides the kit's classes; feature CSS is unlayered and still wins on elements that carry both.
* **Sizes follow the interface scale.** The kit's pixel sizes are expressed in `rem` in the kit itself, so
  `--ui-scale` (ADR-0019) scales kit components together with the rest of the renderer.
* **Fonts stay as they are.** The kit's font files are not imported; the system stack with Inter preferred when
  installed is kept (ADR-0019, bundled fonts).
* **Animation: `motion` is allowed.** This replaces the line "No animation library" in ADR-0019's motion
  addendum. The library uses no `eval`, so the CSP is unchanged. Everything else in that addendum stands:
  durations and curves come from the `--dur-*` and `--ease*` tokens, exits are shorter than enters, reduced
  motion is a mode, and model output is never animated.
* **Icons come from `lucide-react`.** `components/Icon.tsx` keeps its `name` API and maps each name to a lucide
  icon, so the kit's components and the app's own draw from one set.
* **Delivery is private.** The kit is a scoped package on GitHub Packages, installed as a dev dependency like
  every other renderer dependency (they are bundled at build time). CI reads it with the workflow token.

### What is the kit's, and what stays the app's

The kit draws: buttons, icon buttons, badges, key caps, spinners, switches, checkboxes, segmented controls, tabs, text
fields, text areas, selects (the native one), cards, empty states, skeletons, tooltips, menus (button and right-click),
dialogs, toasts, the command palette and code blocks. The app's own logic stays on top of each of them (a menu's items,
the palette's ranking, the toast queue and its grouping).

These stay the app's own, because the kit has no component that does the same thing, and the kit's nearest one is a
demonstration that plays scripted data:

* **Run console panels** (approval, tool permission, questions, tool timeline, waterfall, budget, context map, stage
  strip). The nearest kit components cover less (an approval is approve or deny; a tool call shows JSON, not diffs), keep
  their own clocks (ADR-0019 has one shared clock) and animate open and close with a library where ADR-0050 has one
  `Collapse`. They are built from the kit's parts (buttons, fields, cards, badges, tabs, code blocks).
* **The drawer**, **`Collapse`**, **the trees**, **the history table** (row activation, j/k, range select), **the usage
  charts**, **the splitter** (widths in pixels, remembered per pane), **the combobox** (free text, the kit's only picks),
  **the hover card** and **the shortcuts list** (several sections; the kit's is one card with a platform switch).

Moving one of these to the kit means first making the kit's component do what the app's does, with the app's clock and
`Collapse`; it is a change to the kit, one component at a time.

## Consequences

* Superseded in ADR-0019: the line "No animation library", the light theme ("warm paper"), and "both themes" in
  the contrast rule (the 4.5:1 rule now applies to the one theme). The token rule, the one-accent rule and the
  selection, tab and "say a thing once" rules stand.
* Every screen changes shape (radii, control heights, shadows) in one step when `tokens.css` takes the kit's
  values, then component by component as the shared components move to the kit.
* The renderer bundle grows by the Radix primitives, `motion` and the icon set. Measured on the build at the time of this
  decision: JavaScript 313 kB to 427 kB gzipped (+114 kB), CSS 28.8 kB to 33.8 kB gzipped (+5 kB), against the build
  before the kit.
* Forgeloop cannot be installed by someone without read access to the kit's package.
  The kit's code is not under this repository's licence; `THIRD_PARTY.md` says so.
* `tests/renderer-kit-bridge.test.ts` keeps the bridge honest: every variable it reads exists in `tokens.css`
  and it holds no colour literals.
* Anything added to the kit for this app is covered by the kit's own stories and its style-signature check; the
  renderer relies on the kit's component behaviour (focus, keyboard, ARIA) and keeps its own tests for its own
  logic.
* Kit 0.7 renders its shared keyframes as `<style>` elements inside many components (the flow builder, tooltips,
  dialogs, menus). The Autopilot window therefore allows inline styles (`style-src 'self' 'unsafe-inline'`), as the
  assisted app already did. Scripts stay `'self'` only. The kit is used as it is rather than changed to avoid them.

## Alternatives considered

* **Keep the hand-written components.** No migration, but every improvement to a shared control is made twice or
  not at all.
* **Take the kit's colours as well.** One palette to maintain, but it replaces the accent rule of ADR-0019 and the
  warm graphite the screens were tuned to.
* **Keep both themes.** Needs a light palette in the kit and an audit of every kit component's fixed colours;
  deferred until there is a need beyond the setting itself.
* **Scale the interface with the window zoom factor instead of `rem`.** Moves the scale into the main process,
  costs a setting round trip and takes the browser's own zoom shortcuts out of the picture; `rem` in the kit needs
  no change in the app.
* **Vendor the kit's source into this repository.** Public and self-contained, but publishes code that is
  not under this licence.

## Addendum (2026-12-17): the kit is a public npm package

The kit is now published on npm as [`aifactory-ui`](https://www.npmjs.com/package/aifactory-ui) under the MIT licence
(it was `@nevespvasco/dark-ui-kit`, published privately). The renderer installs it from the registry with a pinned
version, so the `file:vendor/*.tgz` tarball and the `vendor/` directory it lived in are gone; imports and the
`@import 'aifactory-ui/source/<item>.css'` lines use the new name. Nothing else in this decision changes.
