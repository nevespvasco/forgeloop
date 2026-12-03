# AI Factory

A keyboard-first desktop workbench (Linux + macOS) for the way senior developers actually use AI: **plan the
work, delegate steps to models, review and edit what comes back, and keep the context and history.**

You design reusable **factories** (multi-step workflows), point them at a project folder, and run them with
whichever backend suits the task — your Claude API key, your Claude CLI subscription, an OpenAI-compatible
endpoint, or a local model. Human approval gates and review/refine loops keep you in control.

* **Multi-step orchestration** with live status, per-step provider/model overrides, approval gates, review ↔ refine loops,
  conditional steps, parallel groups, reject-with-feedback retries, and resume from the failed step
* **Run your tests in the loop**: command steps run a shell command in the project (always behind an approval unless
  you trust the factory), so *generate → test → fix* loops work end to end
* **Cost and budgets**: per-provider price lists, estimated cost per step and run, and a token/cost budget that stops a run
* **Git-aware**: branch and changes at a glance, real diffs before overwriting a file, commit the files a run applied,
  and a `{{diff}}` variable for review workflows
* **GitHub and Notion** (opt-in): a **Work** inbox with your review requests, assigned issues, pull requests and a Notion
  board; start a factory *from* an item (`{{item}}` carries the description, comments and the pull request diff) and send
  the result back as a comment or a Notion page, after you confirm exactly what will be sent
* **Workflows as files**: save a factory into the project (`.factory/flows/`) so it travels with the code through git
* **Schedules**: run a factory daily or every N minutes while the app is open
* **Setup checklist** that checks your providers, CLIs, git and secret storage
* **Backend flexibility**: Claude API (bring your own key), Claude CLI / Codex CLI / Gemini CLI / any CLI, OpenAI-compatible (OpenAI, Ollama, LM Studio, OpenRouter…)
* **Secure credentials**: keys are encrypted with the OS keychain and never reach the UI
* **Project awareness**: a context inspector shows exactly which files the model receives
* **Memory** across steps and runs (global or per factory)
* **AI-assisted task breakdown**: describe a goal, get proposed steps
* **Apply results safely**: code blocks that name a file can be written into the project after confirmation
* **History and audit trail**: frozen workflow, rendered prompts, outputs, tokens, cost, gap-free event log; full-text search, re-run and export
* **Templates**: feature, refactor, debug, code review, tests, documentation, PR description, test-and-fix loop, parallel review
* **Export / import** workflows as JSON (no secrets, no local paths)
* Dark by default, light/system themes, command palette, shortcuts everywhere

## Install

Download the latest build from the [Releases](../../releases) page:

| OS | File |
| --- | --- |
| Linux | `AI Factory-<version>-linux-x86_64.AppImage` (`chmod +x`, then run) or the `.deb` |
| macOS | `AI Factory-<version>-mac-arm64.dmg` / `-x64.dmg`. Builds are unsigned unless the release was signed: first launch via right-click → **Open**. |

## First run

1. Open **Settings → Providers**.
2. Pick one:
   * **Claude API** — paste your Anthropic API key, press **Test connection**.
   * **Claude CLI** — install and log in to `claude` once in a terminal; nothing else to configure.
   * **OpenAI / Local model** — enable it, set the base URL and model (no key needed for local servers).
3. Go to **Templates** and choose *Implement a feature*. The first thing the new factory asks for is your **project
   folder**: pick it and you see exactly what the steps will receive as `{{files}}`. Without one, `{{files}}` steps and
   command steps fail, `{{diff}}` is empty and proposed files cannot be applied; choose **Skip for now** if the factory
   does not need your code, and set it later on the **Context** tab (next to **Run**).
4. On the **Run** tab describe the task and press <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Enter</kbd>. If a step needs the
   project and no folder is set, the Run tab says so and offers **Choose folder…** before the run starts.

## Concepts

