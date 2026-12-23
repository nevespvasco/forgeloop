# AGENTS.md

Instructions for AI coding agents (and humans in a hurry) working in this repository. Read this first, then
[CONTEXT.md](CONTEXT.md) for the vocabulary and [docs/architecture.md](docs/architecture.md) for the design.
Decisions and their reasons are recorded in [docs/adr](docs/adr/README.md): check there before reversing one.

## What this is

Forgeloop is a Linux + macOS desktop app (Electron, React 19, TypeScript) that orchestrates multi-step AI
workflows ("factories") for developers: model calls, shell commands, human approval gates, loops, git, history.
It is local-first: no server, no account, no telemetry.

## Commands

```bash
npm install
npm run check        # typecheck + unit/integration tests: run before every commit
npm test             # vitest, no Electron needed
npm run typecheck
npm run dev          # Electron with hot reload
npm run dev:ui       # renderer alone in a browser against an in-memory mock API (src/renderer/src/api/mock*.ts)
npm run e2e          # builds, launches the real app in Electron, drives the real UI and engine (needs a display)
npm run eval         # recorded reviewer behaviours on the real verification loop (ADR-0127); EVAL_OUT=file.json writes what each case did
npm run quality:changed # SonarJS rules + duplicates on changed files; npm run sonar:scan for a local SonarQube (tools/quality/README.md)
npm run bench:startup    # launch time with a seeded run history (needs a display): run before and after a change
npm run bench:streaming  # renderer CPU, long tasks and frames while a long answer streams (needs a display)
npm run pack         # unpacked app, then E2E_EXECUTABLE=release/linux-unpacked/forgeloop node e2e/smoke.mjs
npm run dist:linux   # AppImage + deb        npm run dist:mac   # dmg + zip (macOS only)
```

Definition of done for a change: `npm run check` is green; `npm run e2e` is green if you touched `src/main`,
`src/preload`, `src/core/engine`, run flow or anything the UI reads from the bridge; new behaviour has tests;
docs/ADRs updated if a decision changed.

## Layout and dependency rules

```
src/shared    browser-safe: Zod domain model, the FactoryApi contract, template renderer, artifact parser
src/core      pure Node, NO Electron: providers, engine, run manager, stores, exec, git, scheduler, services
src/main      Electron: window, menu, dialogs, safeStorage cipher, IPC dispatcher
src/preload   typed window.factory bridge (built as CommonJS: a sandboxed preload cannot be ESM)
src/renderer  React UI; talks to the app ONLY through window.factory
tests/        vitest (renderer-*.test.ts cover pure renderer logic)      e2e/  Electron smoke test
```

* `renderer → shared`; `main → core → shared`. `core` and `shared` must never import `electron` or the renderer.
* The renderer must not load Zod. Import runtime values from `@shared/domain-helpers`, `@shared/ci-helpers` and
  `@shared/skills-helpers` (and only `import type` from `domain`, `ci`, `skills`); a plain `import { x } from
  '@shared/domain'` drags every schema into the bundle. New zod-free helpers go in the `*-helpers` modules.
* Things only the host can do (dialogs, keychain, reveal-in-folder) enter core through the `Host` interface in
  `src/core/app-services.ts`. What the run engine needs from a disk or a process (staged files, terminals, artifact writes, device file
  paths) enters through `EngineHost.workspace`; the engine and `RunManager` import no Node built-in (`tests/bundle-graph.test.ts`).
* One exception to "the renderer never imports core" ([ADR-0102](docs/adr/0102-the-ui-preview-runs-the-real-engine.md)): only `src/renderer/src/api/mock*` may
  import `@core`, and the mock is compiled out of production builds. The preview runs the real run engine on in-memory adapters; `tests/renderer-boundary.test.ts` enforces it.
* Path aliases: `@shared/*`, `@core/*`, `@/*` (renderer). There is deliberately no `baseUrl`.

## Adding a capability: the order that keeps the compiler on your side

1. **Contract**: types in `src/shared/domain.ts` (Zod schema first, derive the type), methods in `src/shared/api.ts`.
2. **Core**: implement in `src/core/**` and expose it in `createAppServices` (`src/core/app-services.ts`).
3. **Bridge**: list the method in `BRIDGE_METHODS` (`src/shared/bridge-methods.ts`). The preload is built from that table and
   main refuses any name not in it; a method missing from the table, or a name that is not in `FactoryApi`, fails the build.
   `src/main/index.ts` dispatches generically over the service object; it normally needs no change.
4. **UI**: renderer feature code, plus the **mock API** (`src/renderer/src/api/mock*.ts`) so `dev:ui` keeps working.
   A rule that both the core and the mock apply (import, conditions, what travels in an export) lives once in `src/shared`
   (`factory-portability.ts`, `condition-helpers.ts`) and both call it; add a scenario to `tests/api-contract.test.ts`, which
   runs the same calls against `createAppServices` and `createMockApi`.
