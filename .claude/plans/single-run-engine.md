# Execution plan: one run engine for the app and for dev:ui

Status: draft for review. Nothing here is implemented, committed or filed on GitHub.
Origin: architecture review of 2026-12-12 (candidates A1 + A2) and the grilling session that settled Q1–Q20.

## Goal

Keep **one** run engine. Today `dev:ui` runs `MockRunEngine` (`src/renderer/src/api/mockRunner.ts`, 1,276 lines), a second
implementation of `executeRun` (`src/core/engine/engine.ts`), and `mock.ts` repeats ~16 `RunManager` rules. 53 of the mock's
60 commits in three months also changed `src/core`. After this work the mock runs the real `RunManager` and engine against
in-memory adapters, and the duplicate code is deleted.

## Decisions already taken (do not re-open without a reason)

| Q | Decision |
| --- | --- |
| 1 | The parity test for `runs` comes first, as its own change |
| 2 | Per-run state lives in one explicit `RunContext` passed to every step executor |
| 3 | Phases 2–6 are behaviour-preserving: same events, same `seq`, same `run.json`; existing tests pass unchanged |
| 4 | The engine module replaces only what `executeRun` does; `RunManager` keeps start/cancel/active runs/persistence (ADR-0008) |
| 5 | The engine runs in the browser bundle of `dev:ui` against fake adapters (no Node dev server) |
| 6 | Code that touches the machine (staging overlay, terminals, artifact writes) enters through `host.workspace` |
| 7 | The mock's scenarios move into a scripted provider/command/device host; `dev:ui` then shows real engine behaviour |
| 8 | Engine imports come from the zod-free `*-helpers` modules; a test fails if the renderer bundle loads zod |
| 9 | Keep the names "engine" and `EngineHost`; the only new glossary term is `host.workspace` |
| 10 | Per-kind executors are internal; tests cross `executeRun` with a fake host |
| 11 | Seven phases in the order below; phase 7 starts only when 1–6 are green |
| 12 | The ADR that supersedes ADR-0015 is written when phase 7 starts, not before |
| 13 | Parity scenarios listed in phase 1; the real engine is the truth, the mock is fixed; deliberate fakery is normalised, not compared |
| 14 | Issue texts are drafted below; nothing is created on GitHub without an explicit yes |
| 15 | Narrow exception: only `src/renderer/src/api/mock*` may import `@core`, only in `dev:ui`; a test enforces it |
| 16 | `RunManager` also becomes browser-safe through a `RunStorePort` and a `MemoryRunStore` (phase 6) |
| 17 | Real behaviour wins (`cancel` of an unknown run is a no-op); demo runs are seeded into `MemoryRunStore`; "fast mode" becomes a scripted provider with no pauses; no injectable clock |
| 18 | Mock-based renderer tests stay; only assertions the new behaviour forces change, each listed in the PR description |
| 19 | The scripted provider and fake host live in `mockHost.ts` next to the mock, not shared with `tests/engine-helpers.ts` |
| 20 | Phase 7 is a single change with no switch back; `git revert` is the way back |

## Out of scope (separate candidates)

B1 persistence slimming, B2 streaming re-renders, A3 step-kind descriptor, A4 splitting `createAppServices`, A5 run-list query,
C1/C2 model-cost items, D1 CI gaps, the edition `errorText` bug. None is a prerequisite here.

## Rules for every phase

* Branch from `develop`, one PR per phase. Commit messages reference the issue (`refactor(core): … (#N)`); no attribution trailers.
* `npm run check` green before every commit. `npm run e2e` (needs a display) for phases 3–7.
* Persisted shapes and event shapes do not change (AGENTS.md: additive only). Security invariants in AGENTS.md stay as they are; moving
  code behind a port must not weaken them, and the tests that cover them (`acp-engine`, `acp-sessions`, `acp-tools`,
  `engine-command-access`, `engine-autonomy`, `device-step`, `app-run`, `pull-request-step`) must pass untouched.
* A change to what users see in the real app is a bug in phases 2–6.

---

## Phase 1: parity test for `runs`

**Goal.** Make core and the mock agree on run behaviour before anything moves, and keep them honest afterwards.

