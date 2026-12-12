# ADR-0015: Renderer developed against an in-memory mock API

* Status: Superseded by [ADR-0102](0102-the-ui-preview-runs-the-real-engine.md) (the in-memory API stays; its runner is now the real engine)
* Date: 2026-12-03

## Context

UI work should be fast to iterate and demonstrable without Electron, a model, or a project folder, and the renderer
must keep working when the contract grows.

## Decision

`npm run dev:ui` serves the renderer in a normal browser. When `window.factory` is absent, the renderer installs an
in-memory implementation of the full `FactoryApi` (`src/renderer/src/api/mock*.ts`) with seeded factories and runs and
a scripted runner that simulates streaming, gates, commands, parallel groups, retries, costs, git and failures
(trigger words in the task text select scenarios). Every contract change updates the mock in the same change.

## Consequences

* Screens can be built, screenshotted and tested in isolation; the compiler forces the mock to follow the contract.
* The mock is not the engine: behaviours that matter (ordering, safety, persistence) are proven by core tests and by
  `npm run e2e`, which drives the real bridge.
* The mock code ships as a lazy chunk and is inert in the real app.

## Alternatives considered

* Always requiring Electron for UI work: slower loop, harder to test states like failures.
* Mocking at the network layer: there is no network layer between UI and core.
