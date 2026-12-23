# 0177. Nothing hidden, and one purpose per screen

Status: accepted. Amends ADR-0019 (actions on hover), ADR-0044 (bulk actions by modifier-click only), ADR-0082 and ADR-0087 (what Home shows),
ADR-0084 (where follow-ups are listed), ADR-0088, ADR-0089 and ADR-0091 (Work's tabs, the board, the run's stage strip, and the kit's shell, which ADR-0091 had
turned down), ADR-0092 (settings behind ⋯) and ADR-0069 (the card of usage limits in the sidebar). ADR-0079 and ADR-0111 stand.

## Context
A review of every screen, control and text ([ui-review-forgeloop.md](../ui-review-forgeloop.md)) found the same causes again and again: actions that only appear
on hover or by a key, settings in a drawer behind a menu, the same setting or list in several places, texts that repeat their label while
consequences sat in a tooltip, and one page (Work) that did four jobs.

## Decision
* **Nothing is hidden.** No action or setting is reachable only by hovering, by a key, or in the palette. A visible ⋯ may hold rare actions.
  Rare settings sit behind one named line, `components/MoreOptions.tsx`, that says what differs from the default inside it.
* **One purpose and one primary button per screen**, and one place for each setting.
  * *Needs you* is a page: what waits for an answer, answered in place, then follow-ups. *Work* is only the list of items to start from.
    The board is a view of *History*.
  * A factory has five tabs, `Task · Steps · Models · Skills · Settings`. Limits, permissions, schedule and advanced are on the last one. There is no drawer and no Back/Next footer.
  * A project has `Factories · Files · Settings · Git`.
  * Settings has six sections: Providers, Models, Integrations, Skills, Runs, General.
  * Home asks what a factory should do. What needs the person is above it only when there is something, the last runs below.
* **The same thing has the same menu.** `useFactoryMenu` and `projectMenuItems` build the ⋯ of a factory and a project wherever it is shown.
* **Help is visible or absent.** `Field.hint` and `Switch.description` are always on screen: one line, only when it says what will happen or what
  a thing is. `info` (a tooltip) is for background nobody needs in order to decide. A consequence, a warning or the text of what will run is never in a tooltip and never cut.
* **Unsaved text is never lost in silence.** A page that is saved with a button asks before it is left.
* **The accent on a count** means it asks something of the person. Other counts are neutral.
* Addresses that moved redirect in `lib/router.ts`. The names `src/core` sends people to (Work, History, and the names of the settings sections) do not change.

### The window
* **The frame is the kit's.** `features/shell/AppFrame.tsx` is the kit's `AppShell` with the `fluid` option, so a page uses the whole window. ADR-0091 kept the app's
  own shell because the swap changed every page for one list; every page was being laid out again anyway, so that reason is gone.
* **A page is one header row and panes.** `components/PageHeader.tsx` holds the title, a count, tabs or filters and one primary button.
  `components/SplitView.tsx` (the kit's `Resizable`) puts a list on the left and what is selected in it on the right; each pane fills the height and
  scrolls on its own, and a narrow window shows one at a time with *Back*. No page has a maximum width. Only running text and single fields keep a readable line.
* **Lists are flat rows** (`components/Rows.tsx`). A border is for an object: a composer, code, a chart, a question that waits.
* **The sidebar only goes to places.** The tree of projects is gone from it: *Factories* and *Projects* list the same things with their ⋯ menus and a
  *Select* button, and hold *Archived*. Pinned factories (or the last ones changed) stay in the sidebar.
* **Usage limits.** The sidebar shows the figure closest to its limit at the end of the *Usage* row, in the warning colour when it is close or used up.
  The whole list, with reset times, is on the *Usage* page.
* **The kit's whole screens are still not mounted** (ADR-0091), looked at again for this change. The inbox board brings its own toolbar and a panel with
  *Approve* and *Reject* that shows neither the command nor what an answer does, so the board is now plain columns of the app's own runs. The run screen
  plays a script on its own clock and has no loops, parallel steps or questions. The usage and home screens have fixed figures and menus this app has
  no data for. Their layout is what the pages follow; the parts come from the kit where one takes real data.
* **One movement between pages.** A new page slides in a little from the side it lies on in the sidebar, and fades in (`lib/pageEnter.ts`). Cards and
  empty states no longer arrive one by one on top of it (ADR-0019, motion addendum). Reduced motion gets the fade only.
* Choosing another row never drops typed text: the panel stays in the page, or the app asks first.

## Consequences
* More is on screen at once in the places where a person decides, less everywhere else.
* Controls that no run reads are gone from the interface: "Where a run works" and "Files the model sees" for new factories, "Where runs work"
  and "Most loop iterations" in autonomy. Their stored values and the schema do not change.
* Selecting several items has a *Select* button; modifier-clicks remain as a faster way.
* The kit still shows some of its own controls on hover (a plan's grip and remove button); the app overrides that where it uses them.
