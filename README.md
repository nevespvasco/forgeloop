<p align="center">
  <a href="#forgeloop"><img src="docs/assets/forgeloop-mark.svg" alt="Forgeloop" width="112"></a>
  &nbsp;&nbsp;&nbsp;&nbsp;
  <a href="#forgeloop-autopilot"><img src="docs/assets/autopilot-mark.svg" alt="Forgeloop Autopilot" width="112"></a>
</p>

<h1 align="center">Forgeloop &nbsp;·&nbsp; Forgeloop Autopilot</h1>

<h3 align="center">Two desktop apps for developers who work with AI.<br/>One you drive. One that drives itself, and never into production.</h3>

<p align="center">
  <a href="https://github.com/nevespvasco/forgeloop/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/nevespvasco/forgeloop/ci.yml?branch=main&style=flat-square&label=ci&labelColor=141312"></a>
  <a href="https://github.com/nevespvasco/forgeloop/releases"><img alt="Forgeloop release" src="https://img.shields.io/github/v/release/nevespvasco/forgeloop?filter=v*&style=flat-square&label=forgeloop&color=f08a46&labelColor=141312&include_prereleases"></a>
  <a href="https://github.com/nevespvasco/forgeloop/releases"><img alt="Forgeloop Autopilot release" src="https://img.shields.io/github/v/release/nevespvasco/forgeloop?filter=autopilot-v*&style=flat-square&label=autopilot&color=2fd0b0&labelColor=141312&include_prereleases"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platform-linux%20%C2%B7%20macos-edebe7?style=flat-square&labelColor=141312">
  <img alt="Local-first" src="https://img.shields.io/badge/local--first-no%20account%20%C2%B7%20no%20telemetry-5cc08f?style=flat-square&labelColor=141312">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-a9a49d?style=flat-square&labelColor=141312"></a>
</p>

<p align="center">
  <a href="#forgeloop"><b>🟠 Forgeloop</b></a> ·
  <a href="#forgeloop-autopilot"><b>🟢 Forgeloop Autopilot</b></a> ·
  <a href="#-install"><b>Install</b></a> ·
  <a href="docs/guides.md"><b>Guides</b></a> ·
  <a href="#-privacy"><b>Privacy</b></a> ·
  <a href="#-develop"><b>Develop</b></a>
</p>

---

## ✦ Which one?

| | <img src="docs/assets/forgeloop-mark.svg" alt="" width="20"> **Forgeloop** | <img src="docs/assets/autopilot-mark.svg" alt="" width="20"> **Forgeloop Autopilot** |
| --- | --- | --- |
| **For** | Work you do *with* the models, and watch | Work you *hand off*: the tasks assigned to you |
| **You build** | Reusable **factories**: multi-step AI workflows you point at a project folder | A **setup** per project: where tasks come from, branches, limits, environment |
| **Who approves** | You, on every step that matters: gates, commands, file writes, anything that leaves the machine | The rules you set: it works on its own, but never touches a production branch and merges only with green checks and your approval |
| **Ends with** | Files applied, a commit, a pull request or a result sent back, each after a preview | A pull request merged into your integration branch, and the task moved on your tracker |
| **Task sources** | You type it, or a GitHub issue or PR, a Linear issue, a Notion page or an Obsidian note | Linear, Notion or an Obsidian vault, only tasks assigned to you in a ready state you named |

Both are built from this repository on the same engine, run each step on the model you want (Claude API, Claude CLI, Codex,
Gemini, OpenAI-compatible or a local model) and are local-first: no server, no account, no telemetry. They are separate
installs, with their own data folder, keys, settings, icon and updates, and they can run side by side. Each one opens the
other from the button at the top of its sidebar (or <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd>); if the
other is not installed, the button offers its download page.

## ⬇ Install

