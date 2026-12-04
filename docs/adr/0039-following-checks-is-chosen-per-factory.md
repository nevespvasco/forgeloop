# ADR-0039: Following checks is chosen per factory

* Status: Accepted
* Date: 2026-12-04
* Amends [ADR-0022](0022-following-pull-request-checks-and-proposing-fixes.md) (one app-wide fix factory) and builds on
  [ADR-0033](0033-opening-a-pull-request-from-a-run.md)

## Context

ADR-0022 made one global setting, `integrations.github.ci.factoryId`, the factory that fixes failing checks for every
followed pull request. That is the wrong place for the choice: which factory can fix a pull request depends on the
repository and on the factory that opened it, and a global picker in Settings hides a decision that belongs to the
workflow. Following also needed a manual step after every pull request a factory had just opened.

## Decision

* A `pull-request` step gets an optional `afterOpen` object: `follow`, `autoFix`, `fixFactoryId` (empty means the
  factory that opened the pull request). It is additive: factories saved before it parse unchanged.
* After the pull request exists, `open` follows its checks only when `afterOpen.follow` **and** the app-wide *Follow pull
  request checks* switch are on. The watch gets `autoFix = afterOpen.autoFix && ci.autoFix`, so the app-wide *Allow
  fixing failing checks* switch still has the last word. Following is a convenience: if it fails the step does not, and
  the pull request stays open. When a watch is added, a `ci.watch.added` run event records it.
* **Imports, flow files and templates reset `afterOpen.autoFix`**, exactly where `trustCommands` is reset, because a file
  someone else wrote must not start unattended runs. `follow` and the factory choice are kept: following only reads.
* A watch's factory can also be chosen on the watch itself (Work → pull request → *Fix with*), which replaces the global
  picker for pull requests that were followed by hand.
* `CiSettings.factoryId` stays in the schema and is read as the last fallback for watches that have no factory, so old
  settings files keep working. Nothing writes it any more.

Unchanged from ADR-0022: fixes only propose, one run per head SHA, bounded attempts, hostile logs, the daily budget, and
pushing a fix stays user-confirmed. The pull-request step still always asks before anything is written (ADR-0033).

## Consequences

* The choice sits next to the workflow that opens the pull request and travels with an exported factory (without its
  `autoFix`).
* A factory that follows but whose app-wide switches are off does nothing; the step editor says so and links to Settings.
* The old global picker can be removed from the Settings UI without a migration.
