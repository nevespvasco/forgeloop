# ADR-0102: The UI preview runs the app's own run engine

* Status: Accepted
* Date: 2026-12-12

## Context

[ADR-0015](0015-renderer-mock-api.md) gave `npm run dev:ui` a scripted runner of its own and said "the mock is not the engine". In practice every
engine rule (gates, retries, loops, parallel groups, for-each, budgets, resume, follow-ups, the start checks) was written twice, and the two copies
drifted: the commit history shows nearly every engine change touching the mock too, and the parity test did not cover `runs` at all. The
engine could not run in a browser because it imported Zod, `node:crypto`, the staging overlay, terminals, artifact writes and, through the device and
app-run code, `node:fs` and `node:child_process`.

## Decision

* There is **one run engine**. `executeRun` and `RunManager` run in the UI preview too, on in-memory adapters: `MemoryRunStore` for runs and
  `src/renderer/src/api/mockHost.ts` for the outside world (a scripted model, shell, devices, dev server, pull requests and judge).
* The engine reaches the machine only through `EngineHost`. What needs a disk or a process (staged files, terminals, artifact writes, device
  file paths) enters through the optional `host.workspace` ([ADR-0054](0054-agent-files-and-terminals-through-the-app.md)); a host without it fails such a
  run closed. The app supplies `nodeWorkspace`. `RunManager` depends on `RunStorePort`, not on the folder store.
* `executeRun` is split into per-kind executors over an explicit `RunContext` (`core/engine/*.ts`); its behaviour, events and stored shapes are unchanged.
* A narrow exception to "the renderer does not import core": **only `src/renderer/src/api/mock*` may import `@core`, only for `dev:ui`**
  (`vite.ui.config.ts` gets the alias for it; the mock is compiled out of the production build by `__MOCK_API__`). `tests/renderer-boundary.test.ts`
  enforces who may import it, and `tests/bundle-graph.test.ts` checks that the production renderer bundle holds no engine code and no Zod, and
  that the engine and run manager have no Node built-in in their import graph.
* The demo history is made by running the real engine without pauses and answering every gate, then dating the runs back in time.

## Consequences

* An engine rule changes once; `dev:ui` shows real behaviour; `tests/api-contract-runs.test.ts` runs the same run scenarios against both adapters.
* The mock keeps only what is not the engine: the text the pretend model gives back, pacing, and the preview's own seed data.
* Deliberate differences from the old mock: a run's text comes from the task text and step kind rather than a per-step script, the "fail" trigger fails a task once and then
  lets the same task through, the command-access question appears once per run, and a cancelled or unknown run behaves as the real manager does.
* Rolling back is `git revert` of the change that switched the mock over; there is no switch between the two engines.

## Alternatives considered

* Keep the second engine and widen the parity test: the duplication stays, and so does the drift.
* Run the real engine in a Node dev server behind the preview: slower loop, a second process, and nothing to show in a plain browser.
