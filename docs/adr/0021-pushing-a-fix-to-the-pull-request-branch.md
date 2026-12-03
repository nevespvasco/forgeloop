# ADR-0021: Pushing a fix to the pull request branch: confirmed, never forced, pinned to the PR's repository

* Status: Accepted. Extended by [ADR-0033](0033-opening-a-pull-request-from-a-run.md): a pull-request step pushes its own branch the same way
* Date: 2026-12-03

## Context

A fix proposed for failing checks only helps once it is on the pull request branch. Until now AI Factory could
apply files and commit them locally ([ADR-0009](0009-artifact-application-safety.md),
[ADR-0014](0014-git-via-execfile-hardened.md)) but never talked to a remote. Pushing is outward-facing, cannot be
quietly undone, runs with the user's own credentials (SSH keys, a credential helper), and a cloned repository can carry
configuration that makes git run a program during a push (`core.sshCommand`, a credential helper, a proxy command,
`ext::` URLs).

## Decision

* `gitPush` in `core/git.ts` is the only code that pushes. It uses `execFile('git', args)` like everything else there
  (ADR-0014): never a shell, `GIT_TERMINAL_PROMPT=0`, `core.fsmonitor=false`, a 120 s timeout.
* **It never forces.** The command is `git push --porcelain --no-recurse-submodules -- <remote> refs/heads/<b>:refs/heads/<b>`:
  one explicit refspec, the branch the pull request is on. A branch that moved on GitHub is refused by git itself.
* **The branch and the repository come from GitHub, not from the UI.** `integrations.pushFix(runId)` takes only a run
  id. Core reads the run's origin (it must be a pull request), the project folder from the run's frozen factory, and the
  head branch and head repository from a fresh pull request status. The branch must be the one checked out in the folder.
* **The remote is found, not chosen.** Core looks at every configured remote's push URL and uses the one whose URL names
  the pull request's repository (`owner/name`, case-insensitive). Only `https` and `ssh` URLs (and scp-style) qualify;
  `ext::`, `git://`, `file:`, plain paths, option-looking strings and anything with whitespace do not. No match: nothing
  is pushed.
* **Hostile repository configuration is refused**, not overridden: if the repository's own (`--local`) config sets
  `core.sshCommand`, `core.gitProxy`, a credential helper, or a remote's `receivepack`/`uploadpack`/`proxy`/`vcs`, the push
  is refused with an explanation. Overriding them with `-c` would also override the user's legitimate global setup.
  Additionally `protocol.allow=never` with only `https` and `ssh` re-enabled.
* **Always confirmed.** The renderer shows the repository, the branch and the folder and asks. It is never triggered by
  a watch, a fix run or a schedule. Success is recorded as a `git.pushed` event on the run.
* The user's own git hooks (`pre-push`) run as they would from a terminal. The integration token is never used for
  pushing: git uses the user's own credentials.

## Consequences

* A fix run can end on the branch with two deliberate human actions (apply and commit, then push), each confirmed.
* If several clones or forks exist, a push to a fork's branch works only when a remote points at the head repository.
* A repository with its own `core.sshCommand` cannot be pushed from here; the message says to push from a terminal.
* Tested against real temporary repositories with a local bare remote (`tests/git-push.test.ts`, `tests/ci-integration.test.ts`):
  refusals (wrong branch, no matching remote, `ext::`, hostile config, invalid branch names), a diverged remote left
  untouched, and nothing but the one branch pushed. A real network push (https or ssh) is not tested.

## Alternatives considered

* **Push through the GitHub API** (create commits and update a ref with the token): no local git needed, but it needs
  `Contents: write`, which the integration deliberately never asks for, and it bypasses the user's hooks and signing.
* **`--force-with-lease`**: friendlier after a rebase, but a force push of a branch other people use is exactly the
  surprise this must never cause.
* **Let the UI name the remote or branch**: simpler, but a compromised renderer could then push anywhere.
