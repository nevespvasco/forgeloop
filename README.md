<p align="center">
  <img src="docs/assets/forgeloop-banner.svg" alt="Forgeloop: plan it, delegate it, review it, loop until it's right" width="100%">
</p>

<p align="center">
  <a href="https://github.com/nevespvasco/forgeloop/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/nevespvasco/forgeloop/ci.yml?branch=main&style=flat-square&label=ci&labelColor=141312"></a>
  <a href="https://github.com/nevespvasco/forgeloop/releases"><img alt="Release" src="https://img.shields.io/github/v/release/nevespvasco/forgeloop?style=flat-square&color=f08a46&labelColor=141312&include_prereleases"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platform-linux%20%C2%B7%20macos-edebe7?style=flat-square&labelColor=141312">
  <img alt="Local-first" src="https://img.shields.io/badge/local--first-no%20account%20%C2%B7%20no%20telemetry-5cc08f?style=flat-square&labelColor=141312">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-a9a49d?style=flat-square&labelColor=141312"></a>
</p>

<p align="center">
  <a href="#-install"><b>Install</b></a> ·
  <a href="#-quick-start"><b>Quick start</b></a> ·
  <a href="#-concepts"><b>Concepts</b></a> ·
  <a href="#-guides"><b>Guides</b></a> ·
  <a href="#-keyboard"><b>Keyboard</b></a> ·
  <a href="#-develop"><b>Develop</b></a> ·
  <a href="docs/architecture.md"><b>Architecture</b></a>
</p>

---

**Forgeloop** is a keyboard-first desktop workbench (Linux + macOS) for the way senior developers actually use AI:
**plan the work, delegate steps to models, review and edit what comes back, and keep the context and history.**

You design reusable **factories**: multi-step workflows that you point at a project folder and run with whichever
backend suits the task: your Claude API key, your Claude CLI subscription, an OpenAI-compatible endpoint, or a local
model. Approval gates and review ↔ refine loops keep a human in charge of every step that matters.

> [!NOTE]
> Forgeloop was previously called **AI Factory**. Upgrading keeps everything: on the first start your data folder is
> copied over (the old one is left in place), saved keys keep working, and workflow files and pull request descriptions
> written under the old name are still read. Details in [ADR-0026](docs/adr/0026-renaming-the-app-to-forgeloop.md).

## ✦ The loop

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

The mark says the same thing: an orange **loop** of work passing through its **stations**, a white **gate** where it
stops for you before it closes, and the **spark** of model output glowing at the centre of the forge.

## ✦ Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>🔁 Orchestrate</h4>
      Multi-step workflows with live status, per-step provider/model overrides, approval gates, review ↔ refine
      loops, conditional steps, parallel groups, reject-with-feedback retries and resume from the failed step.
      <br/><br/>
      <b>Tests in the loop:</b> command steps run a shell command in the project, so
      <i>generate → test → fix</i> works end to end.
    </td>
    <td width="50%" valign="top">
      <h4>🛂 Stay in control</h4>
      Gates before a step (approve the prompt) or after it (approve or edit the output). Commands pause for approval
      unless you trust the factory. Proposed files are written only after a create/overwrite confirmation.
      <br/><br/>
      <b>Budgets:</b> per-provider price lists, tokens and cost per step and run, token/cost caps per run, and daily limits (cost or tokens, all providers or per provider) with a warning before a run that would pass one.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h4>🌿 Git-aware</h4>
      Branch and changes at a glance, real diffs before overwriting a file, commit the files a run applied, and a
      <code>{{diff}}</code> variable for review workflows. Save a factory into the project
      (<code>.factory/flows/</code>) so it travels with the code.
    </td>
    <td valign="top">
      <h4>📬 GitHub &amp; Notion <sub>(opt-in)</sub></h4>
      A <b>Work</b> inbox with review requests, assigned issues, pull requests and a Notion board. Start a run
      <i>from</i> an item, follow pull request checks, propose CI fixes, and send results back only after you preview
      exactly what will be sent.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h4>🧠 Any model, the right one per step</h4>
      Claude API (bring your own key), Claude / Codex / Gemini / any CLI, OpenAI-compatible endpoints (OpenAI, Ollama,
      LM Studio, OpenRouter…). Map a strong model to planning and review and a fast one to docs.
    </td>
    <td valign="top">
      <h4>📜 Remember everything</h4>
      Frozen workflow, rendered prompts, outputs, tokens, cost and a gap-free audit log for every run. Full-text
      search, re-run, export. <b>Memory</b> across steps and runs, and a context inspector that shows exactly which
      files the model receives.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h4>🧩 Start fast</h4>
      Templates for features, refactors, debugging, code review, tests, docs, PR descriptions, test-and-fix loops and
      parallel review, plus your own: save any factory as a template. Describe a goal and get proposed steps. Run on a
      schedule while the app is open.
    </td>
    <td valign="top">
      <h4>🔐 Private by design</h4>
      Local-first: no server, no account, no telemetry. Keys are encrypted with the OS keychain and never reach the UI.
      Exports carry no secrets and no local paths. Dark by default, command palette, shortcuts everywhere.
    </td>
  </tr>