**Where.** `tests/api-contract.test.ts` (today typed `Pick<FactoryApi, 'factories'|'projects'|'spend'|'skills'|'planner'|'autopilot'|'settings'>`, runs the same calls against `createAppServices` and `createMockApi`).

**Steps.**
1. Add `runs` to the tested namespaces and write one scenario per item: gate approved; gate rejected with feedback then retried; retry after a retryable provider error; loop stopping on `stopWhen` and on the limit; for-each limits; budget exceeded; resume from a failed run (finished prefix reused); step skipped by a condition; a question round; a command approval; cancel of an unknown run; start guards (unknown factory, archived, empty input); `requestId` idempotency.
2. Compare what matters: run status, step run paths and statuses, event types and order, `seq` gap-freeness, error codes. Normalise on purpose: model text, timing, token counts, ids.
3. For every difference, fix the mock (`mock.ts`, `mockRunner.ts`). Never change core to match the mock. Gaps already known from the review: mock `cancel` throws for an unknown run while `RunManager` does nothing; `resolveApproval` does not validate answers; mock summaries do not truncate `input` to 280 characters; no `recoverInterrupted` (nothing to recover in memory, note it as intentional); mock reruns and resumes check the daily budget at different points.
4. A difference that cannot be fixed cheaply goes in a short, explicit allow-list inside the test with a one-line reason.

**Done when.** `npm run check` is green and the allow-list is empty or each entry has a reason.
**Risks.** The scripted core side needs a fake provider; reuse `scripted()` from `tests/engine-helpers.ts`.

## Phase 2: no zod in the engine's import graph

**Goal.** The engine and what it value-imports stop pulling `zod` into a renderer bundle (AGENTS.md: the renderer must not load Zod).

**Steps.**
1. `engine.ts:1-37` value-imports `costOf`, `estimateTokens`, `newId`, `priceFor` from `@shared/domain`; they are defined in `domain-helpers.ts`. Repoint to `@shared/domain-helpers`.
2. `for-each.ts:6` value-imports `FOR_EACH_MAX_*` from `./domain`: move the constants to `domain-helpers.ts` (domain re-exports them).
3. `skills/render.ts` value-imports `SKILL_SOURCE_LABEL` from `@shared/skills`: use `@shared/skills-helpers`. `integrations/ci-logs.ts` reaches `@shared/ci`: use `@shared/ci-helpers`. Check the rest of the engine's graph the same way.
4. Add a test that bundles the renderer production entry (mock off) and a second bundle of the engine entry the mock will use, and fails if any module under `node_modules/zod` is included. Confirm the entry paths and the bundler (esbuild or vite) in the phase.

**Done when.** `check` green, test present and failing on a deliberate zod import.

## Phase 3: `RunContext` and internal executors

**Goal.** Split `executeRun` (`engine.ts:320–1998`) so each step kind has one internal module, without changing behaviour.

**Steps.**
1. **Safety net first.** Add a golden test that records the full event stream (types, order, `seq`, normalised timestamps/ids) of 6–8 scenarios through `executeRun` and stores it as fixtures. It must pass before and after every later commit.
2. Create `RunContext` (`run`, `outputs`, `usedProviders`, `stepScope`, `overlay`, `cacheHints`, `mcpServers`, host, signal, options) in `src/core/engine/context.ts`.
3. Move, one commit per move, in this order: `gate` (498), then the leaf producers `produceText` (1077–1290), `produceCommand` (1358), `produceDevice` (1428–), `producePullRequest` (1290), then `runLoop` (1632), `runParallel` (1714), `runForEach` (1785).
4. Replace the container if-chain (`engine.ts:1969–1972`) with a dispatch table beside the existing `producers: Record<LeafKind, …>` (`engine.ts:707`, `leaf-kinds.ts`), exhaustive with `satisfies never`.
5. Keep `executeRun(options)` and `ExecuteOptions` exactly as they are. Executors are not exported outside `src/core/engine`.

**Done when.** `check` + `e2e` green, golden fixtures unchanged, existing engine tests unmodified, `engine.ts` shrinks to wiring and the run loop.
**Risks.** The biggest phase. Do not mix in cache-plan fixes (the `for-each` gap in `planSlots`) here; file it separately.

## Phase 4: `host.workspace`

**Goal.** The engine no longer imports modules that touch the machine directly.

