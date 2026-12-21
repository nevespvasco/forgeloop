# ADR-0164: The checks run what the integration branch says

* Status: Accepted
* Date: 2026-12-21
* Amends [ADR-0126](0126-files-an-agent-may-not-change-are-put-back-before-review.md)

## Context

ADR-0126 puts lockfiles back, always, unless the ticket carries a label. A task that adds a dependency then loses its lockfile change and the
install in CI fails. And it leaves `package.json` alone: a task could make `"test": "true"` and the project's checks would pass.

## Decision

* **A lockfile that changed with the manifest beside it stays** (`lockfileFollowsManifest`: `package-lock.json` with `package.json` in the same
  folder, `go.sum` with `go.mod`, and so on). Any other lockfile change, and every other protected file, is put back as before. The dependencies
  reviewer still runs for it.
* **The scripts the checks run are the base's.** In `guardChanges`, `restoreCheckScripts` puts back the `package.json` scripts the checks start
  from (`test`, `lint`, `typecheck`, `format`, `build`, anything that starts with `test`, and every script they call by `npm run x`, `pnpm x` or
  `yarn x`), with the text of the file at the merge base (`gitShowAtBase`, `execFile`, branch name checked). Dependencies and other fields are
  untouched. It is reported with the files put back. The label `autopilot:allow-protected-files` switches it off with the rest.

## Consequences

* A task that must change how the checks run needs the label, or that change is lost before review.
