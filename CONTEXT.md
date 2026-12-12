# Context and glossary

The shared vocabulary of Forgeloop. Use these words in code, UI copy, issues and commits; if you need a new
concept, add it here. Types live in [`src/shared/domain.ts`](src/shared/domain.ts).

## Who and why

The user is a senior developer who already uses AI daily and wants to **stay in control**: plan the work, delegate
steps to the model that suits them (a subscription CLI, an API key, a local model), review what comes back, and
keep history. The product is not an autonomous agent: judgement stays with the human through gates, and every run is
reproducible and auditable. Everything is local: no server, no account, no telemetry.

Non-goals today: team/cloud sync, a free-form visual flow editor (the Flow view draws the factory and lets you drag a step within its own list, or move it with Alt and an arrow key; it never rewires steps), model tool-calling/MCP (Forgeloop is not
an MCP client; the one internal MCP server only carries a CLI's permission question back to the user, [ADR-0034](docs/adr/0034-cli-command-access.md)),
running steps in isolated git worktrees, Windows, and integrations that need OAuth or are not part of a developer's run loop (calendars, analytics, CRM, payments, automation hubs; [ADR-0083](docs/adr/0083-linear-and-slack-integrations.md)).

## Vocabulary

| Term | Meaning |
| --- | --- |
| **Factory** | A saved, reusable workflow: the task it is for, default provider/model, project context settings, an ordered list of steps, optional budget and schedule. Belongs to exactly one **Project**, chosen when it is created and never changed (copy it to use it elsewhere). Stored one file per factory. |
| **Project** | A saved folder with the settings that belong to it: the files the model sees, where a run works, and the templates suggested for it. Every factory in it uses them live; they are edited only on the project, never on a factory. Stored one file per project; machine-specific, never exported. |
| **Step** | One unit of work in a factory. Kinds: `plan`, `generate`, `review`, `refine`, `test`, `document`, `custom` (all model calls, differing only in default prompt and badge), `command` (shell), `device` (emulator or simulator actions), `pull-request`, `loop`, `parallel`. |
| **Vault** | A folder of Markdown notes (an Obsidian vault) the user added in Settings; a project picks one. Read and written only through `ObsidianVault`: confined, no symlinks, hash-checked writes (ADR-0109). Machine-local, never exported. |
| **Model step** | A step whose output comes from a provider. Has a prompt template, optional system prompt, optional provider/model override. |
| **Command step** | A step that runs a literal shell command in the project folder. Never templated. Output ends with `exit code: N`. |
| **Device target** | Optional `target` on a command step: the browser, Android emulator or iOS simulator it runs against. Prepared only after approval; adds only allow-listed environment names, never changes the command. All three have a driver; iOS simulators need macOS. |
| **Run-the-app step** (kind `device`) | A step that runs the app on one or more platforms: **web** (starts the project's dev server, waits until it answers on loopback, opens it, optional screenshot), **Android** emulator or **iOS** simulator (install, launch, open a link, run UI tests, screenshot, always in that order). Never through a shell on this machine, asks first like a command. Settings: `app` (older steps keep `device`). |
| **App run** | Running a project's app outside any step with the *Run app* button, from the project's own `runApp` settings. Shows Open, Stop and Logs while it runs; the web server stays up until stopped. |
| **Device action** | One thing a device step does on the device. On when its setting is present; a step with none only gets the device ready. Reported as a `device.action` event. |
| **Device lease** | A ready device held by a step (`keep: 'step'`) or by the whole run (`keep: 'run'`). One holder per emulator or simulator; only devices Forgeloop started are shut down. |
| **Loop** | A step containing body steps repeated up to `maxIterations`, stopping early when an output contains `stopWhen`. Does not nest. |
| **Loop end** | `loopEnd` on a loop's step run: why it stopped repeating. `stop-text` (the stop text appeared, in `iterations` passes), `limit` (it did not, so the loop may not have converged) or `completed` (no stop text was set). Shown in the run view. |
| **Parallel group** | A step whose child steps run concurrently; outputs are merged under `### title` headings. Does not nest. |
| **Gate** | A human checkpoint on a step: `before` (approve before it runs) or `after` (approve or edit the output). Command steps get an implicit `before` gate unless the factory is trusted. |
| **Reject & retry** | Rejecting an `after` gate with feedback re-runs the step with `{{feedback}}` and `{{rejected}}` (max 5). |
| **Question round** | A model step with `askQuestions` pauses at its `after` gate with questions, each with the suggested option first and an "Other" answer, and a question may apply only to certain earlier answers (ADR-0064); the answers go back to the model as `{{feedback}}` and it asks again or finishes (ADR-0061). Not a retry. |
| **Condition (`when`)** | Skips a step unless a previous output contains / does not contain / matches text. A skipped step does not fail the run. |
| **Judged condition** | A condition written as a question (`when.op = 'judged'`, or a loop's `stopWhenJudged`), answered with a probability by TypeSafe when the user switched it on. At or above `yesAbove` it is yes, at or below `noBelow` it is no, between is unsure. Unsure or unavailable opens the `condition` gate for a human ([ADR-0066](docs/adr/0066-typesafe-judged-conditions.md)). |
| **Trusted factory** | `trustCommands: true`: command steps run without asking. Never imported, always opt-in. |
| **Run** | One execution of a factory: a frozen copy of the factory, the input, step runs, usage, status. Persisted as `run.json`. |
| **Step run** | The record of one step execution; `path` is unique within the run (`step`, `loop#2/step`, `group/child`). |
| **Run event** | An entry in the append-only audit trail (`events.jsonl`); `seq` is gap-free per run. |
| **Resume** | A new run that reuses the finished prefix of a failed or cancelled run and continues from the first unfinished step. |
| **Provider** | A configured AI backend: `anthropic-api`, `openai-compatible` (OpenAI, Ollama, LM Studio…), `cli` (Claude/Codex/Gemini CLI or any command) or `acp` (any agent that speaks the Agent Client Protocol). |
| **Editor run** | A run started by an ACP client talking to Forgeloop as an agent (`forgeloop-acp`); trigger `acp`, attended, with its gates shown to the editor (ADR-0057). |
| **Preset** | A shipped provider configuration; editable, not deletable. |
| **Provider resolution** | step → run override → factory tier row → factory provider → Settings default → first usable provider; the model comes from the same layers, then the provider's tier table (`resolveStepModel`, ADR-0051). |
| **Model strategy** | Which model each step uses: the factory's `modelStrategy` (`single`, or tiers apply), its preset, and each provider's tier table in Settings. Frozen on each run. |
| **Preset** (model) | Economy, Balanced, Quality or a saved one: it sets each step's tier by kind and names no model. Stored as `factory.modelPreset`; "Custom" is what the steps look like after a hand edit. |
| **Tier table** | A provider's model for each tier (`providerTierModels` in Settings). |
| **Secret** | A provider API key, encrypted per provider; the UI only ever sees `hasSecret`. |
| **Context (`{{files}}`)** | The project tree plus selected files, rendered under a byte budget; the inspector shows exactly what the model gets. |
| **Memory** | Notes (global or per factory) injected as `{{memory}}` within a character budget; steps may save their output. |
| **Artifact** | A file the model proposed in a fenced code block that names its path; applied to the project only after confirmation. |
| **Skill** | A folder with a `SKILL.md` (and optional text references) whose text a model step inlines into its system prompt. Untrusted instructions: never executed, used only after its content hash is trusted. Sources: project, your own (`~/.claude/skills`, off by default), imported (pinned to a GitHub commit). |
| **Skill trust** | The user's decision that one exact skill content (sha256 over everything inlined) may be used without asking. Any change, and every import, resets it. |
| **Template** | A blueprint a factory is created from, shipped or your own, and editable either way: updating a shipped one saves your copy, which replaces it until restored (feature, refactor, debug, review, tests, docs, PR, test-and-fix, parallel review). |
| **Custom template** | A template the user saved from one of their factories (`templates/<id>.json`). Keeps steps, prompts and context settings; never the project folder, trust, schedule, budget or pin. Editable and deletable, unlike shipped ones. |
| **Planner / breakdown** | A model call that turns a goal into proposed steps; command steps are never proposed. |
| **Budget** | Optional `maxCostUsd` / `maxTokens` per factory; exceeding it fails the run. |
| **Pricing** | User-entered USD-per-million-token prices per provider (`*` fallback). Costs are estimates; unpriced steps are excluded. |
| **Schedule** | A per-factory daily or interval trigger. Fires only while the app is open; missed slots are skipped. |
| **Doctor / Setup checklist** | Health checks of providers, CLIs on PATH, git, secret storage and the data folder, each with a fix. |
| **Integration** | An opt-in connection to GitHub, Notion, Linear, Slack or TypeSafe (`settings.integrations`, credential in the secret store). Off by default. |
| **Work item** | A GitHub issue or pull request, a Linear issue or a Notion page, referenced by a validated `WorkItemRef`. Listed in the Work inbox. |
| **Origin** | The work item a run was started from, stored on the run (`{ref, title, url}`); feeds `{{item}}` and is the default publish target. |
| **Publish** | Sending a step's output to GitHub (comment), Linear (comment), Slack (message) or Notion (new page / append). Preview → digest → send; the body is re-derived from the stored run; recorded as `integration.published`. |
| **Request id** | Optional idempotency key on starting a run; the same key returns the same run. |
| **Daily budget** | `dailyBudgetUsd`: new runs are refused once today's estimated cost reaches it. |
| **Allowance / window** | How much of what a provider lets you use is spent, as windows each with its own reset: a subscription's 5-hour and weekly limits (reported by the provider during a run) and the daily limit counted here. `ProviderConfig.billing` says whether a provider is `metered` or a `subscription`. |
| **Archived** | A project, factory or run the user set aside with `archivedAt`: hidden from the sidebar and the default History list, never scheduled, and not deleted. A factory or project can be deleted with its runs kept, archived. Reached from Archived in the sidebar and from History. |
| **Project workflow file** | `.factory/flows/<name>.flow.json`, a factory saved into its project; stable output, imported untrusted. |
| **Watch** | A pull request the user follows. The app polls its checks while it is open; stored in `ci-watches.json` with the SHAs it already handled. |
| **Fix run** | A run started for a failing commit of a watched pull request (trigger `ci`, `requestId = ci-fix:…:<sha>`). It only proposes; applying, committing and pushing are separate confirmed actions. |
| **AI section** | The part of a pull request description between the `forgeloop:begin` / `forgeloop:end` markers. The only part the app ever edits. |
| **Host** | The interface core uses for what only Electron can do (dialogs, keychain, reveal). |
| **Engine host / `host.workspace`** | What the run engine is given by whoever runs it: providers, project text, commands, devices, approvals and events. `host.workspace` is the part that gives an agent staged files, terminals and artifact writes on this machine (ADR-0054); a host without it fails such a run closed. The app supplies it (`engine/node-workspace.ts`). |
| **Bridge** | `window.factory`, the typed, contract-only API the renderer uses. |

## Prompt variables

`{{input}}` task · `{{files}}` project context · `{{vault}}` notes of the project's vault (read-only) · `{{diff}}` uncommitted changes · `{{item}}` the GitHub / Notion / Obsidian item
of the run (text by other people: data, not instructions) · `{{memory}}` · `{{previous}}`
previous output · `{{iteration}}` loop counter · `{{steps.<id>.output}}` · `{{feedback}}` / `{{rejected}}` (retry
only). Rendering is single pass.

## Run lifecycle (short)

`running` → (`awaiting-approval` ↔ `running`)* → `succeeded` | `failed` | `cancelled`. On a crash or quit, runs left
`running` are marked `failed` at next start. Details: [docs/architecture.md §5](docs/architecture.md).

## Where things live

| Looking for | Go to |
| --- | --- |
| The API the UI may use | `src/shared/api.ts` |
| Every persisted shape | `src/shared/domain.ts` |
| Step execution, gates, loops, parallel, cost | `src/core/engine/engine.ts` |
| Run lifecycle, approvals, persistence | `src/core/engine/run-manager.ts` |
| Provider implementations | `src/core/providers/` |
| Path-safety rules | `src/core/artifacts.ts`, `project-files.ts`, `context/project-context.ts`, `skills/safe-fs.ts` |
| Skills (discovery, trust, import, rendering) | `src/core/skills/`, `src/shared/skills.ts` |
| Shell and git execution | `src/core/exec.ts`, `src/core/git.ts` |
| GitHub / Notion (HTTP guard, clients, publishing) | `src/core/integrations/` |
| Workflow files in the project | `src/core/project-flows.ts` |
| What the larger design asks for and what is left | `docs/roadmap-gaps.md` |
| Decisions and rationale | `docs/adr/` |

## Forgeloop Autopilot (second edition)

* **Edition**: a separate app built from this repository (`src/editions/autopilot`). It shares `core` and `shared` and keeps its own rules; the assisted app's rules do not change ([ADR-0093](docs/adr/0093-a-second-edition-in-the-same-repository.md)).
* **Spine**: the fixed steps every task follows, from taking it to writing back. Only the middle is chosen per task.
* **Integration branch**: where an Autopilot task's work starts and where it may merge. It is never a production branch.
* **Production branch**: a branch the person marked as production. The edition never opens a pull request, pushes or merges into one.
* **Blocked**: a task the edition stopped on (fixes ran out, budget, an unanswered question, a missing key). It leaves a comment, a draft pull request and a state in the source, and the queue goes on.
* **Promotion**: an optional, read-only look at whether a merged task reached production, to move it to its last state.
* **Window projection**: the estimate of how much of an allowance window a task will use, and the batch that fits.
