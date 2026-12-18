# ADR-0158: The autopilot runs any command inside a sandbox

* Status: Accepted
* Date: 2026-12-18
* Changes: [ADR-0140](0140-the-autopilot-edits-its-own-worktree.md) (the fixed list of commands), [ADR-0151](0151-test-scripts-are-found-by-what-they-are-and-the-model-is-told-what-it-may-run.md) (what the model is told)

## Context

ADR-0140 lets the autopilot's agent run only the project's own checks (lint, typecheck, format, test, build, the end-to-end scripts). The
policy refuses every other command (`commands.unmatched`). One task was about a video a cutter could not read. The agent could not run
`ffmpeg` or `ffprobe` to reproduce the failure, so it classified the error from the guesses in the task. A run of the same task that could
use them reproduced the errors with real files. It also measured that a broken cut writes 7.7 MB of error output, more than the 4 MB
buffer that reads it. The task's real cause was still not confirmed.

The tool a task needs is often not run by any project script. Adding programs to the list one by one does not scale, and the list cannot
hold a tool the task itself brings in.

The Claude CLI has its own sandbox for the commands it runs: bubblewrap and socat on Linux, the system's sandbox on macOS. Writes are
confined to its working folder and the folders it is given. Reads can be denied per path, and variables per name. The network goes
through a proxy that admits only listed hosts. Several of its defaults run a command outside the sandbox: commands run unsandboxed when the
sandbox cannot start, and the model can ask to leave it. Its documentation says that Bash sandboxing on its own "isn't a security boundary".

## Decision

* **When the sandbox is used.**
  * An autopilot factory's command access carries `sandbox: true` when the sandbox can start on this machine (`sandboxAvailable`).
    * macOS: always.
    * Linux: `bwrap` and `socat` are on the PATH and one empty `bwrap` run with the namespaces the sandbox uses succeeds (checked once per
      app start). A kernel or AppArmor profile that refuses user namespaces makes it fail even when installed.
    * Anywhere else: never.
  * The project's checks stay on the `allowed` list.
  * The sandbox is kept only on runs with the `autopilot` trigger (`resolveRunAccess`). On any other run it is dropped and the `allowed`
    list applies, so the assisted app keeps asking (ADR-0110).
  * Where it cannot start it is not set at all: the `allowed` list applies and the agent is told only that list. `sandboxAvailable` is
    checked again for every CLI call.

* **What the CLI is given.** A `sandbox` block in `--settings` (`sandboxSettings`, `core/providers/command-access.ts`), with every value
  set rather than left to a default:
  * `failIfUnavailable: true`: a sandbox that cannot start fails the call, never an unsandboxed command.
  * `allowUnsandboxedCommands: false`: the model cannot ask to leave it.
  * `autoAllowBashIfSandboxed: true`: any command runs without asking, inside it.
  * Writes: the working folder and one scratch folder next to it (`sandboxScratchFor`: `<worktree>.forgeloop-tmp`), never inside it, so
    the project's linter, formatter and tests never read it and git never sees it. The CLI's own rules keep `.git/hooks` and `.git/config`
    read-only.
  * Reads outside the working folders blocked (`permissions.blockReadsOutsideWorkingDirectories`): the home folder disappears for the
    commands and the CLI's Read tool alike. The app reopens, for reading only, what the tools need there (`sandboxReadable`,
    `core/providers/sandbox-reads.ts`). It works this out itself; the model chooses nothing here.
    * The installs of common tools found on the PATH: a version manager's install folder (three levels below home or deeper), else only the
      folder of the binary, never a wide folder such as `~/.local`.
    * The browser caches test runners start from.
    * The main repository's `.git` of a linked worktree.
  * Reads denied inside what stays readable: the worktree's `.env` and the tokens in the home folder (`~/.npmrc`, `~/.config/gh`,
    `~/.netrc`, `~/.pypirc`, …).
  * Variables hidden from commands (`credentials.envVars`): a fixed list of token names, and any present name that reads as a credential
    (`…TOKEN`, `…SECRET`, `…PASSWORD`, `…API_KEY`). The CLI keeps them for itself. Only names are written.
  * Network: the package registries only (`SANDBOX_REGISTRY_DOMAINS`, fixed in code), so a tool the task needs can be installed.
  * The ask list still applies, plus publishing commands (`SANDBOX_ASK_COMMANDS`). Nobody answers on an autopilot run, so they are refused.