</table>

## ⬇ Install

Download the latest build from the [Releases](https://github.com/nevespvasco/forgeloop/releases) page:

| OS | File |
| --- | --- |
| 🐧 Linux | `…-linux-x86_64.AppImage` (`chmod +x`, then run) or the `.deb` |
| 🍎 macOS | `…-mac-arm64.dmg` / `…-mac-x64.dmg`. Builds are unsigned unless the release was signed: first launch via right-click → **Open**. |

The AppImage needs FUSE 2. If it stops with `error loading libfuse.so.2` (recent Ubuntu releases do not ship it), install
`libfuse2` (`libfuse2t64` on Ubuntu 24.04), use the `.deb`, or start it with `APPIMAGE_EXTRACT_AND_RUN=1`, which works
without FUSE but unpacks the app on every start (about one second slower to open).

## 🚀 Quick start

1. Open **Settings → Providers**. The list holds the providers you have added (Claude API and Claude CLI to start);
   **Add provider** offers the shipped ones you have not added yet (Codex CLI, Gemini CLI, OpenAI API, a local model),
   then custom API and CLI entries. A shipped provider you remove goes back to that menu. **Settings → General →
   Default provider** lists exactly the providers in this list.
   * **Claude API**: paste your Anthropic API key, press **Test connection**.
   * **Claude CLI**: install and log in to `claude` once in a terminal; nothing else to configure. On runs you start
     yourself in a factory with a project folder it edits files directly (the run shows **Edits files**; review them in
     the Git panel). Scheduled and CI runs only propose files. Empty **Arguments that allow editing** in the provider's
     settings to keep it read-only.
     By default it may not run shell commands (your tests, `pnpm`, `sed`). Under **Command access** in the provider's
     settings choose **Allowed commands** (a list you edit, with suggestions from the project) or **Everything**; a factory
     can override this under **Safety and budget** on its Design tab. Commands on the **Always ask first** list (`git push`, `rm -rf`, `sudo`, … edit it
     freely) pause the step and wait for your Allow or Deny, at every level. Turn on **Also on CI and scheduled runs** in a
     factory only if you trust everyone who can open a pull request: those runs read text other people write.
   * **OpenAI / Local model**: add it, set the base URL and model (no key needed for local servers).
2. Go to **Templates** and choose *Implement a feature*. The new factory first asks for your **project folder**: pick
   it and you see exactly what the steps will receive as `{{files}}`. Without one, `{{files}}` steps and command steps
   fail, `{{diff}}` is empty and proposed files cannot be applied; choose **Skip for now** if the factory does not need
   your code, and set it later on the **Context** tab (next to **Run**).
   Files that never reach the model (dependency and build folders, lockfiles, binaries and credential files such as
   `.env`) are listed in **Settings → Context**; a factory can switch single entries off on its Context tab.
   The Context tab's file list has a search box (name, path or glob) and a refresh button, and its Git panel can pull
   (fast-forward) the current branch from a remote branch you choose, such as `origin/develop`.
   To reuse a workflow you built, open its actions menu and choose **Save as template…**. It then shows up under
   **Your templates** on the Templates page, where you can edit its name, description and group or delete it.
   A template keeps the steps, prompts and context settings. It does not keep the project folder, command trust, the
   schedule, the budget or the pin, so a factory made from it always starts untrusted and unscheduled. Provider and
   model choices on steps are kept, and cleared if that provider no longer exists.
3. On the **Run** tab describe the task and press <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Enter</kbd>. If a step needs the
   project and no folder is set, the Run tab says so and offers **Choose folder…** before the run starts.
   A row of stage cards across the top of the run shows every step left to right: what finished, what is running
   or waiting for you, how long each took and the model each uses (dashed when the step has not started yet).
   Click a card to open that step's output below.

## 📖 Concepts

| Concept | What it is |
| --- | --- |
| **Factory** | A saved workflow: provider defaults, project context settings and ordered steps. |
| **Step** | One model call: prompt, optional system prompt, optional provider/model override, optional gate. |
| **Model strategy** | Which provider and model each kind of step uses (plan, generate, review…), in Settings → Models and per factory. |
| **Gate** | Pause **before** a step (approve the prompt) or **after** it (approve or edit the output). |
| **Loop** | A group of steps repeated until a stop phrase appears or the iteration cap is hit (e.g. review ↔ refine). |
| **Parallel group** | Child steps that run at the same time; their outputs are merged under headings. |
| **Command step** | Runs a literal shell command in the project folder instead of calling a model. Output ends with `exit code: N`. |
| **Pull request step** | Commits what the run changed, pushes the branch and opens a pull request on GitHub. Always shows you everything and asks first. |
| **Workspace** | Where a run works: the project folder, a new branch there, or a new branch in its own git worktree. Made before the first step. |
| **Condition** | `when` on any step: skip it unless a previous output contains / does not contain / matches some text. |
| **Run** | One execution; stored with a frozen copy of the factory, rendered prompts, outputs, usage and audit events. |
| **Memory** | Notes injected as `{{memory}}`. Steps can save their output; you can curate entries. |
| **Work item** | A GitHub issue or pull request, or a Notion page. Start a run from one; the run remembers it as its **origin**. |
| **Publish** | Send a finished step's output back: a GitHub comment, a new Notion page, or text appended to a Notion page. Always previewed first. |

**Prompt variables**

| Variable | Expands to |
| --- | --- |
| `{{input}}` | The task you typed |
| `{{files}}` | Project context (the files the context inspector shows) |
| `{{diff}}` | Uncommitted changes in the project |
| `{{item}}` | The GitHub / Notion item the run was started from |
| `{{memory}}` | Memory entries |
| `{{previous}}` · `{{steps.<id>.output}}` | The previous output · a specific step's output |
| `{{iteration}}` | The current loop iteration |
| `{{feedback}}` · `{{rejected}}` | After **Reject & retry**: the reviewer's feedback and the rejected output |

## 🛠 Guides

<details>
<summary><b>Models per step kind</b></summary>

Each kind of step can use its own provider and model: for example a strong model to plan and review, a balanced one to
write and fix code, and a fast cheap one for docs.

* **Settings → Models** sets this for every factory. **Apply recommended…** fills it from the providers you have
  added and enabled, choosing for each kind the provider whose models fit it best (most capable to plan and review,
  balanced to generate, refine and test, fast for docs; the tier is read from each model's name, with `opus` / `sonnet` /
  `haiku` for the Claude CLI). With one ready provider it gets every kind; with several, ties go to your default
  provider. A provider that lists no models uses its own default. It shows exactly what it will set and changes nothing
  until you confirm.
* **Design tab → Model strategy** picks *Single model* (every step uses the factory default) or *By step kind*, can map
  kinds for this factory only, and lists, for each step, the provider · model it will use and why.
* Order, most specific first: the step's own override, the provider chosen when starting the run, the factory's kind
  mapping, the kind mapping in Settings, the factory default, the app default. A mapping whose provider was deleted or
  disabled is skipped, and the run says so.
* Every run keeps a copy of the mapping it used and records the provider, model and reason for each step (hover the
  model on a step, or see the audit trail). Resume and re-run use the same models even if Settings changed since.

</details>

<details>
<summary><b>Command steps and trust</b></summary>

A command step runs exactly the text you wrote, with `/bin/sh -c` in the project folder, with a minimal environment
(no API keys or other app secrets). The command is never templated, so model output cannot change it. Unless the
factory has **Trust commands** switched on, the run pauses and shows the command for your approval first. Imported
factories always start untrusted and with their schedule disabled.

> [!WARNING]
> Commands are not sandboxed beyond that: they can do anything your user can, so read them before approving.

</details>

<details>
<summary><b>Opening a pull request from a factory</b></summary>

End a factory with a **Pull request** step (*Add step → Pull request*). When the run reaches it, it works out what it
would do and **asks you first, always**, even when the factory trusts commands: the repository, the branch it will
create or push, the files it will commit, the title and the description. Approve, and it commits exactly those files,
pushes the branch and opens the pull request (a draft by default); reject, and nothing was written. If a file changes
between your approval and the commit, it stops instead. If the branch already has an open pull request, it pushes to it
and reports it instead of opening a second one.

* **Who writes the title and description.** *Templates* (the title, and a description that defaults to the previous
  step's output; `{{steps.<id>.output}}` works, so a command step can supply the text) or *a model*: the step's prompt
  writes it, the first line is the title, and a **skill** added to the step can bring its own template or way of writing
  it. To choose between the two by situation, put the same step twice with a **Condition** on each.
* **Where the run works** (*Context → Where a run works*): *the project folder* (default), *a new branch*, or *a new
  worktree* in a folder you choose, so your own checkout is never touched. The branch name comes from a pattern
  (`{factory}`, `{item}`, `{date}`, `{run}`). Leave it on the project folder when a skill or command step already makes
  its own branch or worktree, and give the pull request step that branch (*Push this branch instead*).
* **What it needs.** A project folder that is a git repository with a remote on GitHub, the GitHub integration switched
  on, and a token with **Pull requests: write**, which comments already need. Pushing uses your own git credentials and
  hooks. Forks are not supported. Worktrees are not removed for you; delete the folder and run `git worktree prune`.

Design and limits: [ADR-0033](docs/adr/0033-opening-a-pull-request-from-a-run.md).

</details>

<details>
<summary><b>Applying proposed files</b></summary>

To let a model propose files, instruct it to fence each file with its path, e.g. ` ```ts file=src/x.ts `. The Run
view then offers **Apply to project** with a create/overwrite confirmation. Shipped templates already do this. What is
written is re-derived from the stored run, never from what the screen sends back.

</details>

<details>
<summary><b>Skills</b></summary>

A **skill** is a folder with a `SKILL.md` (name and description in the frontmatter) and, optionally, reference
documents. A model step can use skills: their text is added to the step's system prompt, so a Code review step can
follow a security-audit method. Skills are found in your project (`.factory/skills`, plus `.claude/skills` and
`.agents/skills` for compatibility), in your own `~/.claude/skills` (**off by default**; allow them in Settings → Skills
or per factory), and in skills you **import from a GitHub link** (Settings → Skills; pinned to a commit, previewed
before anything is saved, never updated automatically; needs the GitHub connection).

Skills are treated as untrusted text. Nothing in a skill folder is ever run (scripts and validators are listed as
"not loaded"), a skill is used without asking only after you **trust its exact content**, and a step that uses a skill
you have not trusted pauses for approval, like an untrusted command. Changing any file in the skill, or importing it
again, asks again. Each use is recorded in the audit trail (`skill.used`, with the content hash), exports carry skill
names but never content, and the text added per step is capped (Settings → Skills → budget). The Code review and
Parallel review templates offer "Use a security skill if one is available"; the app only ever suggests, you choose.

</details>

<details>
<summary><b>Costs and budgets</b></summary>

Hosted providers ship without prices because they change. Enter your own in **Settings → Providers → Pricing** (USD per
million tokens, `*` as a fallback). Costs are estimates and steps without a price are left out of the total. The run
view shows tokens (in and out) and cost per step and per run; History shows the cost.

A factory budget (max cost and/or max tokens) fails the run once it is exceeded.

*Daily limits* cap a whole day, counted from local midnight, in USD and/or in tokens. Tokens count whether or not a
provider is priced, so they also work for a CLI on a subscription.

* **All providers together:** Settings → General → Daily limits, which also shows today's use against each limit.
* **One provider:** Settings → Providers → *provider* → Daily limits.

A new run is refused when a limit it would use is already reached. A provider's limit only blocks runs that call that
provider. Before you press Run, the Run tab estimates the next run from that factory's recent runs: it warns (and asks
to confirm) when a typical run would pass a limit, and notes when only the costliest recent run would. A run in
progress is never stopped by a daily limit.

</details>

<details>
<summary><b>Schedules</b></summary>

A factory can run daily at a set time or every N minutes. Schedules only fire while Forgeloop is open; runs missed while
it was closed are skipped, and a scheduled run that reaches a command gate waits for you.

</details>

<details>
<summary><b>Workflows in the project</b></summary>

*Save into project* (on a factory's Design tab, when it has a project folder) writes `.factory/flows/<name>.flow.json`
(stable output, so git diffs show only real changes). *Import from project folder…* (in the import menu) lists those
files with any problems (line and path) and imports them like any import: untrusted commands, schedule off
([ADR-0018](docs/adr/0018-workflows-as-files-in-the-project.md)).

</details>

<details>
<summary><b>GitHub and Notion</b></summary>

Everything here is **off until you switch it on** in *Settings → Integrations*; while off, nothing is contacted.

1. **Connect.** GitHub: create a *fine-grained personal access token* limited to the repositories you work in, with
   only **Issues** and **Pull requests** read/write (plus **Checks** and **Actions** read for pull request checks), and
   paste it (it goes into your keychain and is never shown again). Or choose *GitHub CLI login* to reuse `gh` (nothing
   is stored). GitHub Enterprise: set the API URL to `https://<host>/api/v3`; if your organisation uses SSO, authorise
   the token for it. Notion: create an *internal integration*, paste its token, and add it under **Connections** on the
   pages and the board database you want it to see. Press **Test connection**: it shows the account and warns about
   over-broad classic tokens.
2. **Pick something to work on.** *Work → Inbox* lists what needs you (review requests, assigned issues, your open pull
   requests, mentions, the Notion board). You can also paste a GitHub or Notion link. The detail pane shows the
   description, the comments and, for a pull request, the checks and the diff, plus the exact `{{item}}` text.
3. **Run a factory on it.** The *Review a pull request* and *Work on an issue* templates are made for this; any factory
   can use `{{item}}`. Starting the same item twice by accident does not start two runs.
4. **Send the result back.** On a finished step choose **Send to…**: a comment on the pull request or issue, a new Notion
   page under the parent you configured, or text appended to a page. You see the destination and the exact text first;
   what is sent is re-derived from the stored run, so nothing can change it between the preview and the send. Each send
   is recorded in the run's audit trail.

Text from issues, pull requests and pages was written by other people; it is passed to the model as data and the shipped
templates say so, but still read what you approve. Details and limits:
[ADR-0016](docs/adr/0016-github-and-notion-integrations.md); what is not built yet:
[docs/roadmap-gaps.md](docs/roadmap-gaps.md).

</details>

<details>
<summary><b>Pull request checks, fixes and descriptions</b></summary>

Open a pull request in *Work* and press **Follow checks** (first switch on *Follow pull request checks* in *Settings →
Integrations → GitHub*). While the app is open it looks at the pull request's checks every minute or so (every five
once they have settled), using conditional requests, and shows each check run with its result. Nothing runs when the
app is closed, and only pull requests you follow are polled.

* **Fix failing checks (off by default).** Turn on *Allow fixing failing checks*, choose a workflow made from the
  *Fix failing CI* template, and switch on *Propose a fix when checks fail* for the pull request. When a followed pull
  request's checks fail, it starts **one run per failing commit** with the failure logs as input, up to a few attempts
  per pull request, counted against your daily budget. The run only *proposes*: it stops at an approval gate, and you
  still apply the files, commit and push yourself (**Push the fix** asks first, never forces, and uses your own git
  credentials). Logs are treated as hostile: capped, secrets scrubbed, passed as data, never put into a command. Command
  steps keep their usual approval. The project folder of the fix workflow must be on the pull request's branch.
* **Keep the description current.** The AI-written part of a description lives between
  `<!-- forgeloop:begin sha=… -->` and `<!-- forgeloop:end -->` (sections with the older `ai-factory:` markers are
  recognised and rewritten). When new commits land the panel says the section is out
  of date; **Draft a new one** runs the *Refresh the PR description* workflow, then **Send to… → Update the AI section**
  shows the whole resulting description first. Only the marked section is edited; what people wrote is never changed, and
  if someone edits the description after your preview, the update is refused.

Extra token permissions (fine-grained token): **Checks: read** (check runs and statuses), **Actions: read** (logs of failed
jobs) and **Pull requests: write** (already needed for comments, also used for the description). Pushing needs none: it uses
your own git credentials (a factory's **Pull request** step uses the same permission, see *Opening a pull request from a factory*). Design and limits: [ADR-0021](docs/adr/0021-pushing-a-fix-to-the-pull-request-branch.md),
[ADR-0022](docs/adr/0022-following-pull-request-checks-and-proposing-fixes.md),
[ADR-0023](docs/adr/0023-the-ai-section-of-a-pull-request-description.md).

</details>

## ⌨ Keyboard

| Keys | Action |
| --- | --- |
| <kbd>Ctrl/⌘</kbd>+<kbd>K</kbd> | Command palette (every action, factory, run and page) |
| <kbd>Ctrl/⌘</kbd>+<kbd>N</kbd> | New factory |
| <kbd>Ctrl/⌘</kbd>+<kbd>Enter</kbd> | Run the current factory |
| <kbd>Ctrl/⌘</kbd>+<kbd>1</kbd>…<kbd>5</kbd> | Go to Factories, History, Templates, Memory, Settings |
| <kbd>Ctrl/⌘</kbd>+<kbd>6</kbd> | Go to Work (GitHub / Notion inbox and runs board) |
| <kbd>Ctrl/⌘</kbd>+<kbd>,</kbd> | Settings |
| <kbd>Ctrl/⌘</kbd>+<kbd>B</kbd> | Toggle sidebar |
| <kbd>/</kbd> | Focus search |
| <kbd>?</kbd> | Shortcut cheat sheet |
| <kbd>Esc</kbd> | Close dialog / palette |

## 🧪 Develop

Requirements: Node.js ≥ 22 (24 recommended) and npm. On Linux, a desktop session for `npm run dev`.

```bash
npm install
npm run dev          # Electron with hot reload
npm run dev:ui       # renderer only in a normal browser, backed by an in-memory mock API
npm test             # unit + integration tests (no Electron needed)
npm run check        # typecheck + tests: run before every commit
npm run e2e          # launches the built app in Electron and drives the real UI (needs a display or xvfb-run)
npm run build        # production bundles into out/
```

**Package**

```bash
npm run dist:linux   # AppImage + deb  → release/   (run on Linux)
npm run dist:mac     # dmg + zip       → release/   (run on macOS)
npm run pack         # unpacked app for the current OS, fast smoke test
```

macOS signing/notarization is optional; see [docs/releasing.md](docs/releasing.md).
Tagging `vX.Y.Z` runs `.github/workflows/release.yml`, which builds both platforms and attaches the artifacts.

## 🏗 Architecture

```
src/shared    domain model (Zod), typed IPC contract, template renderer, artifact parser
src/core      providers, workflow engine, run manager, stores, project context, memory, planner (no Electron)
src/main      window, menu, dialogs, keychain cipher, IPC dispatcher
src/preload   typed window.factory bridge
src/renderer  React UI
```

Read [docs/architecture.md](docs/architecture.md) for the stack rationale, run lifecycle, provider resolution,
credential handling, file-safety rules and extension points.

| Doc | For |
| --- | --- |
| [CONTEXT.md](CONTEXT.md) | Glossary and product context |
| [docs/adr](docs/adr/README.md) | Architecture decision records: why it is built this way |
| [AGENTS.md](AGENTS.md) | Instructions for AI coding agents and quick contributor orientation |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Ground rules, workflow, how to add templates/providers/step kinds |
| [SECURITY.md](SECURITY.md) | Threat model and how to report a vulnerability |
| [docs/releasing.md](docs/releasing.md) | Cutting releases, macOS signing |
| [CHANGELOG.md](CHANGELOG.md) | What changed |

## 🔒 Data and privacy

Everything is stored locally under the app's user-data folder (*Settings → About* shows the path). There is no
telemetry and no account. The app contacts only the model endpoints you configure and, if you switch them on, the
GitHub and Notion addresses in *Settings → Integrations*: it reads when you open the inbox or an item, polls only the
pull requests you chose to follow and only while the app is open, and writes only after you confirm a preview. CLI
providers run the commands you configure, inside the project folder.

## 📄 License

MIT, see [LICENSE](LICENSE).

<p align="center">
  <img src="docs/assets/forgeloop-mark.svg" alt="" width="56"><br/>
  <sub>Forged locally. Reviewed by you.</sub>
</p>