| Concept | What it is |
| --- | --- |
| Factory | A saved workflow: provider defaults, project context settings and ordered steps. |
| Step | One model call: prompt, optional system prompt, optional provider/model override, optional gate. |
| Model strategy | Which provider and model each kind of step uses (plan, generate, review…), in Settings → Models and per factory. |
| Gate | Pause **before** a step (approve the prompt) or **after** it (approve or edit the output). |
| Loop | A group of steps repeated until a stop phrase appears or the iteration cap is hit (e.g. review ↔ refine). |
| Parallel group | Child steps that run at the same time; their outputs are merged under headings. |
| Command step | Runs a literal shell command in the project folder instead of calling a model. Output ends with `exit code: N`. |
| Condition | `when` on any step: skip it unless a previous output contains / does not contain / matches some text. |
| Run | One execution; stored with a frozen copy of the factory, rendered prompts, outputs, usage and audit events. |
| Memory | Notes injected as `{{memory}}`. Steps can save their output; you can curate entries. |
| Work item | A GitHub issue or pull request, or a Notion page. Start a run from one; the run remembers it as its **origin**. |
| Publish | Send a finished step's output back: a GitHub comment, a new Notion page, or text appended to a Notion page. Always previewed first. |

Prompt variables: `{{input}}` the task, `{{files}}` project context, `{{diff}}` uncommitted changes in the project,
`{{item}}` the GitHub / Notion item the run was started from, `{{memory}}`, `{{previous}}` previous output, `{{iteration}}`, `{{steps.<id>.output}}`. After a reviewer rejects an
output with **Reject & retry**, the step runs again with `{{feedback}}` and `{{rejected}}`.

### Models per step kind

Each kind of step can use its own provider and model: for example a strong model to plan and review, a balanced one to
write and fix code, and a fast cheap one for docs.

* **Settings → Models** sets this for every factory. **Apply recommended…** fills it from the providers you have
  enabled (with the Claude CLI: `opus` to plan and review, `sonnet` to generate, refine and test, `haiku` for docs; with
  the Claude API the matching full model ids). It shows exactly what it will set and changes nothing until you confirm;
  kinds it has no provider for stay on the default.
* **Design tab → Model strategy** picks *Single model* (every step uses the factory default) or *By step kind*, can map
  kinds for this factory only, and lists, for each step, the provider · model it will use and why.
* Order, most specific first: the step's own override, the provider chosen when starting the run, the factory's kind
  mapping, the kind mapping in Settings, the factory default, the app default. A mapping whose provider was deleted or
  disabled is skipped, and the run says so.
* Every run keeps a copy of the mapping it used and records the provider, model and reason for each step (hover the
  model on a step, or see the audit trail). Resume and re-run use the same models even if Settings changed since.

### Command steps and trust

A command step runs exactly the text you wrote, with `/bin/sh -c` in the project folder, with a minimal environment
(no API keys or other app secrets). The command is never templated, so model output cannot change it. Unless the
factory has **Trust commands** switched on, the run pauses and shows the command for your approval first. Imported
factories always start untrusted and with their schedule disabled. Commands are not sandboxed beyond that: they can do
anything your user can, so read them before approving.

### Skills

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

### Costs

Hosted providers ship without prices because they change. Enter your own in **Settings → Providers → Pricing** (USD per
million tokens, `*` as a fallback). Costs are estimates and steps without a price are left out of the total. A factory
budget (max cost and/or max tokens) fails the run once it is exceeded.

### Schedules

A factory can run daily at a set time or every N minutes. Schedules only fire while AI Factory is open; runs missed
while it was closed are skipped, and a scheduled run that reaches a command gate waits for you.

To let a model propose files, instruct it to fence each file with its path, e.g. ` ```ts file=src/x.ts `. The Run
view then offers **Apply to project** with a create/overwrite confirmation. Shipped templates already do this.

### GitHub and Notion

Everything here is **off until you switch it on** in *Settings → Integrations*; while off, nothing is contacted.

1. **Connect.** GitHub: create a *fine-grained personal access token* limited to the repositories you work in, with
   only **Issues** and **Pull requests** read/write (plus **Checks** and **Actions** read for
   [pull request checks](#pull-request-checks-fixes-and-descriptions)), and paste it (it goes into your keychain and is never shown again).
   Or choose *GitHub CLI login* to reuse `gh` (nothing is stored). GitHub Enterprise: set the API URL to
   A row of stage cards across the top of the run shows every step left to right: what finished, what is running
   or waiting for you, how long each took and the model each uses (dashed when the step has not started yet).
   Click a card to open that step's output below.
   `https://<host>/api/v3`; if your organisation uses SSO, authorise the token for it. Notion: create an *internal
   integration*, paste its token, and add it under **Connections** on the pages and the board database you want it to see.
   Press **Test connection**: it shows the account and warns about over-broad classic tokens.
