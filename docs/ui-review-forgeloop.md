# The Forgeloop interface: review and redesign

Review date: 2026-12-23, version 0.41.0. Scope: the assisted app (`src/renderer`). The decision is [ADR-0177](adr/0177-nothing-hidden-one-purpose-per-screen.md).
Seven reviewers read every screen's code and looked at the app on mock data, listing each control, text and setting with a verdict.
This page keeps what they agreed on, what was decided where they did not, and the design that follows.

## 1. What was wrong

**Hidden things**

* The row menus of the sidebar (`opacity: 0` until hover) held every project and factory action.
* Archiving or deleting several factories needed Ctrl/Shift-click and then a right-click or Delete. Nothing on screen said so.
* A factory's budget, permissions and schedule were behind its ⋯ menu, in a drawer; "Safety settings" opened on Budget.
* `Field` hints and `Switch` descriptions (175 uses) were in tooltips, consequences included: the weak-keyring warning for tokens,
  "each copy costs like a run of its own", "steps without prices are not counted".
* The steps' drag grip, the edit and delete of a memory note, and the list of keyboard shortcuts were hover-only or palette-only.
* On the board, *Open run* was in a panel that disappears below 832px of board width.

**Too much at once**

* Settings had nine tabs, one of them with three tabs inside. Work had four unrelated jobs under one title.
* A run showed its steps three times (strip, timeline, list), its error three times and nine facts before the thing to decide.
* An open model step showed two text tabs, two menus and eight equal rows.
* Most cards carried a title, a description that repeats it, a label that repeats it again and a tooltip.

**The same thing twice, or under several names**

* tier / level / how demanding / strategy; needs approval / waiting for you / needs you; cancel run / stop run; iteration / pass / round.
* Three versions of the factory menu and three of the project menu, with different items and words.
* Two *Run* buttons on the Task tab with different rules, one of them greyed with the reason in a `title`.

**Errors found on the way**

| Problem | Where it was |
| --- | --- |
| The command an agent asks to run was cut to one line, and Enter allowed it | `runs/ToolRequestPanel.tsx` |
| Protective text on the approval card was cut with "…" | `runs/ApprovalPanel.tsx` |
| Editing a memory note and saving lost the change | `memory/MemoryPage.tsx` |
| Saving a template dropped its roles | `templates/templateDraft.ts` |
| Leaving a project with unsaved changes, or saving *Run app*, lost them without asking | `projects/ProjectWorkspace.tsx` |
| Import from the palette used whatever project was chosen last | `factories/newFactory.tsx` |
| Home could create a factory in another project than the one it was drafted for | `home/HomePage.tsx` |
| History's search ignored the project and archived filters | `history/HistoryPage.tsx` |
| A provider with no limit was drawn as "0% used" | `shell/AllowanceMeterBar.tsx` |
| The skill scanner's key was always "stored in your keychain" | `skills/ScannerSettings.tsx` |
| "Add step" offered steps the engine skips inside For each and Parallel | `factories/steps/StepList.tsx` |

## 2. Navigation

```
Forgeloop                                [collapse]
[ + New factory ]
[ Search                        Ctrl K ]
Home          describe a task, get a factory
Needs you (n) everything waiting for an answer, and follow-ups
Factories
Work          issues, pull requests and notes to start from
History       every run, as a list or a board
LIBRARY       Projects · Templates · Memory · Usage
FACTORIES     pinned, then by project (⋯ always visible)
Usage limits  one line, opens to the details
Finish setup  only while a check fails
Settings · Open Forgeloop Autopilot
```

* **Work was split.** *Needs you* is a page of its own with the badge. *Work* is only the inbox. The board is a view of *History*.
* The names **Work**, **History**, **General**, **Providers**, **Models**, **Integrations** and **Skills** stay: messages in `src/core` send people there.
* Old addresses redirect: `#/work/decisions` and `#/work/followups` → Needs you, `#/work/board` → History as a board,
  settings `context`, `new-factories` → Runs, `setup`, `about` → General.
* Page shortcuts keep their numbers (ADR-0082).

### A factory

`Task · Steps · Models · Skills · Settings`. Settings is a tab: **Limits**, **Permissions**, **Schedule**, **Advanced**. No drawer, no Back/Next footer.
The Task tab has the only *Run* button; other tabs have it in the header. What stops a run is a visible list with links.

### A project

`Factories · Files · Settings · Git`. Factories is first, with *New factory* as the primary action. Name, folder, where runs work, vault, templates and
the app to run are in Settings. A save bar appears only when something changed, and leaving asks first.

### Settings

A side list, six sections:

| Section | Holds |
| --- | --- |
| Providers | providers first; each with Connection, Models, Limits; then the daily limits for all |
| Models | presets, then levels |
| Integrations | one card each, one switch each; the local code quality server too |
| Skills | the list and *Import skills*; Advanced: size limit, deep scan |
| Runs | autonomy and pause, schedules on/off, what new factories start with, ignored files, memory limit |
| General | setup checklist, size, history kept, updates, for each item, editors, data and keys, shortcuts, start over |

## 3. Page patterns

1. **Header.** Title, at most one short sentence, actions in the ADR-0079 order, at most one primary.
2. **Setting.** Label, control, and one visible line only if it says what will happen or what the thing is. `info` (a tooltip) is for background nobody
   needs in order to decide. A consequence is never in a tooltip.
3. **More options.** One visible, named disclosure (`components/MoreOptions.tsx`) for advanced settings. Closed, it lists what differs from the default;
   it opens itself when something inside needs fixing.
4. **Row.** Title first and never pushed out; two facts at most; actions visible; rare ones in a visible ⋯.
5. **Selecting several.** A *Select* button puts checkboxes on the rows and a bar with the actions. Modifier-clicks stay as an extra.
6. **Empty.** One sentence on what goes here and the button that puts something in it.
7. **Counts on tabs** are neutral, except what needs you.
8. **One waiting thing, one place on top.** A run that waits shows the question first, before its facts and steps.
9. **Lists that fit.** Two-line rows instead of columns that are cut.

## 4. Words

| Use | Not |
| --- | --- |
| Needs you | awaiting approval, waiting for you, decisions |
| Stop run / Stopped | cancel run / cancelled |
| Continue from *step* | resume |
| Run again | re-run |
| Round | iteration, pass |
| Level | tier, how demanding |
| Models (tab), preset | model strategy |
| Note | memory entry |
| Instructions | prompt (as a label) |
| Limit | budget, allowance |
| Usage limits | allowance |
| Separate copy (worktree) | worktree alone |
| Add project, New factory | their variants ("here", "start a new", "add a project folder") |
| On / Off | enabled / disabled / available |

## 5. What was taken away, and why

* **Settings → New factories: "Where a run works" and "Files the model sees".** Every way of creating a factory drops them on purpose
  (`core/factory-catalog.ts`: "the project decides"). A stored value stays in the file.
* **Autonomy: "Where runs work" and "Most loop iterations".** Nothing in `src/core` reads them when a run works; the project and the loop step decide. The first even
  silenced a warning about files written straight into the folder. The fields stay in the schema.
* **The risk pill on approvals.** It was a constant per kind of step, not an assessment.
* **"N model calls per run".** The number was wrong for loops, for-each and code quality.
* Lines that repeat a label, "Everything is saved as you type", keyboard hints inside empty states.

## 6. Left alone, on purpose

* The two ask-first lists (command access and autonomy) are policy, not interface.
* A run keeps two addresses (its factory's Task tab, and History); both show the same console and the same ⋯ menu.
* `src/core` texts, the native menu, contracts and stored shapes.
