# ADR-0019: Renderer visual system: neutral surfaces, one signal colour, a fixed type scale

* Status: Accepted
* Date: 2026-12-03

## Context

The renderer had grown screen by screen. Its CSS used 17 different font sizes and 5 weights, padding and widths
were set by hand on each page, and colour was used for decoration as well as meaning: provider chips, step-kind
badges, template buttons and selected rows were all tinted with the accent, so nothing stood out. A few
patterns repeated the same fact twice (a green check *and* the word "Succeeded" on every step; the same
`Provider · model` on every row of a run). Waiting for approval, the one state that needs the user, was drawn
in the same yellow as an ordinary warning.

## Decision

* **Tokens are the only source of visual values.** `styles/tokens.css` defines colour, a 7-step type scale
  (`--text-2xs` … `--text-xl`), a 4px spacing scale (`--space-*`), control heights (`--control`,
  `--control-sm`), radii, shadows, motion and `--content-width`. Feature CSS uses these and adds no raw sizes.
* **Neutrals carry the layout; colour carries meaning.** Surfaces are warm graphite (dark) or warm paper (light).
  The accent is a single signal orange and is spent only on things the user can act on or must look at:
  primary buttons, focus rings, the active tab and nav marker, links, switches that are on, and anything
  *waiting for you* (approval gates, the "Needs you" column, the Work badge). Status keeps green / yellow / red /
  blue for succeeded / warning / failed / running.
* **One selection language.** A selected row is a neutral fill plus a 2px accent edge (inbox, history, search
  hits). Hovers never tint with the accent.
* **Say a thing once.** Success is the expected outcome and is shown by its icon alone; other step states keep
  their text. A run's model is shown in the run header and only repeated on rows that used a different one.
  Status inside lists is icon + coloured text, not a filled lozenge.
* **Secondary actions appear when you need them.** Card actions (pin, menu) show on hover or focus, and always
  on touch screens.
* **Text-only tab bars.** Tabs carry labels and an optional count, no icons.
* All text and status colours meet WCAG AA (4.5:1) on both page and surface backgrounds in both themes.

## Consequences

* New UI picks sizes and colours from the tokens; a raw `font-size` or hex value in feature CSS is a review
  smell. The accent must not be used for decoration (badges, chips, icons that are not actionable).
* Changing the brand colour or density is a token edit, not a sweep through feature CSS.
* `badge--accent` now renders as an outlined neutral badge; use it for emphasis, not for state.
* The Work link in the sidebar carries the "awaiting approval" count and opens the board when it is non-zero.

## Alternatives considered

* **Keep the periwinkle accent.** It was neutral with respect to status colours, but it was used everywhere,
  so it no longer signalled anything; the problem was the amount of colour, not the hue.
* **Monochrome primary buttons (text-coloured fill).** Calm, but it removed the one cue that says "this is the
  next step" on screens with several buttons.
* **Bundled web fonts.** Would add weight and a licence to track for a small gain; the system stack with Inter
  preferred when installed is kept.

## Motion (addendum)

* Durations and curves come from `tokens.css` (`--dur-instant`, `--dur-fast`, `--dur-base`, `--dur-slow`, `--dur-slower`, `--ease`, `--ease-out`, `--ease-exit`); a raw value in feature CSS is a review smell. Exits are shorter than enters.
* No animation library: CSS, the Web Animations API and the existing FLIP helper cover it, and the CSP forbids `eval`.
* Reduced motion is a mode: keyframes are cut and transforms stop, while colour and opacity feedback stays as a short fade.
* Something waiting for the user may pulse twice and then stays still. Loops are for work in progress only (spinner, shimmer), never for decoration, and the streaming cursor is neutral.
* Live timers read one shared clock (`lib/clock.ts`); model output is never animated per token.
* Small feedback is one-shot and tokenised: a status icon pops in when it changes and a succeeded check draws itself; a copy button pops to a green check; a chevron turns instead of swapping; grids of cards and empty states arrive in a short stagger (the first dozen only); a step added to the editor rises into place. An empty state's heading may reveal word by word and sit on a faint drifting grid; both stay neutral and still under reduced motion. None of this runs on model output.

## The kit covers the small pieces too (addendum)

* A feature builds a screen from `components/`, not from its own classes. The same role has one component: `Card`/`CardHeader`, `ListRow`, `Toolbar` with `ResultCount`, `MetaRow` (the `a · b · c` line), `KeyValue`, `DataTable`, `CodeBlock`, `Meter`, `Checkbox`, `Disclosure`, `StatusLabel`/`StatusDot`/`KindBadge`, `CountBadge`, `RelativeTime`/`Duration`, `SectionHeading` (section, sub or overline) and `Button variant="link"`. Reach for these before adding a class.
* Kit CSS lives in `styles/components.css`; a kit component never imports from a feature, and a feature never borrows another feature's class.
* Spacing, weights and the pill radius are tokens (`--space-*`, `--weight-*`, `--radius-pill`); a raw value in feature CSS is a review smell.
* A screen that can load or fail has a state for each: a skeleton while loading, an empty state, and an error with retry. When a refresh fails the data stays and a warning shows.
* Known gaps, kept local on purpose: a radio card group, a slider, a callout, a stat tile and a range bar.