* **The scratch folder.**
  * The CLI is started with the folder named in `FORGELOOP_TMP`, and with the npm, yarn and pip caches moved into it (`sandboxEnv`): their
    usual place in the home folder cannot be written in the sandbox. Browser caches stay where they are; they are only read.
  * The CLI provider creates the folder (`0700`).
  * The edition empties it before a run's first step and deletes it when the run ends (`removeScratch`), without following a link.
  * The CLI's own record in `.claude/.cc-writes` is put back by the change guard before review (`sandboxRecordReason`).

* **What runs outside the sandbox.** No command the model writes. The project's own checks still run outside it, because the engine runs
  them itself in the verification steps, not the model.

* **What the agent is told.** What the sandbox allows, and where its scratch files go (`commandNotice`).

* **Nothing here is a setting.** A person does not turn it on, choose hosts or clean anything up.

## What was checked with the real CLI

With the exact settings the app builds and the flags it passes (`acceptEdits`, `--setting-sources user`, `--strict-mcp-config`):

| What was tried | Result |
| --- | --- |
| A listed check, `ffmpeg` | Ran |
| Chromium started through Playwright | Ran |
| `npm view` | Reached the registry |
| `npm install --prefix "$FORGELOOP_TMP"` | Installed |
| Writes in the home folder | Read-only file system |
| `~/.npmrc` and `.env` | Permission denied |
| Another project's files in the home folder, from a command or the Read tool | Blocked (outside reads closed) |
| `git status` and `git log` in a linked worktree, `node` and `npm` installed by a version manager | Ran (reopened for reading) |
| Chromium through Playwright, with outside reads closed | Ran |
| Token variables | Absent |
| `curl` to another host | Refused |

## Consequences

* The agent can reproduce a failure with the project's tools, or a tool it installs, before it decides on a cause.
* The network rule in AGENTS.md gains a destination: on autopilot runs, the package registries listed in code.
* A package installed from a registry runs its install scripts inside the sandbox: they write only in the worktree and the scratch folder,
  and reach only the registries. A package that downloads a binary from another host at install fails to install.
* A system package (`apt`, `brew`) cannot be installed: that needs root, or a folder outside the worktree.
* On Linux without a working `bwrap` or `socat` the autopilot works as before, with the list only.
* Ask rules match the start of a command, so `sh -c 'npm publish'` is not caught by `Bash(npm publish *)`. A publish still fails because
  the tokens it would need are hidden. A credential stored somewhere this ADR does not list would not be.
* Reads outside the worktree are blocked, so another project's files cannot be read or sent anywhere. Reopened folders are readable,
  and the main repository's `.git/config` is one of them: a token written into a remote's URL there could be read.
* A tool installed in the home folder and not on the app's list, or one that needs another folder there (a toolchain manager's
  own store), cannot start inside the sandbox. The project's checks still run, because the app runs them outside it.
* Inside the sandbox, `git status` lists the CLI's placeholders at the top of the worktree (`.bashrc`, `.mcp.json`, …). They exist
  only while a command runs, are not on disk and are never committed. The agent is told to leave them.
* The CLI's Read, Edit and Write tools stay under the rules of ADR-0140, and the change guard runs before review.

## Alternatives considered

* **A per-project list of extra programs.**
  * Rejected: a person would have to know the tool before the task does.
  * A program such as `ffmpeg` can read URLs and write anywhere, so the list would still need confinement.
* **A script per project that reproduces the problem.**
  * Rejected: the code that fails is often what the task is writing.
  * The project should not have to carry files for the autopilot.
* **The scratch folder inside the worktree, ignored by git.**
  * Rejected: git's exclude file does not hide it from a linter or a formatter.
  * A reproduction script there could fail the project's checks.
* **A container per task.**
  * Rejected for now: it needs Docker on every machine, and the CLI and its credentials would have to live inside it.
  * The CLI's own sandbox gives the same confinement for the commands, with nothing to install on macOS.
* **Let the project's checks, or a failed command, run outside the sandbox (`excludedCommands`, a retry).**
  * Rejected: the CLI's documentation says exclusions are not a security boundary.
  * On an autopilot run nobody would see it, so it would be the model's own text running on the machine.
  * Not needed in practice: a browser test ran inside the sandbox.
