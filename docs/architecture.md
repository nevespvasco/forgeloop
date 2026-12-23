# Architecture

This document explains how Forgeloop is built, why, and where to extend it.

## 1. Stack and why

| Concern | Choice | Reason |
| --- | --- | --- |
| Shell | **Electron** | The product spends its life spawning CLIs, streaming from APIs and touching the user's project folder. Running that in Node, in the same language as the UI, avoids a second language/toolchain and an IPC bridge to a native sidecar. Electron also gives first-class OS keychain access (`safeStorage`) on macOS and Linux and identical rendering on both. A Tauri shell would be ~10× smaller on disk but would need a Rust sidecar for the same job and ships a different WebView per OS. For a developer tool installed once, parity and velocity beat download size. |
| UI | **React 19 + TypeScript + Vite** (via `electron-vite`) | Ubiquitous, fast HMR, strict types shared with the main process. |
| State | **zustand** | Small, no provider boilerplate; run events reduce into a store keyed by run id. |
| Validation | **Zod 4** | One schema is the type, the persistence validator, and the import/export validator. |
| Tests | **Vitest** | Core is plain Node, so ~all logic is tested without launching Electron. |
| Packaging | **electron-builder** | AppImage + deb on Linux, dmg + zip (arm64/x64) on macOS. |

No telemetry. The only network traffic is the model calls the user configures, if switched on GitHub, Notion and TypeSafe
(section 8b), and the app's own update check (section 8d).

## 2. Layers

```
src/shared    pure, browser-safe: domain model (Zod), IPC contract, template renderer, artifact parser
src/core      pure Node, no Electron: providers, engine, stores, context, memory, planner, exec, git, scheduler, services
src/main      Electron: window, menu, dialogs, safeStorage cipher, IPC dispatcher
src/preload   the only bridge: typed `window.factory`
src/renderer  React UI; talks to `window.factory` only
```

Dependencies point inward: `renderer → shared`, `main → core → shared`. `core` never imports `electron`;
the few things only the host can do (dialogs, keychain, file reveal) come in through the `Host` interface in
[`src/core/app-services.ts`](../src/core/app-services.ts). That is what makes the end-to-end service tests
in `tests/services.test.ts` possible without a display.

**The renderer's controls come from a component kit** ([ADR-0086](adr/0086-renderer-ui-kit.md)). Shared components in
`src/renderer/src/components/` render the kit's components inside, in the app's colours through `styles/kit-bridge.css`;
feature CSS stays plain BEM on the `tokens.css` variables. The theme is dark only.

**Zod stays out of the renderer.** `domain.ts`, `ci.ts` and `skills.ts` build their schemas when they are evaluated, so
importing anything from them at runtime loads Zod and every schema. Their plain helpers (constants, `formatUsd`,
`newId`, `summariseChecks`, `suggestSkills`…) therefore live in `domain-helpers.ts`, `ci-helpers.ts` and
`skills-helpers.ts`, which the original modules re-export. Renderer code (and `shared` code the renderer uses) imports
runtime values from the `*-helpers` modules and only `import type` from the schema modules; core and main can keep
importing from `domain`. The in-memory mock API is the one exception, and it is compiled out of the Electron build
(`__MOCK_API__`). It is also the only renderer code that imports `@core` (compiled out of production builds): its runs are the real `RunManager` and
`executeRun` over `MemoryRunStore` and pretend adapters in `src/renderer/src/api/mockHost.ts`, so the engine reaches the machine only
through `EngineHost` (`host.workspace` for staged files, terminals and device paths), and `tests/bundle-graph.test.ts` keeps Zod and Node
built-ins out of its import graph ([ADR-0102](adr/0102-the-ui-preview-runs-the-real-engine.md)).

### Startup and streaming costs

* **Launch** does not depend on how much history there is. Each run folder holds a small `summary.json` next to
  `run.json`; the run index is built from those (read 16 at a time, once, however many callers ask). A run written
  before `summary.json` existed is read once and backfilled. `main` starts crash recovery and the window together and
  every IPC call waits for recovery, so the UI never shows an interrupted run as still running. The scheduler and the
  pull-request watcher start two seconds after that (`Host.backgroundStartDelayMs`).
* **Streaming**: `step.delta` events are merged in `main` (`core/engine/event-coalescer.ts`, about 30 messages a second
  per step) and again once per frame in the renderer. Pages that only list runs select `useLiveSummaries()`, which
  hands out the same row objects until a status, usage or step count changes, so they do not re-render per token.
  Streamed Markdown is parsed incrementally (`createIncrementalParser`): blocks before the last safe boundary are
  parsed once and reused.
* **Bounds**: a model step keeps at most `MAX_STEP_OUTPUT_CHARS` (2,000,000) characters; the renderer keeps the 20 most
  recently touched finished runs (`pruneLive`) plus every active one.
* **Caches in `main`**: `SettingsStore` and `ProviderStore` keep their parsed value until they write (they are the only
  writers); the spend service keeps a slim copy of each finished run; `findExecutable` remembers an answer for ten
  seconds (the setup check clears it).

## 3. The contract

[`src/shared/api.ts`](../src/shared/api.ts) defines `FactoryApi`, the entire surface the UI can use.
`AppServices` (core) implements it. [`src/shared/bridge-methods.ts`](../src/shared/bridge-methods.ts) lists its request methods
by namespace (`BRIDGE_METHODS`); the preload builds `window.factory` from that table and the main process refuses any name
that is not in it. A method added to `FactoryApi` and not listed, or listed and not in `FactoryApi`, fails the build.

Inside the core, `createAppServices` only wires. The rules live in modules with their own interface and tests: `FactoryCatalog`
(`core/factory-catalog.ts`: one project for life, unique names, one import pipeline, templates), `PlannerService`
(`core/planner-service.ts`), and, for a run, `leaf-kinds.ts` (how a command, device, pull-request or model step is carried out).
What travels with a factory is one table, `FACTORY_FIELD_POLICY` (`shared/factory-portability.ts`), applied by `toPortable`
and `toImported`; the renderer's mock calls the same functions, and `tests/api-contract.test.ts` runs the same scenarios
against the real services and the mock.

IPC details:

* One channel (`factory:invoke`) with a `namespace.method` string; the main process dispatches only to own
  properties of the service object, so the renderer cannot reach anything not in the contract.
* Responses are an envelope `{ ok, value | message }`; the preload turns failures into plain `Error`s with a
  user-presentable message (no Electron "Error invoking remote method" noise).
* The sender frame is checked against the app's own URL on every call.
* Run events are pushed on a second channel and are the *only* push traffic.

## 4. Domain model

* **Factory** — a named workflow: default provider/model, project context settings, ordered **steps**.
* **Step** — `kind` (plan, generate, review, refine, test, document, custom, loop, command, parallel), prompt +
  system prompt, optional provider/model override, **gate** (`none | before | after`), `remember`, `disabled`,
  and an optional `when` condition (see below).
  A `loop` step owns a body of steps, `maxIterations` and a `stopWhen` text. A `parallel` step owns children that
  run concurrently. Neither nests inside a parallel group.
  A `command` step runs a shell command instead of calling a model (section 5b).
* **Run** — an execution of a frozen copy of a factory against an input. Contains `StepRun`s (rendered prompt,
  output, usage, timings, error). `path` identifies a step run uniquely (`loop#2/review`).
* **RunEvent** — the append-only audit trail (`run.started`, `step.started`, `approval.requested`, …).
* **FailureRecord** — one failed or cancelled run in the machine-local failure ledger: the step, a kind from a fixed set, the scrubbed
  message and a signature that groups repeats. No model is called; a repeat becomes a project note only on a press
  ([ADR-0118](adr/0118-failures-are-kept-in-a-ledger-not-in-memory.md)). A failure may carry the manager's diagnosis (fixed cause and
  action, inert text) and the one fix tried for it ([ADR-0119](adr/0119-a-manager-finds-the-cause-and-fixes-once.md)).
* **MemoryEntry** — short notes scoped to `global` or one factory, for what the project's docs do not say; the planner never
  saves a step's output as one ([ADR-0080](adr/0080-memory-is-for-what-the-project-docs-do-not-say.md)).
* **ProviderConfig** — a backend; secrets are stored elsewhere.
* **Model strategy** — `Step.tier` / `tierReason`, a loop's `escalateAfter`, the factory's `modelPreset` (Economy, Balanced,
  Quality or a saved preset id) and `modelStrategy` (`single` | `by-kind`, "tiers apply"), the factory's own `tierModels`, and in
  Settings `providerTierModels` (provider → tier → model) and `savedPresets` (tiers and, optionally, a model per tier that
  the factories on that preset follow). See section 6, [ADR-0051](adr/0051-model-presets-and-provider-tier-tables.md) and
  [ADR-0059](adr/0059-presets-carry-models.md).

### Template variables

`{{input}}`, `{{files}}`, `{{memory}}`, `{{previous}}`, `{{iteration}}`, `{{steps.<id>.output}}`, plus
`{{diff}}` (capped `git diff HEAD` of the project plus its new files, empty when there is no repository, about 30 KB) and,
after a reviewer rejects with feedback, `{{feedback}}` and `{{rejected}}`. New files (untracked, not git-ignored) are rendered by
`git diff --no-index` against `/dev/null` in what room is left (symlinks are never followed, binaries are one line, the index
is never touched); credential files and what the factory's context ignores (its exclusions and the app-wide list) are left out,
the names of what does not fit are listed, and a cut file says the copy on disk is complete.
Rendering is single-pass: content injected through a variable (file contents, model output) is never
re-interpreted as template syntax, which prevents prompt-injection through `{{…}}` in source files.
`{{files}}`, `{{memory}}` and `{{diff}}` are computed lazily and only when a step mentions them.
Inside a loop, step outputs persist across iterations, so a body step may read its own `{{steps.<id>.output}}` or a
later body step's: it gets the previous round's (empty in the first round). The template linter allows exactly that.
A `command` step's command text is **never** rendered at all.