5. **Tests** for each layer you touched, then an e2e assertion if it crosses the bridge.
6. **Docs**: README (user-facing), `docs/architecture.md` (design), an ADR if you made or changed a decision.

Persisted shapes change **additively** (optional fields or Zod defaults). Breaking a stored shape needs a
`SCHEMA_VERSION` bump and a migration on load/import.

## Security invariants (never weaken; add tests when you touch them)

> **Autonomy policies** ([ADR-0052](docs/adr/0052-autonomy-policies.md), narrowed by ADR-0110): the approval rules below are the defaults of the
> `supervised` preset. The user may relax them per factory or app-wide through one policy that is machine-local, never exported and
> reset on import. Code asks `core/policy/decide.ts`; it never hard-codes "always ask". Secrets, Electron hardening and the
> "model output and files are hostile" rule are not part of the policy and stay fixed.

* **Secrets**: never in `ProviderConfig`, logs, events, exports or the renderer (it sees `hasSecret` only).
  Stored per provider via `safeStorage` ([ADR-0005](docs/adr/0005-credentials-in-os-keychain.md)).
* **Model output, imported files and UI input are hostile.** Treat any string from them as untrusted.
* **What leaves the machine with a factory** is one table: `FACTORY_FIELD_POLICY` in `src/shared/factory-portability.ts`, a
  `Record` over every `Factory` field (`travels`, `local`, `reset-on-import`). Export, committed flow files and import all go
  through `toPortable` / `toImported`. A new `Factory` field does not compile until it is classified there.
* **Commands**: command steps run the literal text, never templated; they pause for approval unless the factory has
  `trustCommands`; imports always reset `trustCommands` and `schedule.enabled`; the child gets an allow-listed
  environment ([ADR-0010](docs/adr/0010-command-steps-approval-and-trust.md)).
