# Forgeloop Autopilot: interface review and design

December 2026. Seven read-only reviews (frame, Work, task page, projects, settings, usage, `aifactory-ui`) went through every component,
action, text and option of `src/editions/autopilot/renderer`, in the code and in the running app on mock data. This page keeps what they found,
the design that follows from it and what must not be lost. The decision itself is [ADR-0178](adr/0178-the-autopilot-interface-has-one-place-for-each-thing.md).

"Seen" means reproduced in the mock app; "code" means read in the source.

## 1. What was wrong

### Things a person could not do or could not see

| Problem | Where |
|---|---|
| *Resume* and *Open task* on the Work board could never be pressed: they sat in an expansion the app never opened (seen) | Work |
| The sentence that says what to do was cut after two lines, with no way to read the rest (seen) | Work, task page |
| *Stop* existed only inside the drawing of the run; it scrolled away and did not say what it does (seen) | Task page |
| A pull request waiting for a person had no button, only a small `#212` (seen) | Task page |
| A task the app will never merge by itself (`needsPerson`) was not shown as such (code) | Work, task page |
| A collapsed sidebar could not be opened again (seen) | Frame |
| *Set up* seemed to do nothing: the setup opened below the fold (seen) | Projects |
| None of the "before you switch it on" lines could be pressed (seen) | Projects |
| An added provider could not be edited, though the computer check asks for exactly that (code) | Settings |

### Things that said something false

| Problem | Where |
|---|---|
| A failed connection test was shown in green (seen) | Settings |
| *Connect* switched an integration on with no key, and the card then said "Connected" (seen) | Settings |
| A command line tool nobody had checked was "Ready" (seen) | Settings |
| "Nothing is missing" while the switch would still be refused (code) | Projects |
| Waits that need nobody (a prerequisite, another branch, the last check of a solo project) were under "Needs you" (seen) | Work |
| The sidebar counted 2 where the board had 5 (seen) | Frame |
| Everything cost $0.00 for providers on a subscription, with no word on why (seen) | Usage |
| An unknown or blocked allowance window read "0%" (seen) | Usage |
| Cards said "Merge into develop" and "a person approves" whatever the project was set to (code) | Task page |

### Things that lost work or did harm quietly

| Problem | Where |
|---|---|
| *Remove project* deleted at once, with no question (seen) | Projects |
| Leaving a project's setup dropped unsaved changes without a word (seen) | Projects |
| Saving one environment value, or creating the branch, reloaded the form over everything typed (seen) | Projects |
| The autonomy switch saved every pending edit, and could refuse to switch off (seen) | Projects |
| Creating the integration branch also pushes it to GitHub; the screen did not say so (code) | Projects |
| Notion's board id could be lost: a second *Save* did nothing (seen) | Settings |
| The model typed in a provider row was only used for the test, never saved (seen) | Settings |
| Tokens and vaults were removed in one press (code) | Settings |

### Too much of the same

One state was said up to seven times on a task page. The same numbers appeared three or four times on Usage. Projects opened with a
1170 px drawing of how a task runs. "Setup" named two different things. Stop, pause and paused meant the same in one place and different things
in another.

## 2. Principles