**Steps.**
1. `buildWorkspace` (`engine.ts:964–1050`) is the only user of `StagingOverlay` (970), `TerminalManager` (974), `writeArtifact` (995, 1030), `argvOf` and `Buffer.byteLength` (1000). Put them behind an optional `host.workspace` factory on `EngineHost`, implemented in production where the host is built (`run-manager.ts:296–343`, `app-services.ts`), absent in the mock.
2. `createHash` at `engine.ts:585` (judged-condition memo key): use a plain string key (question + NUL + text); no hashing needed in-process.
3. `Buffer` in `EngineHost` types (`187`, `190`, `1446`): `Uint8Array`.
4. Add the term **host.workspace** to `CONTEXT.md`.

**Done when.** `check` + `e2e` green; `grep` shows no `node:*` or `../acp/overlay|terminals|artifacts` import left in `engine.ts`; the security tests listed in "Rules" pass untouched.
**Risks.** Overlay and terminal confinement are security invariants (ADR-0054); the move must be mechanical.

## Phase 5: split `device-step` and `app-run/check`

**Goal.** `leaf-kinds.ts` → `app-run/check` → `device-step` → `project-files` / `devices/tools` stops dragging `fs` and `child_process` into the engine graph.

**Steps.**
1. Split `devices/device-step.ts` into a pure part (config checks such as `deviceConfigIssues`, action planning) and an fs part (`resolveDevicePaths` with `resolveProjectPath` and `isExecutable`, `device-step.ts:46–53`). Move `checkDeviceStep` and `checkAppRunStep` to `@shared` (or a pure core module).
2. `engine.ts:1536` calls `resolveDevicePaths` directly, not through the host. Route it through `host.workspace` (or a method on `host.devices`); decide in the phase and note it in the PR. Project files must still be found with `resolveProjectPath` before anything boots (ADR-0036).
3. Keep strict checks in both places that AGENTS.md names (`deviceConfigIssues` before approval and again in the drivers).

**Done when.** `check` + `e2e` green; `device-step`, `devices`, `app-run` tests untouched; the engine graph has no `node:*` (verify with the phase-2 bundle test extended to the node builtins).

## Phase 6: `RunManager` ready for the browser

**Goal.** `RunManager` can run on in-memory adapters.

**Steps.**
1. Define `RunStorePort` (≈10 methods used by `RunManager`: `list`, `get`, `save`, `append`, `saveScreenshot`, `readScreenshot`, `prune`, plus the ones `app-services` and `run-search` use if they go through the port). `RunStore` implements it. `RunManager.deps.runs` becomes the port.
2. Move `RunStore.summarize` (`stores.ts:269–297`) to `@shared` and use it from both stores and `run-manager.ts:403`.
3. `MemoryRunStore` (~60 lines) in its own file that does not import `stores.ts` (which pulls `fs`, `zod`, `devices/tools`). Same `seq` rules as `append` (`stores.ts:372–394`: gap-free, deltas reuse the last `seq`).
4. `run-manager.ts:234` `stat` → optional dep `workspaceExists?`. `run-manager.ts:1` `startForgeloopMcp` → dynamic import or a launcher port. `readScreenshot` returns `Uint8Array`.
5. Run the three `run-manager*.test.ts` suites against both stores (parametrised), keeping the existing `SlowRunStore` subclass working.

**Done when.** `check` + `e2e` green; `run-manager.ts` has no `node:*` import and its graph is clean in the bundle test.

## Phase 7: the mock runs the real engine

**Goal.** Delete the second engine and the repeated `RunManager` rules.