## 5. Run lifecycle

```
start ─► RunManager.launch
           ├─ persist run.json, append run.started
           └─ executeRun (engine)  ── emits ──► RunManager.record ─► RunStore (events.jsonl) ─► UI push
                │
                ├─ for each step: render prompt → [gate before] → provider.generate (stream) → [gate after]
                ├─ loops: body × N until stopWhen is found in any body output
                ├─ parallel groups: children concurrently, first failure cancels the siblings
                ├─ route steps: jump to a sibling (forward, or back a limited number of times; ADR-0144)
                └─ outcome in run.status: succeeded | failed | cancelled
```

* **The engine is host-agnostic.** `executeRun` takes an `EngineHost` (provider resolver, file/memory builders,
  approvals, emit). Tests drive it with a scripted fake provider.
* **Cancellation** is an `AbortSignal` that reaches `fetch`, the CLI process group, and any pending approval.
* **Retries**: retryable provider errors (429/5xx/overloaded/network) are retried with backoff, but only while
  no output has streamed yet, so a partial answer is never duplicated.
* **Human gates**: `before` shows the rendered prompt and runs only after approval; `after` lets the user edit
  the output before it flows to later steps. Rejecting stops the run as `cancelled` with the reason recorded.
  Rejecting an `after` gate with `retry: true` instead re-runs the same step (max 5 retries, then the step
  fails) with `{{feedback}}` (the reason) and `{{rejected}}` (the rejected output). If the prompt mentions
  neither variable, a "Reviewer feedback / Previous attempt" block is appended automatically. Usage of every
  attempt accumulates, and `approval.resolved` carries `reason` and `retry`.
* **Questions** ([ADR-0061](adr/0061-questions-with-suggested-answers.md)): a model step with `askQuestions` gets
  `QUESTIONS_RULE` appended to its system prompt and, after each answer, `parseQuestions` (`src/shared/questions.ts`)
  reads the last ```` ```questions ```` block (hostile input: capped, validated). Questions open the `after` gate with
  `StepRun.questions` set; the UI answers with `{ action: 'answer', answers }`, which `RunManager.resolveApproval` checks
  against the stored questions before the engine builds the answer text from them (`resolveAnswers`, `formatAnswers`).
  The answers become the next attempt's `{{feedback}}` as one *round* (`questionRounds`, at most 10, separate from the five
  retries) and `questions.answered` is added to the audit trail. The autonomy policy never answers; with nobody there
  (`schedule`, `ci`) the step's `whenNobodyAnswers` takes the suggestions (`auto: true`) or waits.
  The suggestion is always moved to the first option, and a question may carry `when` conditions on earlier questions
  ([ADR-0064](adr/0064-suggested-first-and-conditional-questions.md)): the panel skips what the earlier answers rule
  out, and `resolveAnswers` refuses an answer to a skipped question.
* **Conditions** (`step.when`): `{source: 'previous' | <step id>, op: contains | not-contains | matches, value}`.
  `contains` is case-insensitive; `matches` is a case-insensitive regular expression (an invalid or
  catastrophic-looking pattern fails the step with a clear message; a source that has no output is simply
  false). A false condition records the step as `skipped` with a `skipReason` and the run continues. Applies
  to leaf, loop and parallel steps.
* **Cost and budget**: the registry puts the provider's `pricing` on the resolved provider; the engine prices
  every model call (`costOf(usage, priceFor(pricing, model))`) and sums it into `run.usage.costUsd`, which stays
  undefined when nothing is priced. `factory.budget` is checked before each leaf step starts and after each one
  finishes (and before each reviewer retry): when the cost or the token total is exceeded the run stops as
  `failed` with `Budget exceeded: $0.52 of $0.50`. Finished steps keep their output. Only the local preset
  ships a price (zero); hosted prices are entered by the user.
* **Tokens per run** ([ADR-0070](adr/0070-spending-fewer-tokens-per-run.md)): a command step keeps its whole output, but
  `{{steps.x.output}}`, `{{previous}}` and conditions read `commandOutputForPrompt` (`core/prompt-output.ts`: first lines, failure
  lines with context, always the end). `Usage` carries optional cache read/write parts of `inputTokens`; `costOf` prices them.
  `engine/cache-plan.ts` decides, from the run's planned calls, whether a provider that takes cache hints
  (`ModelProvider.supportsPromptCache`, the Anthropic API) should cache the stable start of a prompt; `GenerateRequest.stablePromptChars`
  lets a shared ACP session leave out text the agent already holds. A reply cut off at the output limit fails with code `truncated`.
* **Allowance** ([ADR-0069](adr/0069-reading-provider-allowance-windows.md)): the Claude CLI runs with `--output-format stream-json`;
  `core/providers/claude-stream.ts` turns it into the answer, real usage and `quota` chunks (its 5-hour and weekly windows).
  The engine hands those to `core/quota.ts`, which keeps the last report per provider in `quota.json` and merges it with the
  daily limits into `spend.allowance()`. Nothing polls: a window changes only when a run talks to the provider.
* **What a step did** ([ADR-0180](adr/0180-every-step-of-a-task-can-be-read-in-full.md)): the same stream carries the CLI's tool calls.
  `core/providers/claude-tools.ts` turns them into `AgentToolCall`s (capped, scrubbed, credential files withheld, what was read not kept), so the
  engine records them like those of an ACP agent. `StepRun.systemPrompt` holds the instructions as sent. The Autopilot's task page shows all of it
  per step and round (`lib/step-detail.ts` maps the cards of the drawing to step records).
* **Resume**: `runs.resume(id)` (failed or cancelled runs only) starts a *new* run with `trigger: 'resume'` and
  `resumedFrom`, the same frozen factory and input, and the old run's succeeded (or skipped) top-level steps
  seeded into the engine (`seed`). A seeded step, with its loop iterations or parallel children, is copied
  as-is, its outputs restored for `{{previous}}` and `{{steps.<id>.output}}`, and announced with
  `step.finished`; its usage is **not** added again. Execution continues at the first step without a seed;
  everything after it runs for real. A loop or group that did not finish goes on from its records
  ([ADR-0113](adr/0113-resume-continues-inside-loops-and-groups.md)): a loop copies the rounds that finished and runs at the next one
  (or inside the one that stopped half way) with its full number of rounds again, a group runs only the children that did not finish,
  a for-each starts whole, and the run keeps `Run.verification`. There is no limit to the number of resumes. A resumed autopilot run
  keeps the trigger `autopilot`. `shared/resume-helpers.ts` decides where a resume goes on, for the engine and for the button.
  Every run records its `trigger` (`manual`, `rerun`, `resume`, `schedule`).
* **Crash safety**: events are appended per event; on the next start, runs still marked running are closed as
  `failed: Interrupted`. History never lies.
* **Ordering**: `RunManager.record` serialises persistence per run, so event `seq` matches delivery order,
  even when parallel children emit concurrently. Persisted events have gap-free `seq`; ephemeral stream deltas
  are not persisted.
* **Run view**: the renderer folds events into the run (`lib/runReducer.ts`) and draws one list of steps (`RunSteps.tsx`, from
  `lib/timeline.ts` and `lib/stages.ts`), each row with its status, time and model; what waits for an answer, a failure or the
  proposed files sit above it. A step that has not started shows the model the resolver would pick now, marked *expected*, from the
  run's frozen factory and app mapping, today's default provider and the run-level override recovered from a step that already
  resolved through it. The engine still decides when the step starts.

### 5b. Command and parallel steps

**Command steps** (`kind: 'command'`) run `command` with `sh -c` in `factory.context.projectPath`
([`src/core/exec.ts`](../src/core/exec.ts)). Security properties:

* The command text is stored in `stepRun.command` (and shown as `stepRun.prompt`) and is never template-rendered,
  so model output or earlier steps cannot inject into the shell.
* Unless `factory.trustCommands` is true, a command step **always** pauses at a `before` gate, whatever
  `step.gate` says; the `approval.requested` event's step carries the command. Importing a factory forces
  `trustCommands: false` and `schedule.enabled: false`, so a downloaded workflow can neither run commands nor
  start by itself. The planner cannot propose command steps.
* The process gets a minimal environment (an allow-list of `HOME`, `USER`, `LANG`, `LC_*`, `TMPDIR`, `XDG_*`, `TZ`,
  `SHELL`, plus the augmented `PATH`): API keys, tokens and anything `ELECTRON_*` are not inherited. stdin is closed.
* It runs in its own process group; cancel and timeout (`timeoutSec`, default 300) kill the whole group
  (SIGTERM, then SIGKILL), mirroring the CLI provider. What the command started in a group of its own (a test
  runner's servers) is stopped too: found below it before the first signal, and afterwards by the mark every command
  carries in its environment (`FORGELOOP_COMMAND_ID`, `core/process-tree.ts`). An `autopilot` run does this after every
  command, and a verified loop stops at once when a check could not start on a taken address or failed again on
  unchanged files ([ADR-0169](adr/0169-nothing-a-command-started-outlives-it-and-a-round-that-cannot-help-stops.md)).
* Merged stdout+stderr is streamed as `step.delta`; the stored output keeps the last 200 KB and says if the head
  was dropped. The step output is the captured text followed by `exit code: N` (or `timed out after Ns`).
  A non-zero exit or a timeout fails the step unless `allowFailure`, in which case the exit line is simply part
  of the output, so `stopWhen: "exit code: 0"` makes test → fix loops work. Command steps record no usage or cost.

**Parallel steps** (`kind: 'parallel'`) run their children with `Promise.all` semantics over a shared child
`AbortController`: the first failure aborts the siblings (including ones waiting at a gate), and the group fails
with that first error. Child paths are `group/child`, so gates inside children work. Every child sees `previous`
as it was when the group started (`previous` is threaded through calls rather than kept in shared state), each
child's output is recorded under its id, and the group output (`### <title>` sections in declaration order)
becomes `previous` for what follows. The run is `awaiting-approval` while any gate is open. Loops and parallel
groups inside a group are skipped with a reason.

