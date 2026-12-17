# ADR-0145: A task starts from a fresh base, and a solo merge waits for a person when the change went beyond the task

* Status: Accepted
* Date: 2026-12-17
* Amends: [ADR-0112](0112-solo-projects-merge-without-an-approval.md) (what a solo merge waits for), [ADR-0105](0105-evidence-per-commit-and-a-risk-band.md) (warnings in the evidence)

## Context

The same side-by-side trial as ADR-0141 (a list to keep titles for later, built once by hand and once by the autopilot) showed two more gaps:

1. **The task was built on old code.** The project's local `develop` was behind `origin/develop` by a merged pull request. The worktree
   starts from the local branch when there is one, so the autopilot built on a base without that work, and its pull request would
   have had to be brought up to date before it could be compared or merged. Nothing in the autopilot fetches before a task starts.
2. **A change wider than the task could have merged alone.** The task coverage recorded six things nobody asked for, among them that
   the list was kept in one browser and that an existing selection was renamed across the app. On a solo project (ADR-0112) the merge
   needs no approval, and these warnings never held anything back, so the pull request would have merged as soon as its checks passed.

## Decision

* `worktreeStart` (core) takes `origin/<base>` when the local base is an ancestor of it (behind or equal), and the local base when it has
  commits `origin` lacks (ahead or diverged): work the person has not pushed is never dropped. This applies to every worktree
  factory, not only the autopilot.
* Before a task's run starts, the autopilot fetches `origin` with the existing `gitFetch` (fixed refspec, validated remote). It is best
  effort: offline or with no usable `origin`, the task starts from what the machine already has, as before.
* On a solo project, a pull request whose evidence carries task-coverage warnings is not merged by the gate: it waits for a person to
  approve or merge it. A project that needs an approval anyway is unchanged, because the approval it asks for already covers it.
  The words in the pull request body and the evidence comment say so instead of "it did not block".

## Consequences

* A task no longer starts on a stale base when someone has fetched, and the autopilot fetches itself, so this holds without a person.
* GitHub does not let a pull request's author approve it, so on a solo project "waits for a person" means the person merges it by hand.
  Most solo tasks carry no warnings and still merge alone; the ones that went wider now wait.
* Warnings are model output. A task that did go beyond can still record none; this is a guard that holds more back, never a proof.
* Tested in `tests/git-workspace.test.ts` (behind, equal, ahead, diverged) and `tests/edition-policy.test.ts`.

## Alternatives considered

* **Always starting from `origin/<base>`.** Simpler, but drops local commits a person has not pushed yet.
* **Fetching inside `prepareWorkspace`.** Would make every worktree factory touch the network before it starts; kept to the autopilot.
* **Holding on the risk band instead of the warnings.** The band reads paths and categories; it does not know what the task asked for.
