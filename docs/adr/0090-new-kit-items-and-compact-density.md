# ADR-0090: Pieces the kit lacked become new kit items; the app runs one density step tighter

* Status: Accepted
* Date: 2026-12-11

## Context

ADR-0088 and ADR-0089 moved pages and run views onto the kit, but several pieces were still drawn in the app because
the kit had no equivalent: the notice boxes (`callout`), the animated open/close region, the search box, the run's stage
strip, the step timeline with its nested loops and groups, the line diff, the limit bars, the "i" help, the copy button,
the free-text field with suggestions and the key field with its show/hide toggle. The run view in particular was too
large: cards, rows, buttons and text were all a size up from what a run needs to show at once.

ADR-0086 kept the kit untouched from this app. The owner then asked for the opposite for these pieces: build them as new
kit items so the app has no hand-drawn UI left where a kit item can do the job.

## Decision

- **New, additive kit items (kit 0.5.x):** `Callout`, `Collapse` and `Disclosure`, `Meter`, `SearchField`, `StageStrip`,
  `DiffView` (with expandable folds), `RunTimeline` (nested steps, a body built on first open, a summary and a footer),
  `InfoTip`, `CopyButton`, `SuggestInput` and `SecretField`. Each has stories, `labels` for its text, controllable state
  where it has any, and a root that takes `className` and HTML attributes. Existing kit items were not changed to fit this
  app.
- **The app uses them directly.** The hand `Collapse`, `SearchInput`, `Combobox`, `SecretInput`, `InfoTip`, `StageStrip`'s
  cards, `StepItem`, the diff markup, the budget/allowance/spend bars and every `callout` box are gone, with their CSS.
  What stays is adapter code: `features/runs/StageStrip.tsx` and `RunSteps.tsx` turn a run into the kit's data, `kit/meter.ts`
  turns a ratio into a meter's props, and `CopyButton` adds the app's error toast.
- **Compact density.** The type scale is one step smaller (body 13 px, secondary 12 px, meta 11 px, titles 14 to 20 px),
  controls are 28 px (24 px for small), tabs 32 px, page padding 24 px. It is set in `tokens.css` and `kit-bridge.css`
  (`.btn--md`, `.btn--sm`, `.btn--icon-*`), not by the interface scale setting, which still multiplies everything.

## Consequences

- The kit is now a larger dependency of this app: a `file:` tarball (0.5.4, 0.6.0 since [ADR-0091](0091-kit-screen-bodies.md)) built from the kit's `forgeloop-components`
  branch. Publishing it to a registry is still undecided; until then a fresh clone cannot install.
- The stage cards in the run view keep their accessible names (`Title, Kind: Status. Uses model. Show in the step list.`);
  the end-to-end test finds them by the strip's label.
- Dropped on purpose: the old collapse unmounted closed content and let focus rings overflow it; the kit's keeps it
  mounted but inert (steps build their body on first open). The diff fold, the timeline's per-step flash and the stage
  strip auto-scroll are kept.
- Still hand-built, because the kit has no matching item: the Markdown renderer, the flow drawing and the step list with
  drag-to-reorder, the project and file trees, the splitter between two panes, the optional-limit number field with its
  validation, the filter list, and the dialog and form-field adapters that sit over kit parts.