**Steps.**
1. Write the ADR that supersedes ADR-0015 (next free number is 0102 at the time of writing; ADR-0015 gets "Superseded by"). Update `AGENTS.md` with the narrow `@core` exception and `docs/architecture.md`.
2. Add the `@core` alias to `src/renderer/vite.ui.config.ts` (the `dev:ui` build; `electron.vite.config.ts` already has it).
3. `mockHost.ts`: scripted `ModelProvider` (kind-based canned outputs from `mockRunner.ts:134–200`, mid-stream retryable 529 on "fail", question and follow-up blocks, judged probability from `mockJudged`, no pauses in fast mode), fake `runCommand` (canned vitest output, exit codes by trigger words, loop pass 1 fails and pass 2 passes), `devices`, `web`, `pullRequests`, `judge`, `resolveSkills`, string builders for files/diff/item/memory, `remember`.
4. `mock.ts`: build the real `RunManager` with `MemoryRunStore` seeded from `mockData.ts` demo runs; map `FactoryApi.runs` to it; keep the mock's own implementations of export, artifacts and apply. Delete `MockRunEngine` and the duplicated rules (start guards, `requestId`, daily budget, origin, follow-up start/dismiss, rerun, resume, workspace prep, tier models/limits/for-each, cancel, `resolveApproval`, seq fan-out, active list, archive/delete, summaries, filters, search).
5. Tests: add the enforcement tests from Q15 (only `src/renderer/src/api/mock*` import `@core`; the production renderer bundle contains no engine code). Adapt `renderer-mock-*`, `renderer-judged`, `renderer-device-step`, `renderer-pull-request` only where behaviour intentionally changed, and list each change in the PR. Tests pass a short `retryDelayMs` and use the no-pause scripted provider.
6. Run the full parity test (phase 1) with no allow-list entries left that this phase can remove.

**Done when.** `check` + `e2e` green; `npm run dev:ui` demonstrates a run with a gate, a retry, a loop and a for-each; `mockRunner.ts` and the duplicated parts of `mock.ts` are gone; net line count is clearly negative.
**Rollback.** `git revert` of the PR.

---

## Open details to settle inside a phase (not silently)

* Phase 2: exact renderer entry path and bundler for the zod test.
* Phase 5: whether `resolveDevicePaths` goes through `host.workspace` or `host.devices`.
* Phase 6: whether `app-services` / `run-search` use the port too in this phase or later (only what `RunManager` needs is required).
* Phase 7: seeding format for demo runs (reuse the current `mockData.ts` shapes through `MemoryRunStore.save`).

## Issue drafts (not created)

Each issue: title, then body. Reference the origin: "Architecture review 2026-12-12, A1 + A2".

**1. Parity test for `runs` between core and the mock.** Extend `tests/api-contract.test.ts` to run run-lifecycle scenarios (gate, retry, loop, for-each, budget, resume, condition, questions, command approval, start guards, idempotency) against `createAppServices` and `createMockApi`. The real engine is the truth; fix the mock. Done when: check green; allow-list empty or each entry justified.

**2. Keep zod out of the engine's import graph.** Repoint the engine's value imports to the `*-helpers` modules (`domain-helpers`, `skills-helpers`, `ci-helpers`), move `FOR_EACH_MAX_*` to helpers, and add a bundle test that fails if the renderer bundle includes zod. Done when: check green; test fails on a deliberate zod import.

**3. Split `executeRun` into a `RunContext` and internal executors.** Add a golden event-stream test first, then move gate, leaf producers and container kinds into `src/core/engine` modules behind a dispatch table. No change to events, `seq`, `run.json` or `executeRun`'s signature. Done when: check + e2e green; existing engine tests unmodified; golden fixtures unchanged.

**4. Add `host.workspace` and remove direct machine access from the engine.** Staging overlay, terminals and artifact writes enter through an optional host factory; `createHash` and `Buffer` leave the engine. Add the term to `CONTEXT.md`. Done when: check + e2e green; no `node:*` import in `engine.ts`; security tests untouched.

**5. Split `device-step` and `app-run/check` into pure and fs parts.** Move the checks to `@shared` or a pure module; route `resolveDevicePaths` through the host. Done when: check + e2e green; device and app-run tests untouched; engine graph has no `node:*`.

**6. Make `RunManager` browser-safe with `RunStorePort` and `MemoryRunStore`.** Move `summarize` to `@shared`, make `stat` and the MCP launcher injectable or lazy, use `Uint8Array` for screenshots, run the `run-manager*` suites against both stores. Done when: check + e2e green; `run-manager.ts` graph has no `node:*`.

**7. Run the real engine and `RunManager` in `dev:ui` and delete `MockRunEngine`.** New `mockHost.ts`, seeded `MemoryRunStore`, `@core` alias for `dev:ui` only, supersede ADR-0015, update AGENTS.md and architecture docs, add the import-boundary and bundle tests. Done when: check + e2e green; mock engine and duplicated rules deleted; renderer-mock test changes listed in the PR.