1. One purpose and one obvious primary action per screen.
2. Nothing is reachable only by hover, a shortcut or the command menu. Rare actions sit in a ⋯ button that is always visible.
3. No text that repeats a label. One line of context where a person would not know what a thing is or what will happen.
4. One word per thing (section 5).
5. Few choices up front. One place per setting.
6. An empty state says what to do and has the button.
7. Kit components first; tokens only; the accent only for what can be acted on.
8. Keyboard, names for screen readers, and loading, empty and error states everywhere. Nothing is clipped at 700 px (the window's minimum is 960 px).

## 3. Navigation

```
Header row (every screen, every width): what the page is for · N need you · the other app · Pause / Resume autonomy
Sidebar: Search · Work · Projects · Usage · Settings

Work ──────── task ── reason · diagram · Details · Cost
Projects ──── project ── Tasks · Branches and merge · Environment · Limits · Advanced
Usage
Settings ──── Providers · Integrations · General
```

A task and a project open next to their list, and as a page of their own in a narrow window. A line that says "Settings → Integrations → GitHub" is a button that goes there.
Leaving a project with unsaved changes asks first, whatever the way out.

## 4. Screens

**Frame.** *Pause autonomy* sits in the header row of every page, so it does not depend on the sidebar. While paused, a band says that nothing starts, is fixed
or merges, and that runs under way finish. Actions that need autonomy are disabled and say so.

**Work.** *Which task needs me?* One list for every project, in four groups: Needs you, Working, Waiting, Done. A row has the title, project, state, the
reason; pressing it opens the task next to the list, whole reason and actions first. One function (`groupOf`) decides the group for
the list and every count; a reason it does not know goes to Needs you. A project filter appears with a second project. Until a project works by itself, the screen shows *Get started*: provider, GitHub, task tool, project, setup, switch on, each with its button.

**Task page.** *What is happening and what do I do?* The state, the whole reason and its action come first. *Stop* is always in the header and asks,
saying what it does. The diagram of the whole task comes right after the reason; its
timeline, tokens and events unfold under it. Details has what was checked and tried, the message box, the size and the heads-ups; cost and model
context are under Cost. A project draws the way of its tasks from its own settings.

**Projects.** *Which projects run by themselves?* A list, one primary action (*Add a project*). A project's page has the autonomy switch, one list
of what is left (each line goes to its place), five tabs and a save bar that says when there is something to save. The switch never saves the form.
*Remove project…* asks, and says what goes and what stays.

| Tab | Holds |
|---|---|
| Tasks | source, ready states, the state written at each point, where new tasks go |
| Branches and merge | integration and production branches, who approves, trial, reviewers, how production is followed |
| Environment | environment files, own values, the command that starts the app, test scripts, commands found |
| Limits | tasks at once, helpers per task, allowance kept back, fix attempts, usage heads-ups |
| Advanced | how work is checked, retry after a failed run, skills, experiments, how a task runs |

**Usage.** *Am I near a limit, and where did it go?* Limits first, then one line of totals with the trend, then projects (day by day in a
named fold), the costliest tasks, and how the work went. Tokens stand in when nothing has a price, and the screen says why.

**Settings.** Providers (one row shape: state, key, model, test; ⋯ for the rest), Integrations (plain rows with a state and *Set up*; opening one never
switches it on; code quality is one of them), General (size, computer check, updates, data folder, erase).

`requireEvidence`, `gateRules` and `prodKeyExceptions` keep having no control: they loosen or tighten safety rules and no message sends a person to them.

## 5. Words

| Word | Means |
|---|---|
| Autonomy: pause, resume | The whole app. "Pause" is used for nothing else |
| Stop, stopped, resume | One task |
| Needs you | Only a person can move it |
| Waiting | It moves by itself later |
| Checks | What runs on the pull request in GitHub, and the project's own commands |
| Integration branch, production branches | As in `CONTEXT.md` |
| Provider, Integration, Environment | Kept as they are: messages from the services name these places |

## 6. What must not be lost

Checked again at the end, by meaning where a text was shortened.

- [x] Pause and resume autonomy on every screen, at every width.
- [x] Every `row.reason` in full, as plain text (it is hostile input: never Markdown, never a link).
- [x] Merging without an approval: what the app checks instead, that GitHub does not let you approve your own pull request, and that a review rule on the integration branch must be off.
- [x] With approval: a person approves the latest commit; you cannot approve your own.
- [x] The app never changes, pushes to or merges into a production branch, and only reads production.
- [x] Trial says what it would merge and merges nothing.
- [x] Environment: names are read, never values; what looks like production is not copied; own values are kept in the keychain and not shown again; what is missing.
- [x] The app's command runs without a shell, on this computer only; arguments after a listed test script are not checked.
- [x] In a vault only the status line changes; new notes have no status and no assignee.
- [x] Fix attempts and a second failure block the task; heads-ups never stop anything.
- [x] Without TypeSafe every task counts as large and a review comment blocks the merge.
- [x] GitHub: permissions the token needs, that the CLI login reaches every repository, that following checks is required.
- [x] Nothing is sent until an integration is on. The code quality server runs only after a press, downloads about 1 GB, and nothing leaves the computer.
- [x] The keyring warning, also where a key is typed.
- [x] Removing a key, a provider, a vault or a project, and erasing everything, say what stops working and what stays.
- [x] A note to a task cannot skip a check. A bigger size costs more. The two "stopped early" explanations.
- [x] Every `api.*` method called before is still called, or its absence is explained in ADR-0178.