### 5c. Workspaces and the pull-request step

**Workspace** ([`src/core/workspace.ts`](../src/core/workspace.ts), [ADR-0033](adr/0033-opening-a-pull-request-from-a-run.md)).
`factory.workspace` is `folder` (the default: nothing is made), `branch` or `worktree`. `RunManager.launch` calls
`prepareWorkspace` after `createRun` and before anything is saved, so a failure (no project folder, not a repository,
no worktree folder) refuses the start and leaves no run. The branch name is `branchNameFor(pattern, tokens)` from
`shared/workspace-helpers.ts`: fixed tokens, never template-rendered, sanitised, then validated by git. `branch` runs
`git switch -c`; `worktree` runs `git worktree add -b <branch> -- <dir> <base>` with `<dir>` named after the branch,
inside the chosen folder, and refused if it exists. The frozen factory's `context.projectPath` is pointed at the
workspace path, so commands, `{{files}}`, `{{diff}}` and artifacts all act there; `run.workspace` keeps the original
folder (`sourcePath`), the branch and the base, and a `workspace.created` event follows `run.started`. `rerun` starts
again from `sourcePath` and makes a new workspace; `resume` reuses the old one (refused if its folder is gone).

**Pull-request steps** (`kind: 'pull-request'`). The engine treats it like a leaf: in `model` mode it resolves a provider
and skills and calls `produceText`, in `template` mode it renders `title` and `body` with the same variables as a prompt.
Either way `host.pullRequests.prepare` (`core/integrations/pull-request.ts`) returns a `PullRequestPlan`: repository
(the run's GitHub origin, else the project's remote), head, base, files from `gitPendingFiles`, title (one line, 256),
description (65 536, with a footer), draft, and a `digest` of the branch, head commit and the content hash of every changed
file. The plan is stored on `stepRun.pullRequest` and the engine raises the `after` gate **unconditionally**, ignoring
`step.gate`, `trustCommands` and any `editedOutput`. After approval `host.pullRequests.open` recomputes the digest and
stops, writing nothing, if it differs; otherwise it creates the branch (when the run was on the base branch), commits
exactly the listed files, pushes with `gitPush` and finds or creates the pull request (`GithubClient.findOpenPr`,
`createPullRequest`: `POST /repos/{o}/{n}/pulls` through `ApiHttp`). The engine then emits `git.committed`, `git.pushed` and
`pr.opened` through the normal `record` path and sets the output to the pull request's URL. A parallel group skips it.

The description drops proposed files and the blocks the app reads (`describedText`), and gains **Checks the app ran** from the last
measured `baseline`. The commit message adds the description's first prose paragraph, without trailer lines (`commitMessage` on the plan,
[ADR-0153](adr/0153-the-pull-request-describes-the-change-and-the-checks-the-app-ran.md)). The autopilot's task factory renders the body
from the implementation's answer instead of `{{previous}}`, tells the writer to keep what a person sees unless the task asks
([ADR-0154](adr/0154-a-task-keeps-what-a-person-sees-unless-it-asks.md)), and its guard takes out what a test run wrote before each
reviewer ([ADR-0152](adr/0152-what-a-test-run-wrote-is-not-part-of-the-change.md)).

### 5d. Device targets

A command step may carry `target` (`DeviceTargetSchema`: `browser`, `android` or `ios`, each with `bootTimeoutSec` and
`keep: 'step' | 'run'`; [ADR-0035](adr/0035-device-targets-for-command-steps.md)). It is structured data and never reaches
the command text; a model step with a target fails the run.

* **Order.** The engine asks `host.devices.acquire(target, signal)` only after the command's gate (or trust) let it
  through, so a rejection boots nothing. A failure to prepare the device fails the step even with `allowFailure`. Once
  ready it sets `stepRun.device` and emits `device.ready`; the command then runs with the lease's extras, and a
  `keep: 'step'` device is released in a `finally`, whatever the exit code. The output gets `device: <label>` above the exit line.