2. **Pick something to work on.** *Work → Inbox* lists what needs you (review requests, assigned issues, your open pull
   requests, mentions, the Notion board). You can also paste a GitHub or Notion link. The detail pane shows the
   description, the comments and, for a pull request, the checks and the diff, plus the exact `{{item}}` text.
3. **Run a factory on it.** The *Review a pull request* and *Work on an issue* templates are made for this; any factory
   can use `{{item}}`. Starting the same item twice by accident does not start two runs.
4. **Send the result back.** On a finished step choose **Send to…**: a comment on the pull request or issue, a new Notion
   page under the parent you configured, or text appended to a page. You see the destination and the exact text first;
   what is sent is re-derived from the stored run, so nothing can change it between the preview and the send. Each send
   is recorded in the run's audit trail.

#### Pull request checks, fixes and descriptions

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
  `<!-- ai-factory:begin sha=… -->` and `<!-- ai-factory:end -->`. When new commits land the panel says the section is out
  of date; **Draft a new one** runs the *Refresh the PR description* workflow, then **Send to… → Update the AI section**
  shows the whole resulting description first. Only the marked section is edited; what people wrote is never changed, and
  if someone edits the description after your preview, the update is refused.

Extra token permissions (fine-grained token): **Checks: read** (check runs and statuses), **Actions: read** (logs of failed
jobs) and **Pull requests: write** (already needed for comments, also used for the description). Pushing needs none: it uses
your own git credentials. Design and limits: [ADR-0021](docs/adr/0021-pushing-a-fix-to-the-pull-request-branch.md),
[ADR-0022](docs/adr/0022-following-pull-request-checks-and-proposing-fixes.md),
[ADR-0023](docs/adr/0023-the-ai-section-of-a-pull-request-description.md).

Text from issues, pull requests and pages was written by other people; it is passed to the model as data and the shipped
templates say so, but still read what you approve. A *daily budget* (Settings → General) refuses new runs once the day's
estimated cost is reached. Details and limits: [ADR-0016](docs/adr/0016-github-and-notion-integrations.md); what is not
built yet: [docs/roadmap-gaps.md](docs/roadmap-gaps.md).

### Workflows in the project

*Save into project* (on a factory's Design tab, when it has a project folder) writes `.factory/flows/<name>.flow.json`
(stable output, so git diffs show only real changes). *Import from project folder…* (in the import menu) lists those
files with any problems (line and path) and imports them like any import: untrusted commands, schedule off ([ADR-0018](docs/adr/0018-workflows-as-files-in-the-project.md)).

## Keyboard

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

## Develop

Requirements: Node.js ≥ 22 (24 recommended) and npm. On Linux, a desktop session for `npm run dev`.

```bash
npm install
npm run dev          # Electron with hot reload
npm run dev:ui       # renderer only in a normal browser, backed by an in-memory mock API
npm test             # unit + integration tests (no Electron needed)
npm run e2e          # launches the built app in Electron and drives the real UI (needs a display or xvfb-run)
npm run typecheck
npm run build        # production bundles into out/
```

### Package

```bash
npm run dist:linux   # AppImage + deb  → release/   (run on Linux)
npm run dist:mac     # dmg + zip       → release/   (run on macOS)
npm run pack         # unpacked app for the current OS, fast smoke test
```

macOS signing/notarization is optional; see [docs/releasing.md](docs/releasing.md).
Tagging `vX.Y.Z` runs `.github/workflows/release.yml`, which builds both platforms and attaches the artifacts.

## Architecture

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

## Data and privacy

Everything is stored locally under the app's user-data folder (`Settings → About` shows the path). There is no
telemetry and no account. The app contacts only the model endpoints you configure and, if you switch them on, the
GitHub and Notion addresses in *Settings → Integrations* (it reads when you open the inbox or an item, polls only the pull
requests you chose to follow and only while the app is open, and writes only after you confirm a preview). CLI providers run the commands you configure, inside the project folder.

## License

MIT — see [LICENSE](LICENSE).