* **Device steps** ([ADR-0036](docs/adr/0036-device-steps-for-emulators-and-simulators.md)): no value a user or a file typed is ever shell
  text on this machine. Actions are fixed programs with separate arguments (`DeviceActions` in `core/devices/android.ts` and
  `ios.ts`; tests through `runCommand`'s `argv`); the only shell is `adb shell` on the phone, fed through `quoteForDeviceShell`.
  Free-text fields are length-capped in the schema so a draft saves, and checked strictly by `deviceConfigIssues` before the
  approval and again in the drivers, so keep both in step when you add an action. A device step asks like a command, and
  project files are found with `resolveProjectPath` before anything boots. **Run the app** ([ADR-0065](docs/adr/0065-running-the-app-web-several-platforms-on-demand.md)):
  a web platform's command is literal text split into an argument vector and spawned by `startProcess`, never a shell or a
  template; its URL is loopback `http(s)` only (`isLoopbackHttpUrl`, re-checked in `main` before `openExternal` and
  `capturePage`); a server that already answered is the user's own and is never stopped by us; unattended runs never leave a
  server running past the run; `Project.runApp` is machine-local and never exported.
* **Files**: everything that touches the user's project goes through `core/artifacts.ts`,
  `core/project-files.ts` or `core/context/project-context.ts` (relative-path check, realpath-inside-root,
  no symlink following, size caps). Applying an artifact re-derives its content from the stored run and ignores
  what the UI sends back ([ADR-0009](docs/adr/0009-artifact-application-safety.md)). The one exception is a CLI provider's
  own edits on an attended run with a project folder, never on `schedule`/`ci` runs unless the factory opted in with
  `unattendedCommandAccess` ([ADR-0031](docs/adr/0031-cli-providers-may-edit-the-project.md),
  [ADR-0034](docs/adr/0034-cli-command-access.md)). On an unattended run only `generate`/`refine` steps edit, a path outside the
  folder (`namesPathOutside`, real path) is refused without asking, and the autopilot's worktree changes lose new links and oversized files
  before review ([ADR-0140](docs/adr/0140-the-autopilot-edits-its-own-worktree.md)).
* **Command access** (Claude CLI only; ADR-0034): `commandAccess` and `unattendedCommandAccess` are never exported, never in a
  committed flow file, and reset on every import. The ask-first list wins at every level, so never use `bypassPermissions`.
  The approval bridge fails closed: its socket lives in a `0700` folder, every question carries the token, and an
  error or a missing answer is a denial. A request is judged on its whole text and shown whole; one over `MAX_ASK_TEXT` is refused in `commandGate`, never cut. Entries go through `isValidCommandPattern` before they reach a permission rule.
* **ACP agents** ([ADR-0053](docs/adr/0053-acp-client-provider.md)): everything an agent sends is hostile and goes through `core/providers/acp/schemas.ts`
  (caps, control characters removed, unknown shapes dropped). Every permission question goes through `decide`; the agent is only ever
  answered `allow_once` or `reject_once` ("always" lives in the app, per run); an unreadable or unanswerable question is a refusal.
  Files an agent reads or writes through the app go through `core/acp/overlay.ts` (confined, credentials refused, staged); terminals it
  asks for run through `core/acp/terminals.ts` as an argument vector, never a shell ([ADR-0054](docs/adr/0054-agent-files-and-terminals-through-the-app.md)).
* **Provider output for limits** ([ADR-0069](docs/adr/0069-reading-provider-allowance-windows.md)): the Claude CLI's stream-json lines are hostile. They go through `core/providers/claude-stream.ts` (schema per line, numbers checked, over-long and unknown lines dropped, never fatal); `quota.json` is machine-local and never exported; a subscription's dollar figure never counts against a dollar limit. Its tool calls ([ADR-0180](docs/adr/0180-every-step-of-a-task-can-be-read-in-full.md)) go through `claude-tools.ts`: capped, scrubbed, what was read is not kept, and a credential file's output and changes are withheld. The page draws a run's texts as plain text only.
* **Context**: credential files (`.env*`, keys, `.npmrc`) are in the default ignore list and only the user's own UI may
  switch them off; imports, flow files and templates strip those switches (`stripSecretDefaults`) and the inspector alerts
  on included files that look like credentials ([ADR-0030](docs/adr/0030-context-ignore-defaults.md)).
* **Skills**: skill text is untrusted instructions. Never execute anything in a skill folder, never template-render skill
  text (append it after rendering), never load a skill whose content hash is not trusted without a gate, never read the
  user's own skills unless allowed, and keep imports pinned to a commit and untrusted
  ([ADR-0020](docs/adr/0020-skills-untrusted-instructions.md)).
* **Skill scan** ([ADR-0075](docs/adr/0075-scanning-skill-content.md)): `shared/skill-scan.ts` is pure and offline, a hint only. Nothing in a policy, the engine or a trust call may read a scan result; trust stays the reviewed hash. Keep rules linear (line cap, no unbounded scans).
* **Optional skill scanner** ([ADR-0077](docs/adr/0077-optional-external-skill-scanner.md)): off by default, machine-local setting, key in the secret store only. Runs only on a press of Deep scan, via `execFile` with an argument vector on a staged `0700` copy, allow-listed environment (the key only with the cloud switch on), time and size limits; its JSON is hostile (`parseScannerOutput`). Findings are hints and never touch trust or policy.
* **Projects and proposed setups** ([ADR-0043](docs/adr/0043-projects-inherited-by-factories.md),
  [ADR-0046](docs/adr/0046-every-factory-belongs-to-a-project.md)): every factory belongs to one project, chosen when it is
  created and never changed (`factories.save` refuses none and refuses a move; copying goes through `duplicate`). The project
  owns the folder, the files the model sees and where a run works; a factory stores none of them. A project holds an
  absolute path, so it is never exported and an export or import never carries `projectId`. Read factories through `resolveFactory` and store them through `toStoredFactory`; never write a
  factory's change into its project. Deleting or archiving ([ADR-0044](docs/adr/0044-archiving-and-cleaning-up.md)) never touches a run that is
  active, never deletes templates or the project folder, and `archivedAt` is never exported (imports clear it). `planner.proposeSetup` sends the task as data and only skill *names*, filters the answer to skills that
  exist, and only suggests: the UI applies what the user ticked.
* **Forgeloop's MCP server for agents** ([ADR-0056](docs/adr/0056-forgeloop-tools-plans-and-questions-for-acp-agents.md)): a `0700` folder, `0600` socket, a per-step token (timing-safe), serialised calls, capped lines and results, fail closed. Memory saves go through the autonomy policy, only trusted skills are served (text never rendered), and `human_ask` is refused when nobody can answer. Agent plans and questions are untrusted text: capped and validated.
* **Forgeloop as an ACP agent** ([ADR-0057](docs/adr/0057-forgeloop-as-an-acp-agent.md)): off by default and machine-local. A `0600` socket in a `0700` folder, a random token checked first (timing-safe, short deadline, few connections), the endpoint file `0600` and removed with the setting. A session only opens on a folder that is a saved project; runs start through `RunManager` with trigger `acp`, never around it. Only an explicit *Approve* approves a gate; everything else, a lost client included, rejects. Client input is untrusted and capped.
* **For each item** ([ADR-0072](docs/adr/0072-for-each-item-steps.md)): off by default (Settings default, factory `inherit`/`on`/`off`,
  frozen on the run as `Run.forEach`); `Factory.forEach` resets on import. Items come from model output: parsed and capped by
  `parseItemList`, used only as `{{each}}` (single-pass), never in a command. At most 50 items and 8 copies; the copies start only
  after `decide({ kind: 'for-each' })`; the run budget is checked before each copy.
* **Failure ledger and manager** ([ADR-0118](docs/adr/0118-failures-are-kept-in-a-ledger-not-in-memory.md), [ADR-0119](docs/adr/0119-a-manager-finds-the-cause-and-fixes-once.md)): `failures.json` is machine-local, never exported and not a `Factory` field. A record is built from what the engine recorded; its message is hostile text (`cleanFailureMessage`: scrubbed, defused, capped), never a command or a template. A repeat becomes a project note only on a press, from fixed wording. The manager only answers: cause and action are fixed words (`parseDiagnosis`), there is no skip action, text is inert, at most three diagnoses per run and one per failure, and a fix is a person's press that resumes through `RunManager.resumeWithFeedback` (never through `runs.resume`), once per failure, for model steps only. Never start a run from a diagnosis in the assisted app. In the edition ([ADR-0120](docs/adr/0120-the-edition-manager-retries-a-failed-task-once.md)) the manager acts only with the project switch `managerActs` (off by default), once per task (`managerFixes`), through the same `mayFix` rules, on a task's own failed run only; nothing the model wrote is posted to a tracker, only fixed cause labels.
* **Gates with choices** ([ADR-0145](docs/adr/0145-gates-open-on-a-condition-and-ask-for-a-choice.md)): only model steps offer named answers. A policy never settles such a gate; with nobody to answer it fails, the ACP agent refuses it, and `resolveApproval` refuses a choice that was not offered. A command, device or pull-request approval always shows what will run, never a choice.
* **Template updates** ([ADR-0149](docs/adr/0149-factories-follow-their-template-s-versions.md)): a factory takes its template's newer steps only on a press, for the version the person saw. It never changes policy, budget, schedule, project, roles or scorers, and switches command trust off when the new steps run command text the factory did not have.
* **Rubric scores** ([ADR-0147](docs/adr/0147-rubric-scores-after-a-run.md)): only after a succeeded run, never awaited by it, on the factory's `fast` tier, skipped when a daily limit is reached, and what it spends counts toward the limits. The answer is hostile: only an exact label from the scorer's list counts (`parseScoreAnswer`), its number comes from the scorer, the reason is inert. `scores.json` is machine-local and never exported; an import sets every scorer's `sampling` to 0. Nothing starts from a score.
* **Follow-ups** ([ADR-0084](docs/adr/0084-follow-ups-the-agent-proposes.md)): the `followups` block in a model's answer is hostile: it goes through `shared/follow-ups.ts` (caps, control characters removed, deduped, only the accepted answer counts). Nothing starts from one: a run, a factory draft, an issue or a dismissal is always a person's press. An issue is built from the stored run (`shared/follow-up-issue.ts`), previewed and confirmed like every GitHub write, with the model's text made inert.
* **Git**: `execFile` only (never a shell), `--` before paths, validated ref names, hardened flags
  ([ADR-0014](docs/adr/0014-git-via-execfile-hardened.md)).
* **Electron**: contextIsolation, sandbox, strict CSP (no `eval`, hence Zod `jitless`), navigation and
  `window.open` blocked, permissions denied, IPC sender URL checked ([ADR-0004](docs/adr/0004-typed-ipc-and-electron-hardening.md)).
* **Linear and Slack** ([ADR-0083](docs/adr/0083-linear-and-slack-integrations.md)): off by default, through `ApiHttp`, secrets under `integration:linear` and `integration:slack`. Linear values travel as GraphQL variables, never in query text, and a 200 answer with `errors` is a failure with the key scrubbed. Slack is publish-only: the webhook URL must match `isSlackWebhookUrl` when saved and before every post, and text goes through `markdownToMrkdwn` so output cannot form a mention or link.
* **Obsidian vault** ([ADR-0109](docs/adr/0109-obsidian-vault-integration.md)): a folder on this machine, no network and no secret (`setSecret` refuses it). Vault paths, `Project.obsidianVaultId` and `Project.obsidianContext` are machine-local and never exported. Everything that reads or writes a vault goes through `core/integrations/obsidian.ts`: relative paths checked, real path inside the vault, no symlink followed, hidden folders skipped, size and count caps, UTF-8 only, writes atomic and **hash-checked just before the rename**, a new note created with `wx` and never over another. Headers go through `shared/frontmatter.ts` (strict, no YAML library; `replaceScalar` rewrites one value's bytes); model text goes through `inertForObsidian` before it lands in a note. Note text is hostile: `{{item}}` input only, never a command. `{{vault}}` always excludes `.obsidian/`, `.trash/`, `.git/`, hidden folders and credential files. The assisted app never writes to a vault on autopilot; the edition rewrites a task note's status line only (hash-checked, body untouched), never comments, and a follow-up note has no status and no assignee. The assignee is required for intake.
* **The other app** ([ADR-0111](docs/adr/0111-the-two-apps-open-each-other.md)): `app.sibling`, `openSibling` and `openSiblingDownload` take no argument. The descriptor (name, bundle id, executable, https page) is fixed by each entry point; the other app is found and started by `core/sibling-launcher.ts` as an argument vector (`open -b`, a detached `spawn`), never a shell, never a `.desktop` `Exec=` line, with an allow-listed environment (no `ELECTRON_*`). Do not widen `Host.openExternal`.
* **Integrations** (GitHub, Notion; [ADR-0016](docs/adr/0016-github-and-notion-integrations.md)): off by default; all
  traffic through `ApiHttp` in `core/integrations/net.ts` (validated https API root, same-origin redirects only, timeout,
  size cap, token scrubbed from errors); tokens only in the secret store (`integration:*`) or from `gh auth token` per
  call; refs from the UI are re-validated (`WorkItemRefSchema`: the repo lands in an API path); service payloads are
  parsed with schemas; writes go `previewPublish` → `publish(request, digest)` with the body re-derived from the stored
  run and an `integration.published` event. Never let the UI supply what is posted. No background polling, no
  automatic writes.
* **TypeSafe judgments** ([ADR-0066](docs/adr/0066-typesafe-judged-conditions.md)): off by default, through `ApiHttp`, key under `integration:typesafe`. Sends only the condition's question and one output (capped). The answer is a validated number compared with thresholds in code; it is never text in a prompt, command or template. Doubt or failure opens the `condition` gate; with nobody to answer, a step is skipped and a loop goes on.
  The planner uses TypeSafe only behind its own switch (`typesafe.planner`, [ADR-0067](docs/adr/0067-typesafe-in-the-planner.md)): a Score per step becomes a tier and a Noul per skill name keeps or drops it, both as numbers mapped in code; any failure falls back to the model.
  Reading failing checks is a third switch (`typesafe.ci`, [ADR-0068](docs/adr/0068-typesafe-reads-failing-checks.md)): it gets only the scrubbed `renderCiFailureReport`, only suggests (an automatic fix waits, "Fix now" always runs), and any failure means the fix goes ahead as before.
* **Pull requests from a run** ([ADR-0033](docs/adr/0033-opening-a-pull-request-from-a-run.md)): a `pull-request` step always
  raises its approval gate (whatever `gate` or `trustCommands` say) and ignores text sent back with it. The plan
  (repository, branch, files, text) is built in `core/integrations/pull-request.ts` from the run, never from the UI;
  `open` re-checks the plan's fingerprint and writes nothing if the folder changed. Branch names from patterns are fixed
  tokens, sanitised and validated by git, never template-rendered. Following the new pull request's checks is the step's
  `afterOpen` ([ADR-0039](docs/adr/0039-following-checks-is-chosen-per-factory.md)): it needs the app-wide `ci.watch`, fix
  runs need `ci.autoFix` too, and imports, flow files and templates reset `afterOpen.autoFix` like `trustCommands`. `workspace.worktreeRoot` is machine-specific and never
  exported. Pushing stays `gitPush`; the pull request goes through `ApiHttp` with the existing token.
* **Code quality server** ([ADR-0137](docs/adr/0137-a-local-code-quality-server-set-up-from-the-app.md)): nothing runs until a press (`quality.setup`, `quality.analyse`); Docker only as an argument vector through `core/quality/sonarqube.ts`, with its own container, volumes and loopback port 9002, never another container or a server somebody else runs. The administrator password and the token live in the secret store (`integration:sonarqube-admin`, `integration:sonarqube`), never in the renderer, a log, an event or an argv (the scanner gets the token in its environment only). The image is pulled only with `pull: true` after the window states its size. Issues from the server are hostile: schema, scrub, one line, capped. Nothing unattended starts the server.
* Do not add network calls other than the model endpoints the user configured and the GitHub / Notion / TypeSafe hosts the user
  switched on, plus a fetch from one of the project's own https/ssh git remotes that the user asks for by pressing a button
  ([ADR-0032](docs/adr/0032-pulling-from-a-git-remote.md)), and the Autopilot's fetch of the project's remote before it cuts a task's worktree
  ([ADR-0174](docs/adr/0174-the-queue-waits-on-a-shared-cause-and-tasks-start-from-the-newest-base.md)), plus the app's own update check against its GitHub releases
  (on by default, one switch, never mid-run; [ADR-0038](docs/adr/0038-the-app-updates-itself-from-github-releases.md)),
  plus the Linear host and the one Slack webhook the user switched on ([ADR-0083](docs/adr/0083-linear-and-slack-integrations.md)), plus the readiness probe and capture of the user's own dev server, on loopback only ([ADR-0065](docs/adr/0065-running-the-app-web-several-platforms-on-demand.md)), plus the local code quality server on `127.0.0.1:9002` and the two Docker image downloads the user pressed for ([ADR-0137](docs/adr/0137-a-local-code-quality-server-set-up-from-the-app.md)).
  On autopilot runs, sandboxed commands may also reach the package registries fixed in `SANDBOX_REGISTRY_DOMAINS` ([ADR-0158](docs/adr/0158-the-autopilot-runs-any-command-inside-a-sandbox.md)).
  No telemetry. Background polling exists only for pull requests the user follows
  ([ADR-0022](docs/adr/0022-following-pull-request-checks-and-proposing-fixes.md)), and the daily update check, only while
  the app is open; never poll for anything else or write
  to GitHub without a previewed, confirmed step.
* **Attended only** ([ADR-0110](docs/adr/0110-forgeloop-is-attended-only.md)): this app has no project autopilot and no automatic approval. `assistedPolicy` (`shared/autonomy-helpers.ts`) puts a policy back to asking when it is saved and when a run freezes it; `createAppServices` does it only with `autonomy: 'assisted'` (the default is `unrestricted`, for the edition). Never add a switch that approves, skips or pushes by itself here: it belongs to the edition.
* **macOS self-update** ([ADR-0081](docs/adr/0081-unsigned-macos-builds-replace-their-own-bundle.md)): only for a copy without a Developer ID
  signature, only on the button. The zip is the sha512-checked download, extracted with `/usr/bin/ditto` as an argument vector next to the
  bundle; one real `.app` with the same bundle id and the announced version, or nothing changes. Never a password prompt, `sudo` or a
  quarantine change; never delete the only copy of the app. What cannot work throws `InPlaceInstallUnavailable` (core → `manual`).
* **CI logs are hostile**: they go through `core/integrations/ci-logs.ts` (scrub, cap, fence) and become run input, never a
  command. A fix run only proposes; pushing goes through `gitPush` and is always user-confirmed ([ADR-0021](docs/adr/0021-pushing-a-fix-to-the-pull-request-branch.md)).

## Autopilot edition (ADR-0093 to ADR-0101)

A second app lives in `src/editions/autopilot/` (Electron main, preload, renderer, `shared/`) and `src/core/editions/autopilot/` (services).
It may import `src/shared` and `src/core`, never `src/renderer`; `core` and `shared` never import the edition. Its own commands:
`npm run dev:autopilot`, `dev:ui:autopilot`, `build:autopilot`, `pack:autopilot`, `dist:autopilot:linux|mac`. Its relaxations are injected by
the edition (`autonomousPolicy`, `createAppServices(..., extend)`); `core/policy/decide.ts` and every rule above stay as they are for the assisted app.

* **The confirming round** ([ADR-0172](docs/adr/0172-the-confirming-round-does-not-run-a-command-again-on-the-same-files.md)) skips a project check only when the files are proven to be the ones the command read: stamps taken just before it ran, none `null`. Doubt runs it. A reader of the last round's checks must look past a skip that starts with `REMEMBERED_PASS_PREFIX`.
* **Held for a person** ([ADR-0176](docs/adr/0176-the-same-files-are-not-judged-twice-and-a-late-disagreement-waits-for-a-person.md)): the task coverage is not asked again about files proven to be the ones it just passed on. A loop ends as `held` only from the engine's record (`heldFindings` in `core/engine/loop.ts`), never on a failed command, check, criterion or security review. `TaskRow.needsPerson` is then set and `decideMerge` refuses: no approval, setting or fix run clears it. Reviewers' `notes` are hostile text, shown inert and never a finding.
* **The person's advisor model** ([ADR-0173](docs/adr/0173-autopilot-runs-leave-out-the-person-s-advisor-model.md)) is switched off on `autopilot` runs only, in the child's environment. Never write the person's CLI settings.
* **A round's reviewers** ([ADR-0170](docs/adr/0170-a-round-s-reviewers-run-side-by-side.md)) run in one parallel group after the task coverage; commands and device checks stay outside it. **Experiments** ([ADR-0171](docs/adr/0171-unmeasured-ways-of-working-are-off-until-switched-on.md)) are off by default; size labels are only compared, and the test map holds plain paths only, since it goes into a template.
* **Nothing in production**: every PR, push, merge and worktree base goes through `shared/branch-guard.ts`; the integration branch is required.
* **Merge** only through `shared/merge-gate.ts` (`decideMerge`): checks green, human Approve on the latest commit, threads resolved, no pending topic; doubt is a no. A project may switch on `mergeWithoutApproval` ([ADR-0112](docs/adr/0112-solo-projects-merge-without-an-approval.md), off by default): only the Approve is dropped, every other condition stays, and the record of the checks on the latest commit becomes required.
* **Protected files** ([ADR-0126](docs/adr/0126-files-an-agent-may-not-change-are-put-back-before-review.md)): before a reviewer reads, the agent's changes to instruction files, CI configuration and lockfiles are put back to the integration branch's version (`gitRevertProtected`), unless the ticket carries the exact label `autopilot:allow-protected-files`. Labels are only compared, never put in a prompt; the guard never throws into a run. On every task the same guard also takes out what a test run wrote: reports, and new baselines whose test is not part of the change ([ADR-0152](docs/adr/0152-what-a-test-run-wrote-is-not-part-of-the-change.md)).
* **Task text and tracker content are hostile**: `{{item}}` input only, never a command. Commands are detected argument vectors (`core/editions/autopilot/commands.ts`).
* **Checks that fail on the base** ([ADR-0150](docs/adr/0150-checks-that-fail-on-the-base-are-not-the-tasks-and-get-a-task-of-their-own.md)): the checks run apart and the block they print is hostile text (`shared/base-checks.ts`: only the contiguous block above the engine's line, the formatter and linter last, safe relative paths only, a list read on one side only is the task's). A prerequisite task is a row with no tracker (nothing is created, moved or commented there for it), one per project and check, never making another, at most three open, and every task returns from waiting at most three times. Only a prerequisite may run the project's fixer scripts (`ProjectCommands.fixers`); its pull request and merge follow the normal gate. Never let model text pick a check, a title or a reason for one. The project's other test scripts are found by what they are and the model is told the list and shown it in a refusal ([ADR-0151](docs/adr/0151-test-scripts-are-found-by-what-they-are-and-the-model-is-told-what-it-may-run.md)); a script that writes, opens a window or never ends is never listed, and a project's `testScripts` (names, validated) can block or add one.
* **Changed end-to-end specs** ([ADR-0156](docs/adr/0156-the-app-runs-the-end-to-end-specs-a-change-touches.md)): a `changedSpecs` command step's text stays literal (plain tokens only). The paths are git's, so they are hostile: `shared/changed-specs.ts` keeps safe relative end-to-end spec files, with no segment starting with `-` or `.`, capped at 40. The host keeps only real files inside the folder (`resolveProjectPath`), and the engine filters again. Then they run as separate arguments (`CommandRequest.argv`), never a shell, and the list is worked out before the gate so the approval shows the whole line. The pull request gets only checked paths and fixed words, never the output.
* **Test browsers** ([ADR-0157](docs/adr/0157-the-autopilot-installs-the-browsers-its-tests-need.md)): after a worktree's install, `detectTestTools` runs a fixed installer (`playwright install`, `cypress install`) from the binary the install just made (`npx --no`, `pnpm exec`, `bunx --no-install`), as an argument vector, only when `package.json` declares the tool and the binary's real path is inside the worktree. Never `--with-deps`, never a project script, never text from a task or a model. A failure ends the run before the first step.
* **Environment files**: the app reads them, never the model; key names only leave `env.ts`; the worktree `.env` is `0600`, git-ignored and filtered by value.
* **Screenshots** go to the pictures-only branch `autopilot/screenshots` (orphan, never a base, never merged) and into the description as links pinned to a commit, built from checked parts only (`shared/screenshots.ts`).
* **Proposed files** are written into the task's worktree only through `applyProposals` (autopilot runs in a worktree); fixes run the per-task fix factory, never the task's own spine.
* **The agent edits its worktree** ([ADR-0140](docs/adr/0140-the-autopilot-edits-its-own-worktree.md)): both factories carry `commandAccess` at `allowed` with the project's own checks only (`editionCommandAccess`), and `editionPolicy` refuses unlisted commands and the network. Never widen the allowed list with free text or a shell.
* **The sandbox** ([ADR-0158](docs/adr/0158-the-autopilot-runs-any-command-inside-a-sandbox.md)): where the Claude CLI's sandbox can start (`sandboxAvailable`), the access also carries `sandbox: true` and any command runs inside it, never outside: `failIfUnavailable` and `allowUnsandboxedCommands: false` always set, reads outside the working folders blocked (`blockReadsOutsideWorkingDirectories`) with only `sandboxReadable`'s tool installs, browser caches and the repository's `.git` reopened, the worktree's `.env`, home-folder tokens and credential-named variables hidden (names only), network to `SANDBOX_REGISTRY_DOMAINS` only, publishing on the ask list. `resolveRunAccess` drops it on every run whose trigger is not `autopilot`. Writes go to the worktree and `sandboxScratchFor(worktree)` next to it (never inside it: the project's checks would read it), emptied before the first step and deleted when the run ends. Never add a host, a setting a person must touch, `excludedCommands`, or a retry outside the sandbox.
* **Obsidian tasks** ([ADR-0109](docs/adr/0109-obsidian-vault-integration.md)): a task note moves only by rewriting its status line (hash-checked, never the body), a note is never commented on, and a follow-up note carries no status and no assignee. The source needs a listed vault, a folder and the assignee. A project may write its follow-ups to another tool than the one it reads ([ADR-0136](docs/adr/0136-new-tasks-may-go-to-another-tool-than-the-source.md)): only new tasks move, a note there names its original as plain text, never a link.
* **A task on the wrong base** ([ADR-0138](docs/adr/0138-a-task-starts-again-from-the-branch-its-work-is-on.md)): the `base-check` block is model output, parsed by `shared/base-check.ts` and only read in `autopilot` runs. The branch it names is used only after `assertNotProd` and `gitCheckTaskBase` (local refs, no fetch) accept it; a task moves once (`baseMoves`); anything else blocks with fixed words. A pull request's base only ever changes to the integration branch, after the host says the branch below is in it. Read a task's base through `taskBase`.
* **A task's app** ([ADR-0134](docs/adr/0134-a-task-s-app-runs-from-its-worktree-on-a-press.md)): only on a press, in the worktree of the task's stored run, with the project's saved `app` (checked by `appIssues`: an argument vector, loopback only) through `AppRunManager` under its own key with `refuseReuse`; the window names the task, never a path, command or address. Stopped before the worktree is removed and when a run needs the same address.
* **Base and queue** ([ADR-0174](docs/adr/0174-the-queue-waits-on-a-shared-cause-and-tasks-start-from-the-newest-base.md)): read a base branch name through `baseRef`/`forkPoint` in `core/git.ts`, never `refs/heads` alone. A failure every task shares (`shared/shared-cause.ts`) holds the queue and blocks nothing; the pause switch is kept on disk.
* **Task dependencies** ([ADR-0139](docs/adr/0139-a-task-is-checked-against-what-it-depends-on-before-it-starts.md)): a task's `Depende de` / `Depends on` links are only looked up (`resolveDependency`, read-only), by name under the tasks folder; a name is never a path. A dependency that is ready runs first and the dependent task waits; any other state goes ahead with a fixed-wording note; a missing, blocked or circular one is a question, asked once. The notes and the readers' `premises` block (hostile model text: `shared/premises.ts`) only ever appear in the pull request, inert. Never start a task blind when a dependency could not be read.
* **Leftover processes and rounds that cannot help** ([ADR-0169](docs/adr/0169-nothing-a-command-started-outlives-it-and-a-round-that-cannot-help-stops.md)): every command carries the mark `FORGELOOP_COMMAND_ID`; a cancel or a timeout stops what the command started in any group, and an `autopilot` run does so after every command (`reap`). The edition's sweep stops only processes that work in one of its worktrees **and** carry a mark, never while a run works there, never by port: a person's shell or server and the task's app carry no mark. A failed command's last line is hostile text (`core/command-failure.ts`: inert, capped) and stays in the round's findings, never in a tracker or a pull request. The two early stops (`ADDRESS_IN_USE_MARK`, `NO_CHANGE_MARK`) are fixed words; the edition blocks on them without asking the manager.
* **Edition state** (`edition.json`, overrides in the secret store) is machine-local and never exported. The edition bridge table is `src/editions/autopilot/shared/bridge-methods.ts`; `tests/edition-api.test.ts` checks it against the services and the mock.

## Conventions

* TypeScript strict, `noUncheckedIndexedAccess`, `verbatimModuleSyntax` (use `import type`). ESM everywhere except
  the preload bundle. Zod 4 with `z.config({ jitless: true })` set in `shared/domain.ts`.
* Errors the user should read are `AppError` (`code`, `retryable`) with a message safe to display.
* Writes go through the atomic, per-file-serialised helpers in `core/store/fs-util.ts`.
* Run events are the audit trail: `seq` is gap-free per run and persisted before it is published. Do not emit
  events around `RunManager.record`.
* Renderer: zustand stores live behind `state/hot.ts` helpers so hot reload cannot duplicate them; every screen needs
  loading, empty and error states, keyboard access and aria labels; colours, type sizes and spacing come from
  `styles/tokens.css`, and the accent is only for what the user can act on ([ADR-0019](docs/adr/0019-renderer-visual-system.md)). Buttons, title bars and menus follow one order: destructive far left, primary far right, Delete… last in a menu ([ADR-0079](docs/adr/0079-order-of-actions.md)).
  In the assisted app nothing is reachable only on hover, by a key or in the palette, a consequence is never in a tooltip or cut, a setting lives in one place, and
  the ⋯ of a factory or a project comes from `useFactoryMenu` / `projectMenuItems` ([ADR-0177](docs/adr/0177-nothing-hidden-one-purpose-per-screen.md)).
* Tests use fake providers, local mock servers, fake CLIs and temp directories. Never call a real model, a real
  account or the network. Git tests use real temp repositories and skip if git is missing.
* Commits are small and reference the issue (`feat(core): … (#32)`). Work is tracked in GitHub issues.
* Keep the product original: do not name, copy from or compare to other products in code, comments, docs, commits
  or issues.

## Gotchas

* `Step` is a hand-written interface (recursive) paired with a Zod schema cast; adding a field means touching both
  `BaseStepSchema` and keeping it optional or defaulted.
* `{{files}}`, `{{memory}}`, `{{diff}}`, `{{item}}` are computed lazily, at most once per run. Variable rendering is single-pass,
  so injected content is never re-expanded.
* Resume reuses only a *prefix* of finished top-level steps; a loop that failed goes on at its first unfinished round with its full number of rounds again, a group reruns only its unfinished children, a for-each starts whole ([ADR-0113](docs/adr/0113-resume-continues-inside-loops-and-groups.md)); a slice loop rebuilds its ledger from the passes it copies ([ADR-0133](docs/adr/0133-the-engine-keeps-the-slice-ledger.md)).
* Scheduled runs only fire while the app is open; missed slots are skipped.
* On Linux without a keyring `safeStorage` falls back to a weak key; the UI must keep showing the warning.
* Packaged-app e2e: `E2E_EXECUTABLE=release/linux-unpacked/forgeloop node e2e/smoke.mjs` (needs `--no-sandbox`,
  already passed by the script).