Get both apps from [**Releases**](https://github.com/nevespvasco/forgeloop/releases): Forgeloop releases are tagged `vX.Y.Z`,
Forgeloop Autopilot releases `autopilot-vX.Y.Z` (its files are named `Forgeloop Autopilot-…`). Install one or both.

| OS | File | How |
| --- | --- | --- |
| 🐧 Linux | `.AppImage` | `chmod +x`, then run |
| 🐧 Linux | `.deb` | Install with your package manager |
| 🍎 macOS | `.dmg` (arm64 or x64) | If unsigned: right-click → **Open** the first time |

**Updates install themselves**, and each app only ever offers its own. Forgeloop checks for a new release at launch and once a day, downloads it in the
background and offers **Restart to update** (the AppImage and a signed macOS app also update the next time you quit; the
`.deb` asks for your password). It never restarts in the middle of a run. Turn the check off, or check now, in
*Settings → About*. An unsigned macOS build replaces itself when you press the button, as long as it can write the folder
it is in (keep it in *Applications*, not on the disk image); otherwise it links you to the download.

<details>
<summary>AppImage says <code>error loading libfuse.so.2</code>?</summary>

The AppImage needs FUSE 2, which recent Ubuntu releases do not ship. Pick one:

* install `libfuse2` (`libfuse2t64` on Ubuntu 24.04);
* use the `.deb` instead;
* start it with `APPIMAGE_EXTRACT_AND_RUN=1` (works without FUSE, about one second slower to open).

</details>

<br/>

<a id="forgeloop"></a>

<p align="center">
  <img src="docs/assets/forgeloop-banner.svg" alt="Forgeloop: plan it, delegate it, review it, loop until it's right" width="100%">
</p>

<h3 align="center">Plan the work. Let models do the steps. Review what comes back.</h3>

**Forgeloop** is the keyboard-first app you drive.

* 🏭 Build reusable **factories**: multi-step AI workflows you point at a project folder.
* 🧠 Run each step on the model you want: Claude API, Claude CLI, OpenAI-compatible or a local model.
* 🛂 **You stay in charge**: approval gates and review loops stop for you on every step that matters, and a step can ask you questions, one at a time, with a suggested answer to accept.

### How it works

```mermaid
flowchart LR
    G([Goal or work item]) --> P[Plan]
    P --> D[Generate]
    D --> T[Test<br/><sub>command step</sub>]
    T --> R{Review}
    R -- needs work --> F[Refine]
    F --> T
    R -- looks good --> H{{You approve}}
    H -- reject + feedback --> D
    H -- approve --> A[Apply · Commit · Send back]

    classDef human fill:#f4f1ec,stroke:#f4f1ec,color:#141312
    classDef forge fill:#f08a46,stroke:#f08a46,color:#1b0e05
    class H human
    class A forge
```

### Features

| | |
| --- | --- |
| 🔁 **Orchestrate** | Multi-step workflows, loops, parallel steps, conditions, retries, resume from the step or loop round that failed. On a run nobody watches, a model step that never finishes is stopped (an hour to write, a quarter of an hour to review or plan; a step can set its own `maxDurationSec`). |
| 🧪 **Tests in the loop** | Command steps run your tests, so *generate → test → fix* works end to end, even in a browser. A Device step does the same on an Android emulator or iOS simulator. |
| 🛂 **Stay in control** | Approve prompts or outputs, approve commands, confirm every file write. |
| 💰 **Budgets** | Tokens and cost per step and run, per-run caps and daily limits, and for the Claude CLI its own 5-hour and weekly allowance with when each resets. |
| 🌿 **Git-aware** | Branch status, real diffs, commit applied files, pull from a remote, open a pull request from a run. |
| 📬 **GitHub, Notion, Linear & Slack** *(opt-in)* | Work inbox, start runs from issues or PRs, follow CI, send results back to an item or a Slack channel after a preview. |
| 🗒️ **Obsidian** *(opt-in, a folder on your computer)* | Add one or more vaults. Start a run from a note, save a result as a new note (or add it to the note it came from) after a preview, give a run read-only notes with `{{vault}}`. Nothing leaves your machine. |
| ✋ **Needs you** | Everything waiting on an approval or an answer in one list, answered in place with the keyboard. |
| 📈 **Usage** | Tokens, cost and time per day, factory, model and project, from your local history. |
| 🔀 **For each item** *(opt-in)* | One step reads a list and runs the same steps per item, a few at a time, with caps, a gate and a budget per item. |
| 🕘 **Version history** | Restore an earlier shape of a factory without touching its trust or schedule. |
| 🧠 **Any model per step** | Strong model to plan, fast model for docs. Claude, Codex, Gemini, OpenAI, Ollama, LM Studio… Local servers are detected: their installed models appear in every model picker, no key needed. |
| 📜 **Full history** | Prompts, outputs, cost and an audit log for every run. Search, re-run, export. |
| 🧩 **Templates** | Feature, refactor, debug, review, tests, docs, PR description… or save your own. Remember where a run works, the model, a budget and more as the start of every new factory (Settings → New factories). |
| 🔐 **Private** | Keys in the OS keychain, never in the UI. Exports have no secrets or local paths. |

### Quick start

**1. Add a provider:** *Settings → Providers*

| Provider | Setup |
| --- | --- |
| **Claude API** | Paste your Anthropic API key → **Test connection** |
| **Claude CLI** | Install `claude` and log in once in a terminal. That's it. ([What it may edit and run](docs/guides.md#claude-cli-edits-and-commands)) |
| **OpenAI / local model** | **Add provider**, set the base URL and model (no key for local servers) |

More (Codex CLI, Gemini CLI, Claude and Codex over ACP, custom API, CLI or ACP agent) are under **Add provider**.

**Use Forgeloop from your editor (ACP).**

Turn on **Settings → General → Use Forgeloop from editors (ACP)**. An ACP client (an editor, or any program that speaks the Agent Client Protocol) then
starts the relay `forgeloop-acp` and opens a session on a folder that is a saved project. The project's factories appear as a configuration option and as
slash commands (`/review-pr fix the login bug`); each run is the same run you would start in the app, with its gates shown to the editor as permission
requests. The command to give the editor (the Forgeloop binary run as Node, the `forgeloop-acp.mjs` script and `--endpoint <data folder>/acp-agent.json`)
is saved in `acp-agent.json` while the setting is on. Forgeloop must be open.

An ACP agent also gets Forgeloop's own tools (run context, memory, trusted skills, and a way to ask you a question), shows its plan on the step, and can be sent the previous device step's screenshots when the factory turns that on.

**2. Add a project:** *Projects → Add project…*

Pick a folder you work in and choose what the model should see and where a run works. Set it up once; every factory in the
project uses it, and can still change anything for itself without changing the project.

**3. Create a factory:** *New factory*, choose the project, then **Start a new factory**. Give it a name (and, if you like, a
description; names are unique within a project and can be changed later from the pencil next to the title). You land on the
**Task** tab with no steps: write the task, then either press **Set up with AI** (a model drafts steps with their tier, skills and conditions, a model strategy and
skills, and you tick what to keep) or add steps yourself on the **Steps** tab. Or start from a **template** (any of them can be
edited first, then updated or saved as a copy), a file, pasted JSON or a project folder, and write only the task.

Once a flow has steps, **Add steps with AI** on the Steps tab asks only *what's missing*: the model sees your current steps, you pick where the new step goes, and nothing else changes. A step's **…** menu has *Add a step after this with AI…* and *Change this step with AI…*, which shows the old and new text side by side. *Redraft the whole flow instead…* is still there.

The sidebar shows your **projects with the factories inside them** (pinned ones first). Every factory belongs to
one project: **New factory** first asks which one (or a new folder), and the choice is final. The **+** on a project makes a
factory there directly, blank or from a template; any template works in any project, and a factory's **⋯ → Copy to
project…** puts a copy in another one. The folder, the files the model sees and where a run works are set on the project
page, with its git, files and context inspector.

**4. Run it:** the **Run** button in the factory header (or <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Enter</kbd>)

It lights up once there is a task, a step and a usable provider, and says what is missing until then. Limits, command trust
and the schedule are behind the gear next to it.
Stage cards across the top show each step: done, running or waiting for you. Click a card to see its output.

The first time you press **Run** on a factory with no skills chosen, Forgeloop asks whether to pick some or run without; the answer is remembered.

👉 Next: read the [**Guides**](docs/guides.md) for models per step, commands, budgets, skills, GitHub and more.

### Concepts

| Concept | What it is |
| --- | --- |
| **Project** | A folder you work in, with the files the model sees and where a run works. Every factory belongs to one project and uses these; they are set on the project, not on the factory. |
| **Factory** | A saved workflow: the task, settings, project context and ordered steps. |
| **Step** | One model call (prompt, optional model override, optional gate). |
| **Gate** | A pause for you: **before** a step (approve the prompt) or **after** (approve or edit the output). |
| **Loop** | Steps repeated until a stop phrase appears or a max count is hit (e.g. review ↔ refine). A verification loop also stops after four failing rounds in which the fixes only touched documentation. |
| **Parallel group** | Steps that run at the same time; outputs are merged. |
| **Command step** | Runs a shell command in the project instead of calling a model. |
| **Device target** | The browser, Android emulator or iOS simulator a command step runs against. Prepared after you approve. |
| **Run the app** | Runs your app on the web (starts your dev server and opens it), an Android emulator, an iOS simulator, or several at once. On mobile it can also install, launch, open a link, run UI tests and take a screenshot. Asks first. The *Run app* button in a project does the same any time, no step needed. |
| **Pull request step** | Commits the run's changes, pushes the branch and opens a pull request. Always asks first. Can follow the new pull request's checks and propose a fix when they fail (chosen per factory). |
| **Workspace** | Where a run works: the project folder, a new branch, or a new git worktree. |
| **Condition** | Skip a step unless an earlier output contains (or matches) some text. |
| **Model strategy** | Pick a preset (Economy, Balanced, Quality, or one you made) or one model for every step. A preset sets how demanding each step is and, if you choose, which provider and model each level uses, so one preset can mix every provider you have connected (the built-in ones too). Make and edit presets in Settings → Models; a factory follows its preset. *Customize…* makes a new preset from the factory's current setup. *What each step will use* shows the result. |
| **Tier** (level) | How hard a step is: most capable, balanced, or fast and cheap, which you can rename, and add levels of your own, in Settings → Models. The planner suggests one of the three built-in levels per step; a preset, or each provider's rows in Settings → Models, turn levels into models. |
| **Escalation** | A loop can switch its later passes to the most capable tier when the first passes did not settle it. |
| **Run** | One execution, saved with prompts, outputs, cost and audit log. |
| **Failures** | On a failed run, *What went wrong* shows the step, the reason (for a failed verification, in plain words: what was written, which checks failed, whether the same one failed every round) and how often the same failure happened before in that factory. You can mark it settled, and when it repeated in three runs, save a project note. Kept on this machine, costs no tokens. *Find the cause* asks a cheap model once why it failed; *Fix and retry* then resumes the run with the failing step told what to change, once per failure, and only when you press. |
| **Memory** | Short notes for what your project's docs don't say, read by steps whose prompt has `{{memory}}`. Global notes reach every factory; the rest only their own factory. |
| **Work item** | A GitHub issue or PR, a Linear issue, a Notion page or an Obsidian note, that a run starts from. |
| **Vault** | A folder of Markdown notes on this computer that you added in *Settings → Integrations → Obsidian*. A project picks one. Forgeloop only opens the vaults you add, never follows a link out of one and skips hidden folders such as `.obsidian`. |
| **Publish** | Send a step's output back to GitHub, Linear, Notion, an Obsidian note or a Slack channel, always previewed first. |

<details>
<summary><b>Prompt variables</b></summary>

| Variable | Expands to |
| --- | --- |
| `{{input}}` | The task you typed |
| `{{files}}` | Project files (what the context inspector shows) |
| `{{diff}}` | Uncommitted changes |
| `{{item}}` | The GitHub / Notion / Obsidian item the run started from |
| `{{vault}}` | Notes of the project's Obsidian vault that the project lists (read-only) |
| `{{memory}}` | Memory entries |
| `{{previous}}` | The previous step's output |
| `{{steps.<id>.output}}` | A specific step's output |
| `{{iteration}}` | The current loop iteration |
| `{{feedback}}` · `{{rejected}}` | After **Reject & retry**: your feedback and the rejected output |

</details>

### Guides

| Guide | Learn how to |
| --- | --- |
| [Models per step](docs/guides.md#pick-a-model-for-each-step) | Use a strong model to plan and a fast one for docs |
| [Command steps](docs/guides.md#command-steps-and-trust) | Run tests and scripts safely |
| [Android and iOS device steps](docs/guides.md#run-your-app-on-an-android-emulator-or-ios-simulator) | Install, launch, test and screenshot on an emulator or simulator |
| [Browser and device tests](docs/guides.md#run-tests-on-a-browser-or-device) | Run a command step against a browser or device |
| [Apply files](docs/guides.md#apply-proposed-files) | Write model output into your project |
| [Claude CLI](docs/guides.md#claude-cli-edits-and-commands) | Let the CLI edit files and run commands |
| [Open a pull request](docs/guides.md#open-a-pull-request-from-a-factory) | Commit, push and open a PR at the end of a run |
| [Project context](docs/guides.md#project-context) | Control which files the model sees |
| [Templates](docs/guides.md#templates) | Start fast and save your own |
| [Archive and clean up](docs/guides.md#archive-and-clean-up) | Delete or archive factories, projects and old runs |
| [Questions and interviews](docs/guides.md#questions-and-interviews) | Let a step ask you, with suggested answers |
| Follow-ups | A step can list work it noticed and left out; start a run, draft a factory, open a GitHub issue (needs *Issues: write*) or dismiss each one |
| [Skills](docs/guides.md#skills) | Add expert instructions to a step |
| [Costs and budgets](docs/guides.md#costs-and-budgets) | Track spend and set limits |
| [Schedules](docs/guides.md#schedules) | Run a factory on a timer |
| [Workflows in the project](docs/guides.md#workflows-in-the-project) | Keep factories in git with your code |
| [Obsidian](docs/guides.md#obsidian) | Start runs from notes and save results as notes |
| [GitHub and Notion](docs/guides.md#github-and-notion) | Work from issues, PRs and pages |
| [PR checks and fixes](docs/guides.md#pull-request-checks-fixes-and-descriptions) | Follow CI, propose fixes, refresh PR descriptions |

### Keyboard

| Keys | Action |
| --- | --- |
| <kbd>Ctrl/⌘</kbd>+<kbd>K</kbd> | Command palette |
| <kbd>Ctrl/⌘</kbd>+<kbd>N</kbd> | New factory |
| <kbd>Ctrl/⌘</kbd>+<kbd>Enter</kbd> | Run |
| <kbd>Ctrl/⌘</kbd>+<kbd>1</kbd>…<kbd>8</kbd> | Factories · History · Templates · Memory · Settings · Work · Projects · Usage |
| <kbd>g</kbd> then <kbd>d</kbd> / <kbd>w</kbd> / <kbd>f</kbd> / <kbd>h</kbd> / <kbd>p</kbd> / <kbd>u</kbd> / <kbd>s</kbd> | Go to Needs you · Work · Factories · History · Projects · Usage · Settings |
| <kbd>Ctrl/⌘</kbd>+<kbd>,</kbd> | Settings |
| <kbd>Ctrl/⌘</kbd>+<kbd>B</kbd> | Toggle sidebar |
| <kbd>Ctrl/⌘</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> | Open Forgeloop Autopilot (the button at the top of the sidebar does the same) |
| <kbd>Alt</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> | Move the focused step up or down |
| <kbd>/</kbd> | Search |
| <kbd>?</kbd> | All shortcuts |
| <kbd>Esc</kbd> | Close dialog |

<br/>

<a id="forgeloop-autopilot"></a>

<p align="center">
  <img src="docs/assets/autopilot-banner.svg" alt="Forgeloop Autopilot: hand it the task, get back a merged pull request" width="100%">
</p>

<h3 align="center">Hand it the task. Get back a merged pull request.</h3>

**Forgeloop Autopilot** is the app that works on its own. It picks up the tasks assigned to you, works each one in its own git
worktree, verifies it round by round and opens a pull request against your integration branch. It merges only when the checks
are green and you approved, and it never touches a production branch.

### How it works

```mermaid
flowchart LR
    S([Task assigned to you<br/><sub>Linear · Notion · Obsidian</sub>]) --> W[Own worktree<br/><sub>from the integration branch</sub>]
    W --> P[Plan]
    P --> I[Implement<br/><sub>in slices if large</sub>]
    I --> V{Verify<br/><sub>tests · coverage · review</sub>}
    V -- fails --> F[Fix]
    F --> V
    V -- clean --> PR[Pull request]
    PR --> C{Checks · reviews}
    C -- red or changes asked --> F
    C -- green + your approval --> M[Merge into<br/>integration branch]
    M --> T[Task moved on the tracker]

    classDef human fill:#f4f1ec,stroke:#f4f1ec,color:#141312
    classDef auto fill:#5cc08f,stroke:#5cc08f,color:#0b1a12
    class C human
    class M auto
```

### Features

| | |
| --- | --- |
| 📥 **Picks up your tasks** | From Linear, Notion or Obsidian notes: only those assigned to you, in a ready state you named, in the source's order. Moves each one through the states you mapped (started, pull request open, merged, in production, blocked). |
| 🚫 **Nothing in production** | You mark the production branches; every worktree, push, pull request and merge is refused there. Work starts from and lands on the integration branch (the setup can create `develop` for you). |
| 🔁 **Verifies until clean** | Your project's own install, lint, typecheck, test and build commands, detected from its files, plus a task-coverage check and a code review that read the files themselves. Large tasks are built in slices. A loop that makes no progress, or only polishes documents, stops. |
| 🔒 **Merge gate** | Checks green on the latest commit, your Approve on that commit, threads resolved, a clean secret scan of the diff, a risk band recorded. Any doubt is a no. A solo project can drop only the approval. |
| 🛠️ **Fixes itself, within limits** | Failing checks, review comments that ask for changes and merge conflicts each start a fix run, up to the attempts you allow, then the task is **blocked** with the reason. Files it may not change (instructions, CI, lockfiles) are put back before a reviewer reads. |
| 🧭 **Tells you why** | The task page shows each round: what failed, tokens and time used, the size the work is planned for. Write to a task while it works, or resume a blocked one with a message. A task that asks only for a design is held with a question first. |
| ⏳ **Plans around your allowance** | Each task gets a size; tasks start only when they fit what is left of the model's usage window, with a reserve kept for fixes to open pull requests. Heads-ups when a task has used a given amount of tokens or minutes. |
| 🔑 **Environment files** | The app reads your `.env` files, never the model. A worktree gets a `0600`, git-ignored copy with production hosts and live keys filtered out. |
| 📈 **Work and usage** | One board of every task and its phase, failures that repeat, and counts: merged, merged with no fix, blocked, fix runs, high-risk. |
| ⏸️ **Pause** | One switch stops new work across every project. |

### Quick start

**1. Providers and integrations:** *Settings*. Add a model provider as in Forgeloop (keys are not shared between the apps).
Connect GitHub and switch on **following and fixing checks**: a project cannot run without them. Connect Linear or Notion, or
add an Obsidian vault, for the tasks.

**2. Add a project:** *Projects → Add a project*, a git folder with a GitHub remote.

**3. Set it up:** the project's setup has five tabs, with a list beside them of what is still missing and what the app found on
this computer.

| Tab | What you choose |
| --- | --- |
| **Tasks** | Where tasks come from, whose they are (your name or id in the assignee field), which states mean *ready*, how many run at once |
| **Task states** | Which state each moment of a task moves to (started, pull request open, merged, in production, blocked) |
| **Branches and merge** | The integration branch, the production branches, reviewers, how changes get merged, what shows a change reached production |
| **Limits** | Fix attempts before blocking, the share kept for fixes, sub-agents, heads-ups for tokens and minutes, whether the manager may retry a failed run once |
| **Environment** | Which environment variables a worktree gets, hosts that mean production, a value of its own for a key |

**4. Switch on autonomy** for the project once nothing is missing. The **Work** screen shows every task as it moves; open
one to see its rounds, write to it, or resume it when it is blocked. Approve its pull request on GitHub when you are happy
with it, and Autopilot merges it.

### Words

| Word | What it is |
| --- | --- |
| **Task** | One item from your tracker that Autopilot works, from intake to merge. |
| **Integration branch** | Where tasks start and where their pull requests merge (often `develop`). Required. |
| **Production branch** | A branch you marked as production. Nothing is ever pushed, based on or merged into it. |
| **Spine** | The fixed path of a task: worktree, plan, implement, verify until clean, pull request, follow checks, merge, write back. Only the middle (which reviews, skills and models) is chosen per task. |
| **Round** | One pass of verification: the project's checks, task coverage, code review and whatever the task's files call for. |
| **Evidence** | What passed and failed on a given commit, the warnings and a **risk band** (low, medium, high), shown in the pull request. The merge gate reads it. |
| **Blocked** | A task that stopped and waits for you: too many failed fixes, a conflict, a missing key, a question. The reason is on the task and on the tracker. |
| **Size** | S, M, L or XL: how much of the usage window a task is expected to take. L and XL are built in slices. |
| **Manager** | With the project switch *If something goes wrong → Let the manager retry a failed run once* (off by default), a cheap model reads a failed run, names the cause and retries it once before the task is blocked. |

### Keyboard

| Keys | Action |
| --- | --- |
| <kbd>Ctrl/⌘</kbd>+<kbd>K</kbd> | Search tasks, projects and screens |
| <kbd>Ctrl/⌘</kbd>+<kbd>Shift</kbd>+<kbd>O</kbd> | Open Forgeloop |

<br/>

## 🔒 Privacy

* Everything is stored **on your machine** (*Settings → About* shows where). *Settings → About → Start over* erases all of that app's data
  (factories, runs, projects, memory, providers and their keys, skills, settings) and restarts the app as new; your project folders are not touched.
* **No telemetry, no account.**
* The app only talks to the model endpoints you set up, GitHub, Notion, Linear, Slack and TypeSafe if you switch them on (TypeSafe only receives the question and the one output a *judged* condition looks at, plus the task and step prompts if you also switch on “Also help the planner”, and scrubbed failing-check logs if you switch on “Also read failing checks”), and GitHub's release
  page for this project to look for updates (switch that off in *Settings → About*).
* **Forgeloop** writes to GitHub, Linear, Notion, an Obsidian vault or Slack **only after you confirm a preview**.
* **Forgeloop Autopilot** writes on its own, within its rules: it moves and comments on your tasks (in an Obsidian note it
  rewrites only the status line), pushes task branches, opens pull requests and merges them into the integration branch once the
  merge gate allows it. It never writes to a production branch. Its data is kept apart from Forgeloop's, and *Start over* in one
  app never touches the other.

## 🧪 Develop

Needs Node.js ≥ 22 (24 recommended) and npm.

```bash
npm install
npm run dev        # app with hot reload
npm run dev:ui     # UI only, in a browser, with a mock API
npm run check      # typecheck + tests (run before every commit)
npm run e2e        # drive the real app (needs a display or xvfb-run)
npm run eval       # recorded reviewer behaviours on the verification loop
```

Forgeloop Autopilot has the same commands with an `:autopilot` suffix:

```bash
npm run dev:autopilot        # app with hot reload
npm run dev:autopilot:mock   # app against the in-memory mock
npm run dev:ui:autopilot     # UI only, in a browser
npm run e2e:autopilot        # drive the real app
```

<details>
<summary>Build and package</summary>

```bash
npm run build        # production bundles → out/
npm run dist:linux   # AppImage + deb → release/ (on Linux)
npm run dist:mac     # dmg + zip → release/ (on macOS)
npm run pack         # unpacked app, quick smoke test

npm run build:autopilot          # → out-autopilot/
npm run dist:autopilot:linux     # → release-autopilot/
npm run dist:autopilot:mac
npm run pack:autopilot
```

Pushing a `vX.Y.Z` tag builds Forgeloop for both platforms and attaches it to the release; an `autopilot-vX.Y.Z` tag does the
same for Forgeloop Autopilot.
macOS signing is optional: see [docs/releasing.md](docs/releasing.md).

</details>

**Read more**

| Doc | For |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | How it is built |
| [docs/adr](docs/adr/README.md) | Why it is built this way |
| [CONTEXT.md](CONTEXT.md) | Glossary |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to contribute |
| [AGENTS.md](AGENTS.md) | Notes for AI coding agents |
| [SECURITY.md](SECURITY.md) | Threat model, reporting a vulnerability |
| [CHANGELOG.md](CHANGELOG.md) | What changed |

## 📄 License

MIT, see [LICENSE](LICENSE).

<p align="center">
  <img src="docs/assets/forgeloop-mark.svg" alt="" width="48">&nbsp;&nbsp;<img src="docs/assets/autopilot-mark.svg" alt="" width="48"><br/>
  <sub>Forged locally. Reviewed by you.</sub>
</p>
