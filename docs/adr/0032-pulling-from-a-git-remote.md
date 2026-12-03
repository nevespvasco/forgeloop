# ADR-0032: Pulling from a git remote: user-triggered, fast-forward only, hardened like a push

* Status: Accepted
* Date: 2026-12-03

## Context

The project folder drifts from its remote: a teammate merges into `develop`, and the files a factory reads are stale.
Forgeloop could show the branch ([ADR-0014](0014-git-via-execfile-hardened.md)) and push a fix
([ADR-0021](0021-pushing-a-fix-to-the-pull-request-branch.md)), but had no way to bring the folder up to date, and every
network call it makes is an invariant: only the configured model endpoints, GitHub and Notion when switched on, and the
followed pull requests ([AGENTS.md](../../AGENTS.md)). A fetch is a new network call, and updating a branch rewrites files
under the user's project.

## Decision

* Three methods: `git.branches` (local refs only, no network), `git.fetch` (one remote) and `git.pull` (fetch, then
  fast-forward). Nothing calls them but the user pressing a button in the Git panel; no timer, run, watch or schedule does.
  The dialog states which branch moves, from which remote branch, in which folder, before its button is pressed.
* **Fast-forward only.** `merge --ff-only`: never a merge commit, never a rebase, never a reset. If the branches have
  diverged, the pull stops with a message and the branch and the files stay as they were.
* **Refused** with a detached HEAD, with tracked local changes (so nothing is overwritten; untracked files are left alone and
  git itself refuses to overwrite one), in a repository without commits, and while a run in flight uses the folder.
* **The caller names a remote, never a URL.** The remote must be one of the project's own, with a plain name and an https or
  ssh URL (`remoteRepoOf`, the push rule). The fetch runs against that URL, not the remote name, because git applies a
  remote's configured refspecs to what it fetches by name and a repository's own `remote.<name>.fetch` could rewrite local
  branches (the tests caught this). The refspec is fixed: `+refs/heads/*:refs/remotes/<remote>/*`.
* The push hardening carries over: `protocol.allow=never` with only https and ssh re-enabled, no prompts, `--` before the
  operands, branch names through `check-ref-format`, a 120 s timeout, and a repository whose own config would run a program
  while talking to a remote (`core.sshCommand`, a credential helper, a proxy command) is refused rather than overridden.
* **No hook runs during the update** (`core.hooksPath` is pointed at `/dev/null` for the merge): a fetched branch can carry
  a tracked hooks directory that the repository's own config points at, and pulling must not execute what it just fetched.
* The renderer sends a remote and a branch and nothing else; the test-only switch that accepts local remotes is never
  reachable from it.

## Consequences

* The folder can be brought up to date from the app, with the same trust model as a push: the user's own remote, the user's
  click, and no surprise side effects.
* The list of branches only knows what was last fetched; "Refresh from remote" is the one deliberate network call.
* A user whose branch has diverged still needs a terminal. That is the point: Forgeloop does not decide how to combine
  histories.
* Pulling while a run is active is refused, so a run's context and artifacts are not changed under it.
* Tested in `tests/git-pull.test.ts` (real temp repositories and a bare remote): listing, fetch, prune, the config refspec,
  fast-forward, another branch, up to date, diverged, dirty, detached, empty, bad names, local remotes, hostile config and
  hooks; `e2e/smoke.mjs` covers the bridge refusals.

## Alternatives considered

* **Merge or rebase when diverged.** Resolving conflicts needs an editor and judgement the app does not have, and a rebase
  rewrites history.
* **Let the UI send a URL or a refspec.** A compromised renderer could then fetch anything, anywhere.
* **Refuse a repository with a custom fetch refspec.** Common with pull-request refs, so it would reject legitimate setups;
  fetching by URL makes the config irrelevant instead.
* **Fetch in the background to keep the list fresh.** New polling, against the invariant; the button costs one click.
