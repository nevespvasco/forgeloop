# ADR-0093: A second, autonomous edition in the same repository

* Status: Proposed
* Date: 2026-12-12

## Context

Forgeloop is an attended orchestrator. Several of its decisions forbid what an unattended product has to do:
no automatic writes to a task source (ADR-0084, AGENTS.md), a push is always asked (ADR-0052), a skill is trusted only by a
reviewed hash and never because a scan was clean (ADR-0075, ADR-0077), and CONTEXT.md calls it "not an autonomous agent".

The project autopilot (ADR-0085) is a first step inside the attended product: Notion only, one fixed factory, no write-back, no merge.
The goal is a product that takes the user's ready tasks from Notion or Linear and carries each one, on its own, to a merged
pull request on an integration branch, while the user only watches and can pause or stop.

## Decision

* The autonomous product is a **second edition, "Forgeloop Autopilot"**, in this repository. It shares `src/core` and
  `src/shared`; it has its own main entry, preload, renderer, bridge table, services and rules. Forgeloop keeps every rule it has.
* **Separate apps.** Own `appId`, product name, icon, data folder and single-instance lock. They share no projects, settings or keys,
  and "Erase everything" in one never touches the other. They can run side by side.
* **Separate releases.** Tags `autopilot-v*` build and publish the edition (`release-autopilot.yml`, `electron-builder.autopilot.yml`);
  tags `v*` still build only Forgeloop. The edition's releases are never marked "latest" and its updater reads a rolling release, `autopilot-latest` (a generic feed refreshed by `release-autopilot.yml`), so neither app offers the other's packages.
* **Rules are injected, not forked.** Every relaxation (automatic write-back, push and merge to the integration branch, trust from a clean
  scan, detected commands, filtered environment files) is a policy object built by the edition's services. `core/policy/decide.ts` and the
  attended defaults do not change. Each relaxation gets its own ADR, scoped to the edition.
* **Boundaries that keep a later split cheap.** The edition lives in `src/editions/autopilot/` (Electron side and renderer) and
  `src/core/editions/autopilot/` (services). It imports only `src/shared` and `src/core`, never `src/renderer`. `core` and `shared`
  stay free of `electron`. A new repository holding `core` and `shared` as a package is a later option, not a premise.

## Consequences

* A fix in `core` reaches both apps, each when it is released. Changes to shared code stay additive and covered by the existing tests.
* `src/main/index.ts` is split into a shared shell (hardened window, CSP, IPC dispatcher, host) and one entry per edition.
* There are two bridge tables; the main process of each refuses any name not in its own.
* Two release workflows, two changelogs and two sets of release notes to keep.

## Alternatives considered

* **Evolve Forgeloop in place:** would supersede the attended rules for everyone and retire the attended mode.
* **A separate repository now:** two diverging copies of about 19k lines of core, and every fix becomes a manual port.
* **One app with two modes:** a single release, but the autonomous rules and the attended ones would live in the same binary and the same settings.
