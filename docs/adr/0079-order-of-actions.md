# ADR-0079: The order of actions: one rule for button rows, title bars and menus

* Status: Accepted
* Date: 2026-12-09

## Context

Buttons and menu items were added screen by screen. The same kind of action landed in different places and looked different:
a condition panel put its primary button on the left while every other gate put it on the right; "Stop run" sat next to
Approve in two panels and on the far left in a third; Cancel was ghost in three dialogs and secondary in the rest; Delete was
red in some places and grey in others; the factory and project menus listed different items, in a different order, on the
card, in the workspace and in the sidebar.

## Decision

**A. Rows of buttons** (dialog footers, approval panels, editor footers, bulk bars). They are right-aligned. Left to right:

1. Destructive or run-ending (Delete…, Remove, Stop run, Discard): `danger`, far left, then a `spacer`.
2. Tertiary (Back, Preview, Refresh): `ghost`.
3. Dismiss: `secondary`, labelled **Cancel**. **Close** only when the dialog does nothing, **Done** when its changes were already saved.
4. Alternates (Try again, Always allow, Save as new…): `secondary`.
5. Primary: at most one per row, far right.

**B. Title bars** (PageHeader actions, factory and project workspace): tools, then secondary actions, then the primary, then
Pin, then the ⋯ menu, always last. One primary at a time.

**C. Inline groups** (onboarding card, empty states, a step inside a card) read left to right, so the primary comes first.
A form may keep its own inline primary (the questions panel's *Send answers*) next to a footer primary.

**D. Menus**, with a divider between the groups that are present: open or go to; create here; edit, rename, pin; duplicate,
copy to project; save as template, export; version history, clean up runs; *divider* archive, restore; *divider* **Delete…**
(`danger`, always last, alone after its divider). The same object gets the same items wherever its menu appears; a place leaves
out only what cannot work there.

**E. Destructive styling.** Anything that deletes, removes, clears or resets saved state is `danger`, icon buttons included. If
it cannot be undone it confirms first and its label ends in "…".

Rows use the existing `.spacer` utility; there is no new component.

## Consequences

The primary action is always where the eye lands last, and the dangerous one is never next to it. Reviewers have one page to
check a new screen against. Nothing is enforced by the compiler; the rule is checked in review and by walking the screens in
`npm run dev:ui`.

## Alternatives considered

* **Destructive button next to the primary** (as the approval panel did): quicker to reach, easier to hit by mistake.
* **A shared `ActionRow` component**: it would enforce the order, but the rows differ too much (confirm hosts, menus, inline
  forms) for one component without a pile of props.
