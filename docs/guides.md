# Forgeloop guides

Short, task-focused guides. New here? Start with the [Quick start](../README.md#-quick-start) in the README.

**Contents**

* [Pick a model for each step](#pick-a-model-for-each-step)
* [Command steps and trust](#command-steps-and-trust)
* [Run tests on a browser or device](#run-tests-on-a-browser-or-device)
* [Apply proposed files](#apply-proposed-files)
* [Claude CLI: edits and commands](#claude-cli-edits-and-commands)
* [Open a pull request from a factory](#open-a-pull-request-from-a-factory)
* [Project context](#project-context)
* [Templates](#templates)
* [Archive and clean up](#archive-and-clean-up)
* [Skills](#skills)
* [Costs and budgets](#costs-and-budgets)
* [Schedules](#schedules)
* [Choose the next step with a route](#choose-the-next-step-with-a-route)
* [Workflows in the project](#workflows-in-the-project)
* [Obsidian](#obsidian)
* [GitHub and Notion](#github-and-notion)
* [Pull request checks, fixes and descriptions](#pull-request-checks-fixes-and-descriptions)

---

## Pick a model for each step

Use a strong model to plan and review, a balanced one to write code, and a fast one for docs.

**Where to set it**

| Place | What it does |
| --- | --- |
| **Settings → Models → Levels** | How demanding a step is. Rename the three built-in levels (most capable, balanced, fast and cheap) or add your own, for example "Deep reasoning". Deleting one of yours removes its models from every preset and provider table; steps still on it run as Automatic. |
| **Settings → Models → Presets** | Make and edit presets. A preset says how demanding each kind of step is and which provider and model each level uses, and each level can use a different provider, so one preset can mix every provider you have connected. Economy, Balanced and Quality are built in: their levels are fixed, but *Edit models…* chooses their providers and models (*Reset* undoes it). |
| **Settings → Models → Default model per level** | For each provider, the model each level uses when a preset names that provider but no model, or when that provider is the factory's or the app's. *Use suggested* fills the three built-in levels from the provider's models. |
| **Deleting a provider** | The confirmation lists the presets and factories that use it. They keep naming it, marked as deleted, and a run or a preset save asks you to choose another provider first. |
| **Models tab** | Pick a preset (or *One model for every step*) for this factory. The factory follows it: change the preset in Settings and every factory on it changes. *Customize…* saves a new preset from the factory's current setup and switches to it. *What each step will use* shows which provider · model each step gets, and why. |

Editing a preset changes the factories on it for their next run. Factories whose steps were given a tier by hand show as
*Custom* and keep those tiers. Levels you made stay on this machine: an export, a committed flow file or a saved template
leaves them out, and those steps go back to Automatic.

**Which setting wins** (most specific first)

1. The step's own provider or model (Steps tab)
2. The provider you chose when starting the run
3. The model the factory's preset names for the step's level
4. The factory's provider, then the app default, then the first ready provider
5. That provider's default model for the level (Settings → Models), else a model that suits the level, else the provider's default

A choice whose provider was deleted or disabled is skipped, and the run says so.

Every run records the provider, model and reason for each step (hover the model on a step, or open the audit trail).
Resume and re-run use the same models, even if Settings changed since.

**Resume** keeps the steps that finished and goes on where the run stopped, and the button says where ("Continue from verify, round 5"). A loop that ran out of rounds goes on at the next round and gets its full number of rounds again; you can resume as often as you like. In Autopilot, Resume on a blocked task does the same in the task's worktree. **Re-run** starts over from the first step.

---

## Command steps and trust

A command step runs **exactly the text you wrote**:

* with `/bin/sh -c`, inside the project folder;
* with a minimal environment (no API keys or other app secrets);
* never templated, so model output cannot change it.

The run **pauses and shows the command** for your approval, unless the factory has **Trust commands** on.
Imported factories always start untrusted, with their schedule off.

> [!WARNING]
> Commands are not sandboxed beyond this. They can do anything your user can, so read them before approving.

---

## Run your app on an Android emulator or iOS simulator

A **Device** step starts an emulator or simulator and does the usual things you would do on it: install your app, launch
it, open a link, run your UI tests, take a screenshot. You switch on what you want; there are no commands to write.

1. **Add step → Device.**
2. Choose **Android** or **iOS**, then pick a device from the list. The list shows the emulators and simulators already on
   this computer, and whether each is running. (Create them in Android Studio's Device Manager or in Xcode under
   *Window → Devices and Simulators*; Forgeloop does not create them.)
3. Under **What should it do?** switch on the actions you want. **Every one is off until you switch it on**, and a step
   with none just gets the device ready for the steps after it.

| Action | What you fill in | What it does |
| --- | --- | --- |
| **Install an app** | The `.apk` (Android) or `.app` folder (iOS), as a path inside the project. *Uninstall first* and *Start with no saved data* are optional. | `adb install -r -t` / `simctl install`. An earlier step (a command running `./gradlew assembleDebug`) can build the file first. |
| **Launch the app** | The package name (Android) or bundle id (iOS). On Android a screen (activity) is optional. | Starts the app. |
| **Open a link** | A web link or a deep link such as `myapp://home`. | Opens it on the device. |
| **Run UI tests** | Android: the Gradle module (`app`) and task (`connectedDebugAndroidTest`). iOS: the `.xcworkspace` or `.xcodeproj`, the scheme and optionally a test plan. | `./gradlew :app:connectedDebugAndroidTest` or `xcodebuild test`, pointed at this device only. Turn on *Failing tests do not stop the run* for a test → fix loop. |
| **Take a screenshot** | How long to wait first (3 seconds when you switch it on, 0 for right away). | Waits, so a just-launched app is past its splash screen, then saves a picture with the run, also when something failed. You see it in the run view. |

The actions always run in this order: uninstall, install, clear data, launch, open the link, run tests, screenshot.
If one fails, the rest are skipped, except the screenshot.

**Show the emulator window** (Android) is off by default: it runs in the background and still takes screenshots.
**Keep it for the rest of the run** (on by default) lets later steps and loops reuse the device instead of starting it
again. A later Device step, or a command step, that picks the same emulator or simulator gets the one that is already up.
Under **Advanced** you can change the start-up time limit and ask for a cold boot.

### What you need

* **Android:** Android Studio (or the SDK command-line tools with the emulator) and an Android Virtual Device. Set
  `ANDROID_HOME` if the SDK is not in the default folder. Tests need a Gradle wrapper (`gradlew`) in the project's root folder.
* **iOS:** a Mac with Xcode, an iOS simulator runtime and a simulator. Build the app into the project folder (for example
  `xcodebuild … -derivedDataPath build`) so the `.app` can be installed.
* A project folder is needed for installs and tests (set on the project). **Settings → General** shows what this computer has.

The step stores the device's *name* (not an id), so a flow file saved into the project works on a teammate's computer, which
picks its own emulator or simulator with that name.

### Safety

* A Device step **asks before it runs**, unless the factory trusts commands, because it installs and runs your project's
  code. The approval lists what it will do in plain words. Imported factories never trust commands, so an imported Device
  step always asks.
* Nothing you type becomes shell text on this computer. Each action is a fixed program (`adb`, `xcrun`, Gradle) with your
  values as separate arguments, and values are checked before the approval (nothing can start with `-`, links have no
  spaces or quotes, files must be inside the project and end in `.apk`, `.app`, `.xcworkspace` or `.xcodeproj`).
* The device is started **only after you approve**, and only after Forgeloop found the app and test files, so a missing build
  does not cost a start. Forgeloop only stops devices it started.
* The run records each action (`device.action`) and the screenshots stay in the run's folder; deleting the run deletes them.

Details: [ADR-0036](adr/0036-device-steps-for-emulators-and-simulators.md).

---

## Run tests on a browser or device

A command step can name a **device target**: the device its command runs against. Forgeloop gets the device ready, runs
your command, and cleans up afterwards. The command text stays exactly what you wrote and approved.

> [!TIP]
> For Android and iOS, a [Device step](#run-your-app-on-an-android-emulator-or-ios-simulator) installs, launches, tests and
> takes screenshots without any commands. Use a command step with a target for browsers or your own tooling.

In the step editor, **Run on** lets you pick the browser, emulator or simulator. The workflow-file form below is the same
data, for teams that edit flow files by hand.

### Targets

| Target | Options | Notes |
| --- | --- | --- |
| `browser` | `browser`: `chromium` (default), `firefox` or `webkit` · `headless`: `true` (default) or `false` | Your project's own test runner starts the browser. |
| `android` | `avd`: the emulator name (`emulator -list-avds`) · `headless`: `true` (default) or `false` · `coldBoot` | Linux and macOS. Needs the Android SDK emulator and `adb` (Android Studio); set `ANDROID_HOME` if the SDK is not in the default folder. An emulator that is already running is used as it is and left running. The command gets `ANDROID_SERIAL`. |
| `ios` | `device`: a simulator name or UDID (`xcrun simctl list devices`) · `runtime` (optional, e.g. `18.2`) | macOS only. Needs Xcode and an iOS simulator runtime. Without `runtime`, a name that exists under several runtimes gets the booted one, else the newest. Boots without opening the Simulator app; a simulator that is already booted is used as it is and left running. The command gets `SIMULATOR_UDID` (for example `xcodebuild test -destination "id=$SIMULATOR_UDID"`). |

Every target also takes:

* `keep` (emulators and simulators): `run` (default) keeps the device for the rest of the run, so a test → fix loop
  boots it once. `step` releases it right after the step. Browsers are started fresh by your test runner every time.
* `bootTimeoutSec`: how long the device may take to get ready (default 240). The command's own timeout starts after that.

### Add a target in a workflow file

1. Save the factory into the project (the factory's ⚙ *Factory settings* → **Save into project**). This writes `.factory/flows/<name>.flow.json`.
2. Add a `target` to the command step:

   ```json
   {
     "id": "e2e",
     "title": "Browser tests",
     "kind": "command",
     "command": "npm run test:e2e",
     "timeoutSec": 600,
     "target": { "kind": "browser", "browser": "firefox", "headless": true }
   }
   ```

3. **Import from project folder…** and pick the file. As with any import, commands start untrusted.

### What your command gets

| Variable | Value |
| --- | --- |
| `FORGELOOP_BROWSER` | `chromium`, `firefox` or `webkit` |
| `FORGELOOP_HEADLESS` | `1` or `0` |
| `PLAYWRIGHT_BROWSERS_PATH` | Passed on if you set it |
| `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY` | For a headed browser, when this session has a screen |

Read `FORGELOOP_BROWSER` and `FORGELOOP_HEADLESS` in your test config (or in the command) to pick the browser.

**Headed browsers** open on your screen. On Linux without a screen, Forgeloop starts the command on a virtual display
with `xvfb-run`. Without either, the step fails and says what to install (for example `sudo apt install xvfb`).
**Settings → General** shows a *Browser tests* row with what works on this machine.

### Safety

* The device is prepared **only after you approve** the step. A rejected step starts nothing.
* A device that fails to start fails the step, even with *Allow non-zero exit* on.
* Only one step or run uses an emulator or simulator at a time. Others wait, and you can cancel them while they wait.
* A target can only add the variables listed above (plus device tool folders), never your secrets.
* Forgeloop only shuts down devices it started. One that was already running is left running.
* The run's audit trail records which device was used and whether it was shut down.

Details: [ADR-0035](adr/0035-device-targets-for-command-steps.md).

---

## Apply proposed files

1. Ask the model to fence each file with its path: ` ```ts file=src/x.ts `. Shipped templates already do this.
2. The Run view shows **Apply to project**.
3. Confirm each create or overwrite (you see a real diff first).

What is written always comes from the stored run, never from what the screen sends back.

The Claude CLI can also edit files itself: see [Claude CLI: edits and commands](#claude-cli-edits-and-commands).

---

## Claude CLI: edits and commands

### Editing files

On runs **you start yourself**, in a factory with a project folder, the Claude CLI edits files directly. The run shows
**Edits files**; review the changes in the Git panel.

* Scheduled and CI runs only **propose** files.
* To keep it read-only, empty **Arguments that allow editing** in the provider's settings.

### Running commands

By default it **may not run shell commands** (your tests, `pnpm`, `sed`…).

| Setting | Where | Options |
| --- | --- | --- |
| **Command access** | Provider settings | *None* (default), **Allowed commands** (a list you edit, with suggestions from the project) or **Everything** |
| Factory override | the factory's **Settings** tab → **Permissions** | Same options, for this factory only |
| **Always ask first** | Provider settings | Commands that always pause for your Allow or Deny, at every level (`git push`, `rm -rf`, `sudo`…). Edit freely. |

> [!WARNING]
> **Also on CI and scheduled runs** lets those runs use command access too. Turn it on only if you trust everyone who
> can open a pull request: those runs read text other people write.

Details: [ADR-0034](adr/0034-cli-command-access.md).

---

## Open a pull request from a factory

End a factory with a **Pull request** step (*Add step → Pull request*).

### What happens

1. The run reaches the step and works out what it would do.
2. It **always asks you first**, even when the factory trusts commands. You see the repository, the branch, the files
   to commit, the title and the description.
3. **Approve:** it commits exactly those files, pushes the branch and opens the pull request (a draft by default).
   **Reject:** nothing is written.

* If a file changes between your approval and the commit, it stops.
* If the branch already has an open pull request, it pushes to it instead of opening a second one.

### Who writes the title and description

| Option | How |
| --- | --- |
| **Templates** | You write the title. The description defaults to the previous step's output; `{{steps.<id>.output}}` works, so a command step can supply it. |
| **A model** | The step's prompt writes it; the first line is the title. A **skill** on the step can bring its own format. |

To pick one by situation, add the step twice with a **Condition** on each.

### Where the run works

Set it on the project, in *Projects → (your project) → Where it runs*:

| Workspace | What it means |
| --- | --- |
| **Project folder** (default) | Works in your checkout as it is. |
| **New branch** | Creates a branch in the project folder first. |
| **New worktree** | Creates a branch in its own folder, so your checkout is never touched. |

* The branch name comes from a pattern: `{factory}`, `{item}`, `{date}`, `{run}`.
* If a skill or command step already makes its own branch or worktree, keep *Project folder* and give the pull request
  step that branch (*Push this branch instead*).

### What it needs

* A project folder that is a git repository with a GitHub remote.
* The [GitHub integration](#github-and-notion) switched on, with **Pull requests: write**.
* Pushing uses your own git credentials and hooks.

Limits: forks are not supported, and worktrees are not removed for you (delete the folder, then run
`git worktree prune`).

Details: [ADR-0033](adr/0033-opening-a-pull-request-from-a-run.md).

---

## Project context

The folder, the files the model sees and where a run works belong to the **project**, not to a factory. Open
**Projects**, pick one, and use its tabs: **Overview**, **Files**, **Where it runs** and **Git**. Every factory in the
project uses these settings live, so changing them once changes them everywhere in that project.

**Without a folder:** `{{files}}` steps and command steps fail, `{{diff}}` is empty, and files cannot be applied.
Set the folder on the project first (a factory never stores one).

**What the model never sees:** dependency and build folders, lockfiles, binaries and credential files such as `.env`.
The list is in **Settings → Runs**. A project can switch single entries off on its **Files** tab.

**On the Files tab you can:**

* include and exclude files with patterns, set the size limit and choose whether the directory tree is added;
* browse the project's files;
* see exactly what the steps receive as `{{files}}` in the context inspector.

**On the Git tab** you can pull (fast-forward) the current branch from a remote branch you choose, such as
`origin/develop`.

---

---

## Templates

* **Use one:** go to **Templates** and pick one (feature, refactor, debugging, code review, tests, docs, PR
  description, test-and-fix loop, parallel review, spec after an interview, build test-first…).
* **Change one:** a template's **⋯ → Edit template…** opens it for editing (details, steps, models, skills,
  files). Then **Save** (**Save as my version** for a built-in one), or **Save as new…** to keep the original too. Updating a built-in one saves
  *your* version in its place; **⋯ → Restore original** brings the built-in one back.
* **Make one:** open a factory's actions menu → **Save as template…**. It appears under **Yours** on the Templates page, where you
  can rename, edit or delete it.

| A template keeps | A template drops |
| --- | --- |
| Steps and prompts | Project folder |
| Context settings | Command trust |
| Provider/model per step (cleared if that provider is gone) | Schedule, budget and pin |

So a factory made from a template always starts **untrusted and unscheduled**.

---

## Archive and clean up

The sidebar lists **projects with their factories inside**. Every project and factory has a **⋯** menu.

* **Several at once:** Cmd/Ctrl-click factories in the sidebar to pick them (Shift-click for a range), then **Archive** or
  **Delete…** in the bar that appears. Escape clears the selection.
* **Delete a factory:** *⋯ → Delete…*. The box **Also delete its N runs** is ticked. Untick it and the runs stay in
  **History**, marked *Archived*.
* **Delete a project:** *⋯ → Delete…* removes the project **and its factories**, with the same box for their runs. The
  folder on disk and your templates are never touched.
* **Archive instead:** *⋯ → Archive* hides a factory (or a project and its factories). It is not scheduled and cannot run
  until you restore it. **Archived** at the bottom of the sidebar lists what you archived, with **Restore** and
  **Delete…**.
* **Clear out old runs:** *⋯ → Clean up runs…* opens **History** for that project or factory in selection mode. Tick the
  runs (Shift-click for a range, or **Select all shown**), then **Archive** or **Delete…**. Archived runs are hidden
  unless you choose **Include archived** or **Archived only**. A run that is still running is never touched.
* **Templates:** delete the ones you made from the template card's **⋯**; the shipped ones stay. *Save as template…*
  makes a new one at any time.

---

## Skills

A **skill** is a folder with a `SKILL.md` (name and description in the frontmatter) plus optional reference documents.
A model step can use skills: their text is added to its system prompt, e.g. so a code review follows a security-audit
method.

**Where skills come from**

| Source | Notes |
| --- | --- |
| Your project | `.factory/skills`, plus `.claude/skills` and `.agents/skills` |
| `~/.claude/skills` | **Off by default.** Allow in Settings → Skills or per factory. |
| A GitHub link | Settings → Skills. Paste a repository or folder link; if it holds several skills, each row has **Preview** (opens a dialog over the list) and **Save**, and **Save all** imports the whole list one by one. Saved skills are untrusted until you review them. Pinned to a commit, never auto-updated. Needs the GitHub connection. |

**Packs.** Imported skills are grouped by repository. A pack's header shows how many still need review; **Review pack…**
(or **Review N one by one** for everything) opens a list with each skill's full text beside it. *Trust & next* trusts the
skill you are reading and moves on, *Skip* leaves it, and **Trust N selected** trusts the ticked ones together (untick any
to leave it out). A row's own **Trust** button asks first, with the content hash. Trust is still per exact content: a skill
that changed since the list was loaded is refused on its own. An import keeps running if you open another page, with one
progress toast; coming back shows where it is, and Stop still works.

**Safety rules**

* Skill text is treated as untrusted. Nothing in a skill folder is ever run (scripts are listed as "not loaded").
* A skill runs without asking only after you **trust its exact content**. Otherwise the step pauses for approval.
* Changing any file in the skill, or importing it again, asks again.
* A built-in **content scan** (offline, nothing runs) points at risky lines before you trust: hidden characters, "ignore previous instructions", `curl … | sh`, credential stores sent somewhere, long encoded blobs. Findings appear in Review and as a badge on the row; skills with a high finding start unticked in a pack review. It is a hint, not a verdict: a clean scan does not make a skill safe, and you decide.
* Optional **Deep scan**: if you installed Cisco's open-source `skill-scanner` (`pip install cisco-ai-skill-scanner`), switch it on in Settings → Skills and a review gets a **Deep scan** button. It runs the program on this computer, on a private copy of that one skill, only when you press it. Its cloud analyzer is a separate switch with its own API key and sends the skill's text to Cisco; leave it off to stay local. Findings are hints and never change trust.
* Each use is logged in the audit trail (`skill.used`, with the content hash).
* Exports carry skill names, never content.
* The text added per step is capped (Settings → Skills → budget).

Some templates offer to use a skill if one is installed: Code review and Parallel review (a security skill), Debug an
issue (a debugging skill), Refactor safely (a design skill), Build test-first (a test-driven skill), and the two
interview templates (an interviewing skill, and a domain-modelling skill). The app only suggests; you choose, and a
template works the same with none.

### Questions and interviews

**Interview templates.** *Spec after an interview* and *Interview, then update the domain docs* start with an interview
round. The model asks its questions and the run pauses: you see **one question at a time**, each with the model's
suggested options (the recommended one is always the first, and marked) and a last choice, **Other**, where you write your own
answer. Picking an answer moves on to the next question (keys `1` to `9` pick an option, **Back** goes a question back,
**Use suggested for the rest** takes the suggestions). Questions adapt to what you chose: if you pick Vue, a question about
React component libraries is skipped, and the progress count follows. An answer in your own words keeps the questions that
depend on it, since the app cannot read what it means. After the last question the answers go straight back to the model, which asks about
what depends on them, round after round, until it ends with `NO MORE QUESTIONS`. Approve, and the next steps write from
what was settled. **Go on without answering** skips the questions. The questions and your answers are kept in the run's
history.

**Questions in any step.** In a model step's settings, **Questions → May ask me** lets the model stop and ask when it is
unsure instead of guessing. The run only pauses when it asked something. For a scheduled or CI run, with nobody there,
choose **Use its suggestions** (the default: the model's suggested answers are taken and the history says so) or **Wait
for me**.

Steps proposed by **Add steps with AI** and by **Propose setup from task**: a *plan* step comes with **May ask me** already on, so it
asks about what the task leaves open instead of ending with a list of questions you answer in the feedback box. You can switch it off
in the step's settings.

**The Claude CLI and skills.** The app starts the Claude CLI with `--disable-slash-commands`, so it does not load skills
from your own folder or the project on its own. The skills of a factory or step reach it as text in the prompt, after the
trust check above.

**The Claude CLI and MCP servers.** The app also starts it with `--strict-mcp-config`: the MCP servers from your own settings, your connected
accounts and the project's `.mcp.json` are not started, so a task's agent does not see their tools. This keeps every call much cheaper.

---

## Costs and budgets

**1. Enter prices.** Hosted providers ship without prices (they change). Add yours in
**Settings → Providers → Pricing**, in USD per million tokens (`*` as a fallback). Costs are estimates; unpriced steps
are left out.

**2. See usage.** The run view shows tokens (in/out) and cost per step and per run. History shows cost per run.

**3. Set limits.**

| Limit | Where | What happens |
| --- | --- | --- |
| Factory budget | Factory settings | The run fails once it passes the max cost or tokens. |
| Daily limit, all providers | Settings → Providers → Daily limits | New runs are refused once reached. Also shows today's use. |
| Daily limit, one provider | Settings → Providers → *provider* → Daily limits | Blocks only runs that call that provider. |

* Days count from local midnight, in USD and/or tokens.
* Token limits work even without prices, so they suit a CLI on a subscription.
* Before you press Run, the Task tab estimates the run from recent ones and warns if it would pass a limit.
* A run already in progress is never stopped by a daily limit.

---

## Schedules

A factory can run **daily at a set time** or **every N minutes**.

* Schedules only fire while Forgeloop is open. Runs missed while it was closed are skipped.
* A scheduled run that reaches a command gate waits for you.

---

## Choose the next step with a route

A **Route** step (Add step → Route) picks where the run goes next, among the steps in the same list:

* Its routes are checked **in order**; the first whose condition holds wins. A route with no condition is always taken.
  Conditions are the ones a step's *Runs* setting has: an earlier output contains, does not contain or matches a text, or
  an AI judges it (in doubt, you are asked; with nobody there, that route is not taken).
* With no route taken it goes on to the next step, or where *When no route is taken* says.
* Steps it jumps over are shown as skipped. It may also send the run **back** to an earlier step, for example
  "review says revise → back to the spec": each step reached again is a new entry (`spec@2`), and past *Times it may send
  the run back* (2 by default, 5 at most) the run stops as failed.
* Only steps next to it can be chosen: never into or out of a loop, and a route is not offered inside a parallel group.
* A resumed run follows the way the earlier run went; it does not decide again.

**Stop only when it matters, and pick an answer.** In a step's *Review* setting:

* *Stop every time?* → **Only when…** opens the step's gate only when its input (a *before* gate) or its answer (an *after* gate)
  contains, does not contain or matches a text, for example "schema". Gates the app always opens (a command without trust, an
  untrusted skill, a pull request) are not affected.
* *What you answer* → **Pick an answer** replaces Approve with buttons in your own words (2 to 5), such as *Approve* and *Send back*.
  A later step's *Runs* or a route can read **Your choice at …**, for example "go back to the spec when the choice is send-back".
  A choice is never made automatically: no autonomy policy answers it, and a scheduled run with nobody there stops as failed.

Details: [ADR-0144](adr/0144-route-steps-choose-the-next-step.md), [ADR-0145](adr/0145-gates-open-on-a-condition-and-ask-for-a-choice.md).

### Give several steps the same role

Below the step list, **Shared roles → Add a role** names a role once: its instructions and, if you want, its level. On a model step,
**Role** picks it. The role's instructions come first and the step's own are added after them; anything you set on the step itself
(level, model, skills) wins. A role travels with an exported workflow, minus a level or a provider only this machine has.
Details: [ADR-0146](adr/0146-named-roles.md).

### Score a share of the runs against a rubric

Below the step list, **Scores → Add a score** writes what a good result looks like and the labels a grader may give (for example
*good* 100 %, *partial* 50 %, *bad* 0 %). **Share of runs** decides how many runs are graded; 0 is off. After a sampled run succeeds,
the workflow's cheap model reads the task and the answer and picks one label. The run page shows the score, and **Usage → Scores**
shows the average per workflow, scorer and model preset. Scoring is skipped when a daily limit is reached, its cost counts toward
the limits, and a score never changes, stops or starts anything. An imported workflow keeps its scorers switched off.
Details: [ADR-0147](adr/0147-rubric-scores-after-a-run.md).

### Compare a run with another model preset

Every run in a git repository records the commit it started from, and whether the folder had changes that were not committed. On a
finished run, **Compare…** runs the same task again with another model preset, in a new worktree at that commit, after showing what
the run cost. The new run shows both side by side: preset, cost, tokens, time and score. When the folder had uncommitted changes, the
comparison only starts once you say so, because the commit alone is not the code the first run saw.
Details: [ADR-0148](adr/0148-a-run-records-its-commit-and-can-be-compared.md).

### Take a template's newer version

Each time a template's steps are saved again it gets a new version. A factory made from it shows **“…” has a newer version** above
its steps, with what would be added, removed or changed. **Update the steps…** replaces the steps and model choices after you
confirm; the autonomy policy, the budget, the schedule, the project, roles and scorers stay as they are, and the old steps stay in
the version history. When the new version runs a command you have not approved here, command trust is switched off again. **Not now** hides the notice until the next version.
Details: [ADR-0149](adr/0149-factories-follow-their-template-s-versions.md).

## Workflows in the project

* **Save into project** (in the factory's ⚙ *Factory settings*; needs a project folder) writes the folder
  `.factory/flows/<name>/` with `flow.json` and one Markdown file per prompt in `prompts/`, so a change to a prompt reads as text
  in a pull request. A factory already saved as `.factory/flows/<name>.flow.json` keeps that file. The output is stable, so git
  diffs show only real changes.
* **Import from project folder…** (import menu) lists those files, with any problems (line and path). Imports are
  always untrusted with the schedule off.

Details: [ADR-0018](adr/0018-workflows-as-files-in-the-project.md), [ADR-0143](adr/0143-workflow-folders-with-prompts-as-markdown.md).

---

## Obsidian

A vault is a folder of Markdown notes on your computer, so there is no token and no network. Add one in *Settings → Integrations →
Obsidian* (you can add several: different projects can use different vaults), then pick it for a project on its *Overview*.

* **Send a result to a note.** *Publish* offers a new note in the project's vault (in the vault's "folder for new notes") or, when the run
  started from a note, adding to that note. You see the exact text first. A note is never replaced, and an append is refused if the note
  changed after the preview. Model text is made inert: `dataview`, `dataviewjs`, `tasks` and `query` blocks become plain text, embeds and
  Templater tags are disarmed.
* **Start a run from a note.** Set an *inbox folder* and the *ready values* of the vault (default `ready`): notes in that folder whose
  `status` header says so show in the inbox. `{{item}}` is the note's text.
* **Give a run notes to read.** In the project's *Overview*, list the notes (files, folders or simple patterns, relative to the vault)
  under *Notes the model may read*, and put `{{vault}}` in a prompt. Read-only; `.obsidian`, hidden folders and credential files are never
  included.
* **Autopilot.** In the project's *Autopilot* panel choose *Notes in an Obsidian vault*: the folder, the status field and its ready values,
  the assignee field and **your name in it** (required; `[[Ada]]` and an alias are ignored). The app only reads: the note keeps whatever
  status you give it. The Autopilot edition also moves the note by rewriting its status line, and nothing else; a note that is renamed or
  moved counts as a new task.

## GitHub and Notion

Everything here is **off until you switch it on** in *Settings → Integrations*. While off, nothing is contacted.

### 1. Connect

**GitHub**, pick one:

* A *fine-grained personal access token*, limited to your repositories, with **Issues** and **Pull requests**
  read/write (add **Checks** and **Actions** read for PR checks). It goes into your keychain and is never shown again.
* *GitHub CLI login* reuses `gh`. Nothing is stored.
* GitHub Enterprise: set the API URL to `https://<host>/api/v3`. With SSO, authorise the token for your organisation.

**Notion:** create an *internal integration*, paste its token, and add it under **Connections** on the pages and board
database it should see.

Press **Test connection**. It shows the account and warns about over-broad classic tokens.

### 2. Pick something to work on

*Work → Inbox* lists review requests, assigned issues, your open pull requests, mentions and the Notion board. You can
also paste a GitHub or Notion link. The detail pane shows the description, comments, checks, diff and the exact
`{{item}}` text.

### 3. Run a factory on it

Use the *Review a pull request* or *Work on an issue* templates, or any factory that uses `{{item}}`. Starting the same
item twice by accident does not start two runs.

### 4. Send the result back

On a finished step choose **Send to…**:

* a comment on the pull request or issue;
* a new Notion page under the parent you configured;
* text appended to a Notion page.

You see the destination and exact text first. What is sent comes from the stored run, so nothing can change between
preview and send. Each send is logged in the audit trail.

> [!IMPORTANT]
> Issues, pull requests and pages are written by other people. They reach the model as data, but still read what you
> approve.

Details: [ADR-0016](adr/0016-github-and-notion-integrations.md). Not built yet: [roadmap-gaps.md](roadmap-gaps.md).

---

## Pull request checks, fixes and descriptions

### Follow checks

1. Switch on *Follow pull request checks* in *Settings → Integrations → GitHub*.
2. Open a pull request in *Work* and press **Follow checks**.

While the app is open it checks about every minute (every five once checks settle). Only followed pull requests are
polled, and nothing runs when the app is closed.

### Fix failing checks (off by default)

1. Turn on *Allow fixing failing checks* in *Settings → Integrations → GitHub*.
2. Choose the fixing factory per pull request: on the factory's pull-request step, *After opening* → *Follow its checks*,
   *Propose a fix when checks fail* and *Fix with* (default: the same factory); or, for a pull request you followed by hand,
   *Fix with* on its checks panel. Use a workflow made from the *Fix failing CI* template; its project folder must be on
   the PR's branch.
3. Switch on *Propose a fix when checks fail* (set by the step, or on the pull request's panel).

An imported or template factory always starts with *Propose a fix* off, so a file someone else wrote cannot start runs.

When checks fail, it starts **one run per failing commit** with the logs as input (a few attempts per PR, counted in
your daily budget).

* The run only **proposes**. It stops at an approval gate; you apply, commit and push yourself.
* **Push the fix** asks first, never forces, and uses your own git credentials.
* Logs are treated as hostile: capped, secrets scrubbed, passed as data, never put into a command.

### Keep the description current

The AI-written part of a description sits between `<!-- forgeloop:begin sha=… -->` and `<!-- forgeloop:end -->`.

1. When new commits land, the panel says the section is out of date.
2. **Draft a new one** runs the *Refresh the PR description* workflow.
3. **Send to… → Update the AI section** shows the whole new description first.

Only the marked section changes. If someone edits the description after your preview, the update is refused.

### Token permissions

| Permission | Used for |
| --- | --- |
| **Checks: read** | Check runs and statuses |
| **Actions: read** | Logs of failed jobs |
| **Pull requests: write** | Comments, the description and the [Pull request step](#open-a-pull-request-from-a-factory) |

Pushing needs none: it uses your own git credentials.

Design and limits: [ADR-0021](adr/0021-pushing-a-fix-to-the-pull-request-branch.md),
[ADR-0022](adr/0022-following-pull-request-checks-and-proposing-fixes.md),
[ADR-0023](adr/0023-the-ai-section-of-a-pull-request-description.md).