* **Environment.** `runCommand` builds the child environment with `deviceCommandEnv` (`core/exec.ts`): the usual
  allow-list plus only `DEVICE_ENV_KEYS` (`DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY`, `PLAYWRIGHT_BROWSERS_PATH`,
  `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `ANDROID_SERIAL`, `JAVA_HOME`, `DEVELOPER_DIR`, `SIMULATOR_UDID`) and
  `FORGELOOP_*` names, values capped at 4 096 characters without NUL. Extra tool folders must be absolute and go in front
  of `PATH`. A `wrap` (for example `xvfb-run -a`) must be an absolute program; the child is then
  `wrap.file ...wrap.args /bin/sh -c <command>`, so the command is still one argument.
* **`DeviceManager`** (`core/devices/manager.ts`) owns the drivers (`DeviceDriver`: `list`, `acquire`) and the leases.
  `deviceKey` gives emulators and simulators a key (`android:<avd>`, `ios:<device>[@runtime]`); a `KeyedMutex` hands each
  key to one holder at a time, in arrival order, honouring cancel while waiting. Browsers have no key and are never cached.
  A `keep: 'run'` keyed lease is stored per run and handed back with `reused: true`. `RunManager` calls `releaseRun` before
  the final event on every outcome and records a `device.released` per device; `createAppServices` calls `releaseAll` on
  quit. A lease reports `shutDown: false` for a device that was already running; a release that throws is ignored.
* **Drivers.** `createBrowserDriver` (`core/devices/browser.ts`) boots nothing, sets `FORGELOOP_BROWSER` /
  `FORGELOOP_HEADLESS`, and for a headed browser passes the display through or wraps the command in `xvfb-run`, else
  fails with what to install. `createAndroidDriver` (`core/devices/android.ts`) finds the SDK (`findAndroidTools`), lists
  AVDs, reuses one adb already sees running, or starts the emulator detached on a free console port and polls
  `sys.boot_completed` within `bootTimeoutSec`; the lease carries `ANDROID_SERIAL` and the SDK folders, and release stops
  only what it started. `createIosDriver` (`core/devices/ios.ts`, macOS only) reads `xcrun simctl list devices --json`
  (`parseSimulators`), picks the simulator by UDID or name and runtime (`pickSimulator`), reuses one already booted, or runs
  `simctl boot` then `simctl bootstatus` within `bootTimeoutSec`; the lease carries `SIMULATOR_UDID`, and release shuts
  down only what it booted. Tools run through `execFile`/`spawn` (`core/devices/tools.ts`), never a shell.
  `devices.list()` reports each device with `available` and a `reason`.

### 5e. Device steps and Run the app

A `device` step (`Step.app`, or the older `Step.device`; [ADR-0036](adr/0036-device-steps-for-emulators-and-simulators.md), [ADR-0065](adr/0065-running-the-app-web-several-platforms-on-demand.md)) runs the app on one or more platforms. `appRunOf` (`shared/domain-helpers.ts`) turns either shape into `{ web?, android?, ios? }`; `produceDevice` runs them web, Android, iOS and a failing platform does not skip the others. The **web** platform is `AppRunManager` (`core/app-run/`): `startProcess` spawns the literal command as an argument vector, `waitForReady` probes the loopback URL, servers are kept per project and released by `keep` (`step`, `run`, `until-stopped`), and `Host.openExternal` / `Host.capturePage` (`main/capture-page.ts`, a hidden sandboxed window limited to loopback) open and capture it. The same manager serves the project's *Run app* button (`appRun.*`, status pushed on `factory:app-run`, `Project.runApp`). The rest of this section describes the mobile part: an Android emulator or iOS simulator with the optional actions switched on in it. An action is on when its setting is
present, so a new step has none and only gets the device ready.

* **Checks before the gate.** `checkDeviceStep` (`core/devices/device-step.ts`) fails a half-filled step in `runLeaf`, before
  any approval: no device, a device of the other platform, or the first problem `deviceConfigIssues` (`shared/domain-helpers.ts`)
  finds. The schema only caps the length of the free-text fields so a draft saves; `deviceConfigIssues` is where the strict
  patterns live (`APP_ID_PATTERN`, `ACTIVITY_PATTERN`, `GRADLE_*`, `XCODE_NAME_PATTERN`, `DEVICE_URL_PATTERN`, project-relative
  paths with the right extension), shared with the editor.
* **Order.** Gate (a device step asks like a command unless `trustCommands`), then `resolveDevicePaths` (the app, the Gradle
  wrapper, the Xcode project, through `resolveProjectPath` in `core/project-files.ts`: realpath inside the root, no symbolic
  links), then `host.devices.acquire`, then `runDeviceActions`, then release in a `finally` (a no-op for `keep: 'run'`).
  A device that does not start fails the step even with `allowFailure`.
* **Actions.** `DeviceActions` (`core/devices/types.ts`) is handed out with the lease: the Android driver binds `adb -s <serial>`
  and the iOS driver `xcrun simctl <verb> <udid>`, so one device is touched and every value is its own `execFile` argument.
  The only text a shell parses is the one `adb shell` hands the phone; those values are validated again and wrapped by
  `quoteForDeviceShell`. Fixed order: uninstall, install, clear data, launch, open link, tests, screenshot
  (`deviceActionsOf`). The screenshot first waits `screenshotDelaySec` (cancellable). The first failure stops the rest except the screenshot; an uninstall that finds nothing is not a failure.
* **Tests** run through the same `host.runCommand` with `argv` (`core/exec.ts`: the program and arguments are spawned
  directly instead of `sh -c`), with the lease environment (`ANDROID_SERIAL`, `SIMULATOR_UDID`). `deviceTestArgv` builds
  `./gradlew :<module>:<task>` or `xcrun xcodebuild test … -destination id=<udid>`; `describeDeviceTest` gives the text the
  approval and the log show. `allowFailure` covers only the tests; `timeoutSec` defaults to 1 200 s for them.
* **Record.** `device.ready`, then one `device.action` per action (`StepRun.deviceActions`), the output (one line per action,
  the tests' output, `exit code: N`) and `StepRun.screenshots`. A screenshot is a PNG kept by `RunStore.saveScreenshot` in
  `runs/<id>/screenshots/` (signature and 20 MB checked, atomic write) and read back by `runs.screenshot` as a `data:` URL.
* **Editor.** `features/factories/steps/DeviceStepBody.tsx` (the step; `WebRunFields.tsx` for the web part) and `CommandTarget.tsx` (the command step's *Run on*) read
  `devices.list()` through `state/devices.ts`. A target is stored by name (`DeviceInfo.name`, and `runtime` for iOS), built by
  `lib/deviceStep.ts`. The run view's `DeviceOutput.tsx` shows the device, the actions and the screenshots.

### 5b. Autonomy policy (ADR-0052)

Every question a run would put to a person goes through one pure function, `core/policy/decide.ts`:
`decide(request, { policy, commandAccess, attended, allowEdits, allowAlways, paused, checksPassed })` returns `allow`, `deny`,
`ask` or `inherit` (no opinion: the configured gate stays) with a stable rule id. The policy (`AutonomyPolicySchema`) belongs to the
factory or, failing that, to the app settings; the run freezes it (`run.autonomy`), and a `supervised` run stores nothing.

Callers: `gate()` for step gates and the pull-request approval, and `commandGate()` for a CLI provider's tool questions. Each
automatic answer is a persisted `policy.decision` event. `auto-when-checks-pass` runs the policy's `checks` (`core/policy/checks.ts`,
argv without a shell). The kill switch (`core/policy/kill-switch.ts`, `api.autonomy`) turns every answer into `ask`.
The policy never leaves the machine: it is not exported, not in flow files, and an import resets it to `supervised`.

**Gates on a condition, gates with choices** ([ADR-0145](adr/0145-gates-open-on-a-condition-and-ask-for-a-choice.md)). A step's own
gate may open only when `gateWhen` holds (`ownGateOpens` in `core/engine/leaf.ts`, read against the previous output before the step and
the step's own output after it; a judged condition always opens it). A model step's gate may offer 2–5 named answers (`gateChoices`):
the policy never settles such a gate, an unattended run with nobody to wait for fails it, `RunManager.resolveApproval` refuses a choice
that was not offered, the ACP agent refuses the gate, and the answer is stored on the step (`gateAnswer`) for conditions `of: 'gate'`
and route steps to read. Command, device and pull-request steps never ask for a choice: their approval shows what will run.

## 6. Providers

```ts
interface ModelProvider { generate(req): AsyncIterable<{type:'text'|'usage'}> }
```

| Kind | Implementation | Notes |
| --- | --- | --- |
| `anthropic-api` | `fetch` + SSE | Bring your own key; custom base URL for gateways. |
| `openai-compatible` | `fetch` + SSE | OpenAI, Ollama, LM Studio, vLLM, OpenRouter… key optional. |
| `acp` | `spawn` + JSON-RPC | An agent speaking the Agent Client Protocol v1 over stdio (`claude-agent-acp`, `codex-acp`…): reasoning, tool calls, permission questions answered by the autonomy policy or a person, cost as it happens, `session/cancel` ([ADR-0053](adr/0053-acp-client-provider.md)). When the policy asks, its files and terminals go through the app: a staging overlay, policy-checked writes, argv-only terminals ([ADR-0054](adr/0054-agent-files-and-terminals-through-the-app.md)). A factory may share one agent session across steps; the model, thinking level and mode are set from the agent's own options, and a resumed run continues the agent's session ([ADR-0055](adr/0055-agent-sessions-across-steps.md)). The app offers the agent its own MCP tools (run context, memory, trusted skills, ask the person) over a token-guarded `0700` socket, keeps its plan, answers single-value questions, and can attach device screenshots ([ADR-0056](adr/0056-forgeloop-tools-plans-and-questions-for-acp-agents.md)). |
| `cli` | `spawn` | Claude CLI, Codex CLI, Gemini CLI or any script. Prompt via stdin or argv, `{model}`/`{prompt}` placeholders, own process group (cancel kills children), a time limit on silence ([ADR-0076](adr/0076-provider-time-limit-is-a-limit-on-silence.md)), PATH augmented for GUI launches. The Claude CLI continues one conversation per phase when the factory shares sessions (`--session-id`, then `--resume`), hands a conversation to a fresh one past 40% of the window the CLI compacts at for its model (`shared/claude-cli-windows.ts`, Claude Code's own defaults; the app passes no `--autocompact`), records each compaction, and does not resend an unchanged prompt start ([ADR-0132](adr/0132-the-claude-cli-continues-one-conversation-per-phase.md), [ADR-0133](adr/0133-the-engine-keeps-the-slice-ledger.md)). |

**Forgeloop as an ACP agent** ([ADR-0057](adr/0057-forgeloop-as-an-acp-agent.md)). With *Use Forgeloop from editors* on, the app serves ACP on a private unix socket (`core/acp-agent/`); `forgeloop-acp` is a pipe from an editor's stdio to it. A session is a project folder, its factories are a configuration option and slash commands, a prompt is a run (trigger `acp`), steps are the plan and tool calls, and gates are permission requests that only an explicit approval answers.

Model pickers show what the provider's own endpoint reports (`ProviderRegistry.listModels`, `GET {baseUrl}/models`),
merged with the models saved on the provider, so a local server needs no typing ([ADR-0040](adr/0040-model-discovery-from-the-configured-endpoint.md)).

### Model strategy: which provider and model a step uses

One pure function, `resolveStepModel` (`src/shared/model-strategy.ts`), decides it for the engine (through
`ProviderRegistry.resolve`), the Task tab and the mock API ([ADR-0025](adr/0025-model-strategy-per-step-kind.md)):

```
provider: step > run override > factory tier row > factory provider > app default > first ready provider
model:    step > run override > factory tier row > the provider's tier table > exact tierFit suggestion
            > factory model (when the provider is the factory's and no tier applies) > the provider's default
```

The tier rows apply only to model step kinds and only when the factory's `modelStrategy` is not `single`
([ADR-0037](adr/0037-step-difficulty-tiers-and-loop-escalation.md), [ADR-0051](adr/0051-model-presets-and-provider-tier-tables.md)).
A step's tier is `Step.tier`, or `strong` while it runs in a loop pass past the loop's `escalateAfter` (the engine carries
this as `Ctx.escalate` into the loop body and its parallel children). A step with no tier ("Auto") uses the tier its kind
usually needs (`RECOMMENDED_TIERS`, the Balanced preset), recorded as `modelSource.tierFromKind`. A row whose provider is gone or
disabled is skipped with a note; an explicit step, run or factory provider that is gone or disabled fails the step. A new run
freezes the app's provider tier tables as `run.providerTierModels` (the factory's own rows are in the frozen factory); resume and
re-run reuse them.

**Presets** (`src/shared/model-presets.ts`) only write tiers: `applyPresetTiers` sets `Step.tier` on every model step, loop
and group bodies included, and which preset a factory is on is derived by `matchingPreset`, never stored as truth.
A preset can also name the provider and model of each level, so one preset can mix every connected provider: a saved preset in
`SavedPreset.tierModels`, a built-in one in `settings.builtInPresetModels`. `withPresetModels` puts them in the factory's tier
rows wherever a run starts, spend is checked or a factory is exported, so factories follow their preset
([ADR-0059](adr/0059-presets-carry-models.md), [ADR-0060](adr/0060-model-levels-and-built-in-preset-models.md)).
The levels are data (`settings.modelLevels`): the three built-in ones can be renamed, the user can add more (`level-…`, local to
the machine and dropped from exports, flow files and templates), and a step on a level that no longer exists runs as Auto with a note.
A provider that was deleted or switched off stays named where it was chosen; `shared/provider-usage.ts` lists what deleting one
affects and which of a factory's choices are blocked, and the renderer refuses to save such a preset or start such a run until
another provider is chosen (unattended runs keep skipping a stale preset row with a note).
Each `StepRun` records `providerId`, `providerName`, `model` and `modelSource` (`{ provider, model, tier?, escalated?,
tierFromKind?, notes? }`). `plannedProviders` (spend guard and forecast) resolves an escalating loop's body both ways.

**Tiers come from where the task is known.** The planner's proposal may carry `tier` and `why` per step (an enum and a
capped sentence; anything else is dropped), and `planner.suggestTiers` rates existing steps: it sends titles, kinds and
raw prompts (never rendered, so no `{{files}}` or memory) to a provider the user picks, and keeps only ratings for ids
it asked about. Both prompts say the step after a strong plan is normally balanced. The UI applies ratings only after
the user picks which to keep.

`recommendedTierModels` fills the three tier rows of a provider: it scores each ready provider's models with `tierFit` (Claude CLI
aliases, Claude API ids, any other provider by `modelTier(name)` over its model list, by model size when the names carry no tier
word, or its own default when it lists none) and chooses the three levels together: best total fit first, then hosted for the most
capable level and free local for the fast one, then as many different providers as fit equally, then the app default provider on
the most capable level ([ADR-0029](adr/0029-recommended-models-across-provider-families.md),
[ADR-0063](adr/0063-recommendations-spread-across-providers.md)). The UI applies it only on confirm.

Shipped providers live in `src/shared/provider-presets.ts` (the renderer mock seeds from the same list). Each has
`added`; `ProviderStore.list` merges them in, and the UI lists only `isProviderAdded` ones in Settings → Providers and
the default-provider select, offering the rest in the Add provider menu.

**Adding a provider kind:** add it to `ProviderKindSchema`, implement `ModelProvider`, add a case in
`createProvider` (`src/core/providers/registry.ts`), and a settings form branch in the renderer.
Most OpenAI-style services need no code at all: add a custom *OpenAI-compatible* provider with a base URL.

## 7. Credentials

* API keys live in `secrets.json`, **one encrypted blob per provider**, separate from `providers.json`.
* Encryption uses Electron `safeStorage`: macOS Keychain, Linux libsecret/kwallet. If Linux has no keyring,
  Electron falls back to a fixed key; the app detects that and Settings shows a clear warning.
* Keys never cross to the renderer (it sees `hasSecret`), are never exported, and are never logged.
* Electron names the keychain entry after `app.name` (the product name, `Forgeloop`).
* CLI providers hold no secrets at all: they reuse the CLI's own login (e.g. a Claude subscription).

## 8. Project awareness and file safety

* `{{files}}` = directory tree + selected files, capped at a byte budget, skipping dependency/build folders,
  lockfiles, credential files (`.env*`, keys) and binaries, never following symlinks, and re-checking `realpath` before
  each read. The skipped names are an editable ignore list: the app-wide one in Settings → Runs, minus the entries a
  factory switched off, plus the factory's own `exclude` ([ADR-0030](adr/0030-context-ignore-defaults.md)). The inspector
  alerts when an included file looks like it holds credentials.
* **`project.tree` and `project.search`** list and find files for the project page under the same ignore rules as the
  context (the factory's `exclude` and `disabledDefaults` travel as a `TreeScope`, re-validated in core because IPC does
  not validate arguments). The tree keeps ignored entries, marked with `ignoredBy` and never opened; the search walks the
  whole folder (same entry cap as the context walk), matches a plain query on the path and a `*`/`?` query as a glob, and
  returns at most 200 matches with a `truncated` flag. Both are local disk reads only; the tab refreshes them on demand
  and when the window regains focus, with no polling.
* **`project.readFile`** (for diffs) applies the same rules to reading: plain relative path, the parent's
  `realpath` must stay inside the root, symbolic links are refused (and the file is opened with `O_NOFOLLOW`),
  1 MB cap with a `truncated` flag, and a NUL byte in the first 8 KB means `binary` with no content.
* **Artifacts**: fenced code blocks that name a target path are offered as "Apply to project". The writer
  accepts only relative paths, checks the deepest existing ancestor's `realpath` is inside the project, refuses
  symlink targets, caps size, and re-derives the content from the stored run — the UI cannot smuggle different
  bytes or paths. Every apply is recorded in the audit trail. Blocks in model output are read by one scanner
  (`shared/fences.ts`, [ADR-0114](adr/0114-reading-fenced-blocks-in-model-output.md)) that keeps a file whole when it holds fenced blocks of its
  own; a block the answer never closed is shown as incomplete and never applied. CLI providers are the exception on runs a person started
  in a factory with a project folder: their `editArgs` let the tool edit the folder itself, and the step records
  `cliEdits` ([ADR-0031](adr/0031-cli-providers-may-edit-the-project.md)). Scheduled and CI runs, and runs without a
  folder, never get them (unless the factory opted in, below): the CLI is told to propose fenced files instead.
* **The CLI's own skills** ([ADR-0049](adr/0049-the-claude-cli-gets-skills-only-through-the-app.md)): `buildCliArgs` adds
  `--disable-slash-commands` for the Claude CLI on every run, so skills reach it only as prompt text, after the trust gate.
* **The CLI's own MCP servers** ([ADR-0130](adr/0130-the-claude-cli-starts-no-mcp-servers-of-its-own.md)): `buildCliArgs` also adds
  `--strict-mcp-config`, so the CLI starts only the approval bridge's MCP config, not the servers of the user's settings, connectors or the project.
* **Command access** ([ADR-0034](adr/0034-cli-command-access.md)): the Claude CLI may also run shell commands, at a level
  (`edits`, `allowed`, `all`) set on the provider and overridden per factory, minus an ask-first list. `engine/run-access.ts`
  decides what a step gets; `providers/command-access.ts` turns it into `--settings` permission rules. What the rules do not
  settle is sent to the user through a private bridge: the CLI starts `out/main/approval-bridge.mjs` as an MCP server, which
  forwards each question over a unix socket (`providers/approval-bridge/server.ts`, a `0700` folder, a token) to the engine's
  `command` gate. Allow lets the call go ahead; Deny is told to the model and the step carries on.
  The gate judges and shows the whole text of a request, and refuses one too long to read (`policy/ask-text.ts`). Schedule and CI runs get
  this only when the factory sets `unattendedCommandAccess`.
* **No folder**: building `{{files}}` and running a command fail the step, `{{diff}}` is empty and artifacts cannot be
  applied. The renderer surfaces this up front ([ADR-0024](adr/0024-project-folder-first.md)): a new factory opens on the
  Task tab, the first of the factory's tabs (name and description are asked when the factory is created, and the project is settled then too; the project never changes, and the name and description can be edited and are unique per project, ADR-0047)
  ([ADR-0041](adr/0041-setup-page-wizard-and-recent-projects.md)), new factories start from the choices remembered in `Settings.factoryDefaults` ([ADR-0042](adr/0042-defaults-for-new-factories.md)), and the Task tab
  shows a notice (and asks before a run that would stop) using the pure checks in `renderer/src/lib/projectFolder.ts`.

### Git

[`src/core/git.ts`](../src/core/git.ts) shells out to the `git` CLI with `execFile('git', args)` only (never a
shell), `GIT_TERMINAL_PROMPT=0`, `GIT_LITERAL_PATHSPECS=1` (file names are never pathspec magic or globs), a 20 s
timeout and `core.fsmonitor` forced off (a repository's config must not be able to run programs on `status`).
`diff` adds `--no-ext-diff --no-textconv`. File names go after `--`; branch names are checked with
`git check-ref-format --branch` and may not start with `-` or contain `@{`; commit file lists must be safe
relative paths that exist inside the project (real path check, no folders, no `.git`, no escaping symlinks; a
tracked file deleted from disk is allowed so deletions can be committed). `commit` runs
`git add -- <files>` and `git commit -m <message> -- <files>`, so exactly those files are committed. The commit
runs the repository's own hooks, as a normal `git commit` would. With a `runId` a `git.committed` event is
appended to that run's audit trail. Untracked files are listed by `status` and are not part of `diff`; `{{diff}}` adds them (`gitUntrackedDiff`, see Template variables).
For pull requests (ADR-0033) it also has `gitWorktreeAdd`, `gitPendingFiles` (the changed files plus a fingerprint of
their content), `gitRepoOfFolder`, `gitCommitsAhead`, `gitBranchExists` and `gitBranchTip`, and `gitPush` can push a
local branch that is not checked out (`requireCheckedOut: false`) with every other restriction unchanged.

`branches` lists the project's https/ssh remotes and their remote-tracking branches from local refs. `fetch` and `pull`
([ADR-0032](adr/0032-pulling-from-a-git-remote.md)) are the only network calls git makes besides a confirmed push, and
only when the user presses a button: the caller names one of the project's remotes (never a URL), the fetch runs against
that remote's URL with a fixed refspec, the push protocol rules and hostile-config refusal apply, and `pull` then
fast-forwards with `merge --ff-only` and no hooks. It refuses a detached HEAD, tracked local changes, and (in
`app-services`) a folder a run in flight uses; diverged branches stop it with nothing changed.

### Run search

`runs.search(query)` is a case-insensitive substring search (not a regex) over run inputs, step prompts and
outputs of finished runs, newest first. It reads at most the 300 newest runs and about 2 MB of text per call and
stops at `limit` hits; one hit per (run, input or step path), with a ~160 character snippet.

### Scheduler

[`src/core/scheduler.ts`](../src/core/scheduler.ts) checks every 30 s (`start()` in `createAppServices.init()`,
`stop()` in `shutdown()`) and starts a factory's run with `trigger: 'schedule'` when its `schedule` is due:
`interval` (every N minutes) or `daily` (next local `HH:MM`). Properties worth knowing:

* **Schedules only fire while the app is open.** Plans are computed from "now" when the scheduler first sees
  a schedule, so runs missed while the app was closed (or the machine slept for more than five minutes) are
  skipped, never replayed.
* A due slot is skipped, and the next one planned, when the previous scheduled run of that factory is still
  active, the schedule's task text is blank, `settings.schedulerEnabled` is off, or the factory was deleted.
* Scheduled runs are ordinary runs. **A scheduled command step still needs `factory.trustCommands`**; otherwise
  the run will sit at the step's approval gate until someone opens the app and decides (or cancels it).
  Schedules are never imported enabled.
* The clock and timers are injected, so tests drive it with fake time. `scheduler.list()` returns a `ScheduleInfo`
  for every factory that has a schedule (next run, and last run from memory or run history).

### Skills

`Factory.skills` unset means skills were never decided: the Run button asks once (choose skills, or run without). Running
without stores `skills: []`, which means "decided: none" and is never asked about again (`needsSkillsChoice` in `lib/steps.ts`).

[`src/core/skills/`](../src/core/skills) (decision: [ADR-0020](adr/0020-skills-untrusted-instructions.md)).
`service.ts` discovers skills (project, user when allowed, imported), computes a content hash per skill from the files
it would inline (`bundle.ts`: text references only, caps on size and count, read through the same path rules as
`project-files.ts`), tracks trust by hash (`trust.ts`), and imports from GitHub (`github-import.ts`, over a small
`SkillHttp` interface that the integration's `ApiHttp` satisfies). `render.ts` builds the budgeted text: `SKILL.md`,
then the references it mentions. The engine asks the host for `resolveSkills`, appends the text to the system prompt
**after** template rendering, makes the step wait at a `before` gate when a skill is not trusted, and emits a
`skill.used` event per skill. Nothing in a skill folder is executed.

### Setup check

`app.doctor()` ([`src/core/doctor.ts`](../src/core/doctor.ts)) reports the secret-storage backend, whether any
provider is usable, each enabled CLI provider (found on the augmented `PATH`?), the default provider, git, a row for
each integration that is switched on (credential present or not; no network), a *Browser tests* row (headless, and how
a headed browser would get a screen) and whether the data folder is writable,
each with a short `fix`. Details never contain key material.

## 8b. Integrations: GitHub, Notion, Linear and Slack

Decision and reasons: [ADR-0016](adr/0016-github-and-notion-integrations.md); Linear and Slack: [ADR-0083](adr/0083-linear-and-slack-integrations.md). Code: `src/core/integrations/`. Linear is a work source (`linear.ts`, GraphQL through `ApiHttp`); Slack is a publish target only (`slack.ts`, one incoming webhook, text escaped so output cannot mention anyone).

The renderer opens on Home and lists factories as a board: [ADR-0082](adr/0082-home-composer-drafts-a-factory-for-review.md).

```
settings.integrations ─┐                 ┌─ GithubClient ─┐
secret store ──────────┼─ service.ts ────┤                ├─ ApiHttp (net.ts) ─ the one configured host
gh auth token (opt.) ──┘   │             └─ NotionClient ─┘
                           ├─ listWork / getItem  → WorkItem, WorkItemDetail.text  ({{item}})
                           └─ previewPublish → digest → publish → run event `integration.published`
```

* **`ApiHttp`** is the only network door: validated API root, same-origin redirects only, timeout, size cap, readable
  error mapping, token scrubbed. Clients receive a token per operation (`gh` is asked once per operation).
* **TypeSafe** ([ADR-0066](adr/0066-typesafe-judged-conditions.md)) is the third client behind the same `ApiHttp`, but it only
  answers questions: `judge.noul(question, text)` returns a probability. The engine compares it with the condition's
  two thresholds (`judgeOutcome`), records a `condition.judged` event, and on doubt or failure opens the `condition`
  gate (a step is run or skipped, a loop is stopped or continued). With nobody to answer, a step is skipped and a loop
  goes on. A judged condition is a step's `when.op = 'judged'` or a loop's `stopWhenJudged`.
  For the planner ([ADR-0067](adr/0067-typesafe-in-the-planner.md)) `IntegrationService.assist` offers `score` and `noulMany`, only
  when the integration, a key and `typesafe.planner` are all on; `suggestStepTiersJudged` and `suggestSkillsJudged` map the numbers
  in code and `app-services` falls back to the model on any failure.
  For CI ([ADR-0068](adr/0068-typesafe-reads-failing-checks.md)) `classifyCiFailure` asks two Noul questions about the scrubbed failure
  report behind `typesafe.ci`; `ci-fix` then holds an automatic fix for a flaky or infrastructure verdict and records `lastFailure`.
* **Reading.** `listWork` runs four GitHub searches (review requested, assigned, authored pull requests, mentions) and
  one Notion database query; a failing source is reported in `WorkListing.errors` and does not hide the other.
  `getItem` builds `WorkItemDetail`; `describe.ts` renders its `text` with caps (description 20k, comment 4k, 30
  comments, diff 200 KiB, total 300k characters).
* **Runs.** `StartRunOptions.origin` is a ref; `RunManager` resolves it through `resolveOrigin` (validate ref → check the
  integration is on → fetch) and stores `Run.origin`. `{{item}}` is lazy and at most once per run, like `{{diff}}`; the
  fetched item is cached for two minutes so a start does not fetch twice.
* **Writing.** `previewPublish` picks the step (default: the last that succeeded), builds the body (output plus a
  one-line footer with the run id), applies the destination's limit and returns a `digest` over target, title and body.
  `publish` recomputes everything from the stored run and refuses on a digest mismatch or a duplicate in flight. Notion
  text goes through `notion-blocks.ts` (headings, lists, to-dos, quotes, fenced code with a language map; chunks of 2000
  characters per rich-text element and 100 blocks per request).
* **Storage.** Connection settings live in `settings.json`; tokens in `secrets.json` under `integration:github` and
  `integration:notion`.

### 8b-2. Obsidian vaults

Decision and reasons: [ADR-0109](adr/0109-obsidian-vault-integration.md). A vault is a local folder, so none of `ApiHttp` applies; the file rules do.

```
settings.integrations.obsidian.vaults ─ ObsidianVault (core/integrations/obsidian.ts: the one door to the files)
  ├─ obsidian-work.ts       notes → WorkItem (inbox, {{item}}), assigned notes + vault description for autopilot
  ├─ service.ts             publish: obsidian-note / obsidian-append (preview → digest → hash-checked write)
  ├─ obsidian-context.ts    {{vault}}: buildProjectContext over the vault with forced excludes
  └─ obsidian-edition.ts    the edition only: status-line move, follow-up note (next to the task, or in a chosen folder: ADR-0136)
shared: frontmatter.ts (strict header reader, one-value rewrite) · obsidian-markdown.ts (inertForObsidian) ·
        obsidian-publish.ts (the note text) · obsidian-helpers.ts (vault list rules, used by core and mock)
```

* **Access.** Relative path check, real path inside the vault, no symlink, hidden folders skipped, size and count caps. A write re-reads
  the note and compares its sha256 right before the atomic rename (`NOTE_CHANGED` otherwise); a new note uses `wx`.
* **Autopilot.** `AutopilotConfig.source` is `notion` or `obsidian`; `autopilotRequestId` keeps the Notion key and hashes any other task.
  The assisted app never writes the vault; the edition moves a note by `setField(status)` only.

### 8c. Pull request checks, fixes and descriptions

Decisions: [ADR-0021](adr/0021-pushing-a-fix-to-the-pull-request-branch.md),
[ADR-0022](adr/0022-following-pull-request-checks-and-proposing-fixes.md),
[ADR-0023](adr/0023-the-ai-section-of-a-pull-request-description.md). Pure shared code: `shared/ci.ts` (schemas, the verdict
over check runs, `isSettledRed`, staleness) and `shared/pr-description.ts` (the marked section).

```
settings.integrations.github.ci ─┐
ci-watches.json (CiWatchStore) ──┼─ CiWatcher (ci-watch.ts) ── fetchStatus ─ GithubClient.getPrStatus ─ ApiHttp
                                 │      │  30 s tick, per-watch due time, ETag, back-off
                                 │      └─ onRed (once per head SHA, only when nothing runs) ─ createCiFix (ci-fix.ts)
                                 │             ├─ failureLogs → prepareCiLog (ci-logs.ts: strip, scrub, defuse, cap, fence)
                                 │             └─ manager.start({requestId: ci-fix:…, origin: PR}, 'ci') → run stops at its `after` gate
integrations.pushFix(runId) ─ branch+repo from GitHub, folder from the run ─ gitPush (core/git.ts) ─ event git.pushed
previewPublish(github-pr-description) ─ getPrBody ─ applyAiSection ─ digest(whole new body) ─ publish ─ setPrBody (PATCH)
```

* **Poller.** `CiWatcher` is a state machine over injected `list/create/update/remove/fetchStatus/onRed` and an injected
  clock, so tests run it on fake time. A watch is updated with `update(ref, patch)` (applied atomically in the store; a
  watch removed meanwhile is not resurrected). `fetchStatus` receives the previous ETag and status: the GitHub client
  sends `If-None-Match` for the pull request and for the check runs of the same commit and answers `notModified` only when
  both are 304. If `onRed` throws (a transient error reading logs) the commit is retried after the normal back-off, also
  when GitHub keeps answering 304.
* **Policy.** `decideCiFix` is pure: off → ignore; not open → ignore; something still running → wait; SHA already in
  `fixedShas` → ignore; nothing a patch can fix → skip with a reason; attempts used up → skip with a reason; otherwise start.
  `fixedShas` is appended only after the run was created, so a refused start (daily budget) costs no attempt.
* **Logs.** `GithubClient.failureLogs` reads at most six failed checks. The job-log request is made with
  `followRedirects: false`; the `Location` must be https (or the API's own origin when that is plain-http loopback) and
  an allowed host (`*.githubusercontent.com`, `*.blob.core.windows.net`, the API origin); it is fetched by a second
  `ApiHttp` that sends no credentials and asks for the tail with `Range`. `ci-logs.ts` does the rest.
* **Description.** `buildDescriptionPreview` fetches the current body, writes the marked section into it with
  `applyAiSection`, and returns the whole new body; `publish` rebuilds it, compares the digest, and PATCHes. The marker's
  SHA is the head the run started from (`WorkOrigin.headSha`), so a draft written for an older commit is recorded as
  such. The watch stores it too (`describedAtSha`).
* **Storage.** `ci-watches.json` (array of `CiWatch`, invalid entries dropped on load). Settings: `integrations.github.ci`
  `{watch, autoFix, factoryId}`, all off by default and optional so older settings files stay valid.
* **Per factory ([ADR-0039](adr/0039-following-checks-is-chosen-per-factory.md)).** A `pull-request` step may carry
  `afterOpen {follow, autoFix, fixFactoryId}`. `PullRequestService.open` calls the `followChecks` dependency (wired in
  `createAppServices` to the CI service's `watchPr`) once the pull request exists; it does nothing unless the app-wide
  `ci.watch` is on, and `autoFix` is `afterOpen.autoFix && ci.autoFix`. The engine records a `ci.watch.added` event.
  `stripAfterOpenAutoFix` (`core/portability.ts`) resets `autoFix` on import, flow files and templates. `ci.factoryId` is
  only a read-only last fallback for watches without a factory.

### 8e. Unattended work lives in the edition (ADR-0110)

The assisted app has no project autopilot and no automatic approval. `assistedPolicy` (`shared/autonomy-helpers.ts`) puts every
policy back to asking: `createAppServices(host, { autonomy: 'assisted' })` applies it when a policy is saved and again when a run
freezes it (`RunManager.deps.clampAutonomy`). The default is `unrestricted`, which is what the autonomous edition uses. The shared
machinery the edition builds on stays here: the `autopilot` run trigger, `shared/verification.ts` (categories, rules, block
parsers), `stopWhenVerified` loops, the *Autopilot* template and `CiService.pushAutopilotFix`. See
[ADR-0093](adr/0093-a-second-edition-in-the-same-repository.md).

**How a task is verified (ADR-0115 to ADR-0117).** Review steps never edit: they read in the project folder, the `{{diff}}` they get starts
with the names of every changed file and says where a cut copy continues, and the task coverage review has a larger diff budget and the
middle model tier. A fix step in the first round of a verified loop is skipped while no check has run and no earlier answer left a file unwritten (`{{steps.file-notes.output}}`). A verified loop does not run a category again once it passed, until one last round that runs all of them (it may
come one round past the limit). When that last round fails at the limit, once per run one more round fixes what it found and one confirms it
([ADR-0175](adr/0175-a-late-finding-gets-one-fix-round.md)). The task coverage is not asked again about the files it just passed on, and an
Autopilot run that had passed everything and then met a review that disagrees ends its loop as `held`: the pull request opens with what is
open, `TaskRow.needsPerson` is set and the app never merges it ([ADR-0176](adr/0176-the-same-files-are-not-judged-twice-and-a-late-disagreement-waits-for-a-person.md)). It ends early when no round had fewer failing categories than the first of the last three. A task
of size XL is cut into slices (L was too, until ADR-0142) by a plan step and built one per pass of a loop that runs the project's tests after each, before the
whole change is verified. The engine keeps the ledger of those slices (`Step.itemsFrom`, `StepRun.ledger`, `shared/slices.ts`,
[ADR-0133](adr/0133-the-engine-keeps-the-slice-ledger.md)): a pass gets its slice as `{{each}}`, the other titles as `{{each.done}}` and
`{{each.todo}}`, and the last pass's notes without its files as `{{steps.slice.notes}}`; a slice is done when the checks pass, gets one retry,
and each pass starts its own conversation.

**The end-to-end specs a change touches (ADR-0156).** The edition adds a `changed-specs` command step after `baseline` in the verification
loop, with `Step.changedSpecs` set and the project's end-to-end script and `--` as its literal command. Before the step's gate, the engine
asks `EngineHost.changedSpecs` (`core/changed-specs.ts`: `gitChangedSince` against the merge base with `Run.workspace.base`, then
`resolveProjectPath` for each file) and filters the answer again (`shared/changed-specs.ts`). Then it runs the command with those paths
as an argument vector, never a shell, and records them in `StepRun.specs`. With no spec, the step is skipped. The reviewers, the fix step
and the pull request read the result, and the pull request's text is built from the stored run.

**The browsers a runner needs (ADR-0157).** After the worktree's install, `afterWorkspace` runs `detectTestTools` (`core/editions/autopilot/commands.ts`): for Playwright or Cypress declared in `package.json` and installed in the worktree, a fixed `install` from the local binary (`npx --no`, `pnpm exec`, `bunx --no-install`), as an argument vector, never `--with-deps` and never a project script. A failure ends the run with fixed words before the first step.

**A task on the wrong base (ADR-0138).** The edition sets `Step.reportsBase` on the implement step. In an `autopilot` run, and only in
the first pass of a loop, the step reads `BASE_CHECK_RULE` and may answer with a `base-check` block naming the branch the code is on and
the paths missing here. `shared/base-check.ts` checks the block's shape, the engine keeps it as `StepRun.baseReport` and stops the run
(`WRONG_BASE_ERROR`) before anything is applied. The lifecycle asks `BasePort`: the branch guard, then `gitCheckTaskBase` with what is
on this machine (no fetch). A branch that holds up starts the task again, once (`TaskRow.baseBranch`, `baseMoves`), from a new worktree
cut from it, and the pull request targets it. Everything that means the task's base reads `taskBase(row, config)`. When the branch
below has landed, the lifecycle moves the pull request onto the integration branch (`PullRequestPort.baseLanded`, `retarget`); merging
stays integration-only.

### 8f. The two apps open each other (ADR-0111)

`app.sibling()`, `app.openSibling()` and `app.openSiblingDownload()` (no arguments) tell a window whether the other app is
installed, start it, or open its download page. `Host.sibling` is a `SiblingLauncher` built by `createShell({ sibling })` from a
`SiblingDescriptor` that each entry point fixes (name, bundle id, executable, https download page); `core/sibling-launcher.ts`
locates the app and starts it as an argument vector (`open -b <bundle id>` on macOS, a detached `spawn` on Linux) with an
allow-listed environment. The renderers share `shared/sibling-helpers.ts` (what a press does) and each draws its own button.

### Custom templates

A template the user saved lives in `templates/<id>.json` (`CustomTemplateSchema`, `core/templates/custom.ts`,
`TemplateStore`). Saving re-reads the factory from its store and keeps only the reusable shape: steps, prompts, context
settings (without `projectPath`), input hint and default skill names. Trust, schedule, budget, pin and the own-skills
opt-in are never stored, so using a template yields a factory that is untrusted and unscheduled, like an import
([ADR-0027](adr/0027-custom-templates-from-factories.md)). `templates.list` returns shipped templates first, then the
user's (`custom: true`); only those can be edited or deleted. Step provider choices that no longer exist are cleared
when a template is used (`scrubStepProviders`, shared with import).

Templates are editable ([ADR-0045](adr/0045-editable-templates-and-the-two-creation-flows.md)): `templates.saveFromShape`
updates a template of yours or saves a copy, always through `customTemplateFromFactory`; updating a shipped one saves a
template with `replaces` set, which `templates.list` and `createFromTemplate` prefer, and `restoreShipped` removes.

A template carries the factory's named roles ([ADR-0146](adr/0146-named-roles.md); `roles-helpers.ts`, applied to the frozen factory in
`createRun` and to the model choice in `resolveStepModel`) and a `version` that goes up each time its shape is saved again
([ADR-0149](adr/0149-factories-follow-their-template-s-versions.md)). A factory records `templateVersion`; `factories.templateUpdate`
compares it with the template it follows (`shared/template-updates.ts`, used by the core and the preview alike) and
`applyTemplateUpdate`, on a press for the version the person saw, takes the template's steps and model choices. Command trust is
switched off when the new steps run command text the factory did not have; policy, budget, schedule, project, roles and scorers stay.

### Scores and comparisons

After a run succeeds, `core/scoring.ts` grades it against the factory's rubric scorers that sample it (`scorers`, reset to
`sampling: 0` on import), on the `fast` tier, never awaited by the run and skipped when a daily limit is reached; what it spends is
counted by `spendReport`. Only an exact label from the scorer's list counts (`shared/scoring-helpers.ts`); records go to `scores.json`
([ADR-0147](adr/0147-rubric-scores-after-a-run.md)). A run records the commit it started from (`baseCommit`, `baseDirty`;
`gitBaseCommit`), and `runs.compare` starts a manual run of the same factory and input under another preset in a worktree at that
commit (`compare/<runId>`), refusing a dirty base unless the person accepts it
([ADR-0148](adr/0148-a-run-records-its-commit-and-can-be-compared.md)).

### Run start guards and workflow files

`RunManager.start` implements the idempotency key ([ADR-0017](adr/0017-run-start-guards-idempotency-and-daily-budget.md))
and calls the daily limits guard (`assertDailyLimits`) for start, re-run and resume
([ADR-0028](adr/0028-daily-limits-per-provider-and-forecast.md)). The guard lives in `core/spend.ts`; the logic is the
pure `src/shared/spend.ts`:

* `tallyRun` sums model usage per provider from the step runs, skipping steps a resume copied (they started before the
  run did). `spendReport` adds up today's runs (local midnight) against `settings.dailyBudgetUsd` / `dailyMaxTokens`
  and each provider's `dailyBudgetUsd` / `dailyMaxTokens`.
* `plannedProviders` runs the model resolver over the factory's enabled model steps (into loops and groups); core adds
  the first usable provider when a step has none at any layer.
* `checkDailyLimits` reports `reached` limits (blocking: the all-providers limit, and those of the planned providers)
  and, given an estimate, `will-exceed` (mean of recent runs passes it) and `may-exceed` (the costliest one would).
* `estimateNextRun` takes the factory's last 10 successful runs (else finished ones that used a model).
* Limits nest ([ADR-0058](adr/0058-narrower-limits-never-above-wider-ones.md)): `globalCeilings` / `ceilingProblem` keep a
  provider's daily limit and a run budget at or under the all-providers daily limit in the UI, and every run freezes
  `runDailyLimits` as `Run.dailyLimits`. The engine's budget check calls `runLimitExceeded` (this run's own spending
  against them) before the factory budget, so a run stops at a daily limit as well.

The bridge exposes `spend.today()` and `spend.forecast({ factoryId, providerId?, model? })`; the Task tab shows the
forecast and confirms on `will-exceed`, and Settings → General and the provider editor show today's use per limit.
`core/project-flows.ts` reads and writes
`.factory/flows/*.flow.json` and the folders `.factory/flows/<name>/flow.json` with their `prompts/*.md` through the confined
file helpers ([ADR-0018](adr/0018-workflows-as-files-in-the-project.md), [ADR-0143](adr/0143-workflow-folders-with-prompts-as-markdown.md)).
`shared/flow-folder.ts` splits and joins the prompts; a file name comes from the step's position and title, never its id.

### 8d. Updating the app

`core/updates.ts` decides when to look for a new release and what the UI is told; `main/updater.ts` wraps
electron-updater behind `HostUpdater` ([ADR-0038](adr/0038-the-app-updates-itself-from-github-releases.md)). With
`settings.checkForUpdates` on (the default) it checks 15 s after launch and every 24 h while the app is open; "Check now"
always works. A newer version downloads in the background and is verified against the sha512 in the release's
`latest-*.yml`. The state (`idle` → `checking` → `up-to-date` | `downloading` → `ready` | `manual` | `error`) is pushed to
the renderer on the `factory:update` channel and shown in Settings → General and, once ready, in the sidebar.
`updates.install()` quits and installs, and is refused while a run is in progress. The AppImage and a signed macOS app also
install a staged update when they quit; a .deb waits for the button because `dpkg` needs the user's password. A macOS
copy without a Developer ID signature skips Squirrel: on the button, `main/mac-self-install.ts` extracts the verified zip
next to the bundle with `ditto`, checks the bundle id and version, swaps the bundles and relaunches
([ADR-0081](adr/0081-unsigned-macos-builds-replace-their-own-bundle.md)). When it cannot (folder not writable, run from
the disk image) it throws `InPlaceInstallUnavailable` and the state becomes `manual`.
Development builds, unpacked folders and `FORGELOOP_DISABLE_UPDATES=1` report `unsupported` and never check.

### 8e. Closing with unsaved edits

The page reports what is unsaved on `factory:unsaved` (`features/shell/unsavedSync.ts`, and `lib/unsaved.ts` in the Autopilot edition: fixed words only), and `main/leave-guard.ts` asks before the
window closes, the app quits or an update installs ([ADR-0179](adr/0179-the-app-asks-before-it-closes-with-unsaved-edits.md)). It asks before
`services.shutdown()`, so Cancel leaves the runs going. "Start over" releases the guard: its restart is never held back.

### Projects

A saved project ([ADR-0043](adr/0043-projects-inherited-by-factories.md)) is a folder with the settings that belong to it.
Every factory points at exactly one with `projectId` ([ADR-0046](adr/0046-every-factory-belongs-to-a-project.md)) and uses its
folder, file settings and workspace live; it stores none of them. A factory never changes project (copy it with
`factories.duplicate`), and `factories.save` refuses one without a project. `createAppServices` reads factories through `resolveFactory` (`shared/project-helpers.ts`) and stores
them through `toStoredFactory`, so the engine, scheduler and CI service only ever see a complete factory. The task a run
is given is `factory.task`; `planner.proposeSetup` suggests a name, model strategy, steps (tier, skills, remember and a condition on an earlier step each) and skill
names from it, and the renderer applies only what the user ticks. A proposed `plan` step gets `askQuestions` from code (ADR-0061); the model's text never sets it.

Archiving and cleaning up ([ADR-0044](adr/0044-archiving-and-cleaning-up.md)): a project, a factory and a run can carry
`archivedAt`. `runs.list` hides archived runs unless `archived` says otherwise, and a run summary keeps the `projectId` of
the factory it froze, so a project's runs can be found after the factory is gone. `removeFactory` and `projects.delete`
(in `createAppServices`) delete or archive the runs first and refuse while one is active; `runs.archive` and
`runs.deleteMany` skip active runs and report `{ done, skipped }`. The scheduler is given only factories that are not
archived, and `RunManager.start` refuses an archived one. The sidebar's factories and the History selection are built from the
pure helpers in `renderer/lib/projectTree.ts`.

## 9. Storage layout

```
<userData>/data/
  factories/<id>.json      one file per workflow (easy to back up and diff)
  factories/.versions/<id>/<ts>.json   earlier shapes of a factory, at most 20, machine-local and never exported ([ADR-0071](adr/0071-needs-you-usage-history-and-refine.md))
  templates/<id>.json      one file per template the user saved from a factory
  projects/<id>.json       one file per saved project (folder, file settings, workspace; never exported)
  providers.json           provider configs (no secrets)
  secrets.json             encrypted keys
  settings.json  memory.json
  skills/<name>/           imported skills (text only)    skills.imports.json   where each came from (URL, commit)
  skill-trust.json         which skill content hashes the user trusted
  ci-watches.json          pull requests being followed (no secrets)
  scores.json              rubric scores of finished runs, at most 2000, machine-local and never exported (ADR-0147)
  runs/<runId>/run.json    latest state incl. frozen factory
  runs/<runId>/summary.json   the history-list row of the run (rebuilt from run.json when missing); `archivedAt` lives in both
  runs/<runId>/events.jsonl   append-only audit trail
```

All writes are atomic (temp file + rename) and serialised per file. Records that fail validation are skipped
rather than crashing the app.

`<userData>` is `<appData>/Forgeloop` (`~/.config/Forgeloop`, `~/Library/Application Support/Forgeloop`), or the
`--user-data-dir` given on the command line. Only the current stored shapes are read: data written by earlier
pre-release versions is not migrated ([ADR-0048](adr/0048-no-compatibility-with-pre-release-data.md)).

## 10. Why this fits a senior developer's day

* **Keyboard-first**: command palette for every action, shortcuts for navigation and running.
* **Control over autonomy**: gates put the human exactly where judgement matters (plan approval, before code is
  applied) and nowhere else; loops automate the review/refine grind with a hard cap.
* **Backend freedom**: switch between a subscription CLI for heavy lifting, an API key for scripted use and a
  local model for private code — per factory, per step or per run.
* **Reproducible and auditable**: every run stores the frozen workflow, the exact rendered prompts, outputs,
  token usage and a gap-free event log, and can be re-run or exported.
* **Context you can see**: the context inspector shows exactly what the model will receive.
* **Shareable**: workflows export as versioned JSON without paths or secrets.

## 11. Testing

`npm test` covers templates, path/artifact safety, project context (including symlink escapes), the engine
(gates, loops, conditions, parallel groups, reject-with-feedback, cost and budget, resume, retries,
cancellation, precedence), GitHub and Notion against local fake servers (redirects, size caps, timeouts, error
mapping, token scrubbing, pagination, hostile refs, a fake `gh`), runs started from items, publishing with digest
checks, workflow files, real shell commands (environment, process-group kill, output cap), device targets (mutex, manager, browser driver,
the device environment rules, release on every run outcome), git against real
temporary repositories (skipped if git is missing), the scheduler on fake time, the pull request watcher (intervals, ETag and 304, back-off, one event per commit), the fix policy
(attempt cap, idempotent request id, refused starts), CI log scrubbing, the description markers (round trips, forged and damaged
markers), `git push` against local bare remotes, the setup check, every provider
against local mock servers or fake CLIs, and full run flows through the service layer. UI logic that is pure (event reducer, template linter,
markdown parser, project-folder checks) is tested the same way.

## Autopilot: reviewers in a group

The reviewers of a verification round run as one parallel step after the task coverage (`groupReviewers`, ADR-0170). A parallel step
may set `staggerSec`, so the first child of each tier starts ahead of the others and they can read its cache. Unmeasured ways of
working are per-project switches, all off (`experiments`, ADR-0171). The round that only confirms does not run a command of the
project's checks again when `changeStamps`, taken just before it last ran, says no file changed since (ADR-0172).
