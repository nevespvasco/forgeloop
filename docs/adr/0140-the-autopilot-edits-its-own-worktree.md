# ADR-0140: The autopilot edits its own worktree

* Status: Accepted
* Date: 2026-12-17
* Narrows: [ADR-0031](0031-cli-providers-may-edit-the-project.md) (CLI edits on attended runs only), [ADR-0034](0034-cli-command-access.md) (command access, and the unattended opt-in)
* Builds on: [ADR-0085](0085-project-autopilot.md) and [ADR-0094](0094-nothing-in-production-and-a-fixed-spine.md) (the task's factory runs in a worktree), [ADR-0126](0126-files-an-agent-may-not-change-are-put-back-before-review.md) (files put back before review), [ADR-0009](0009-artifact-application-safety.md) (applying proposed files)

## Context

The edition builds every task's factory with `unattendedCommandAccess: true` so that the agent works in the task's worktree. But
`resolveRunAccess` grants edits on an unattended run only above the `edits` level, and neither the factory nor the shipped Claude CLI
provider set one. So `allowEdits` stayed false, the CLI got the read-only rule, and the implement step had to write **every changed file
whole** in its answer for `applyProposals` to write it. On one measured task (16 files, a few lines each) that was about 69 K output
tokens, about $1.40 and about 7 minutes of a $4.18, 16-minute run. Unable to run anything in the worktree, the agent also copied the
repository to `/tmp` twice to run the end-to-end tests there, where nothing it ran was recorded.

## Decision

* **Both autopilot factories carry command access at the `allowed` level** (`editionCommandAccess` in `factory-builder.ts`): the allowed
  list is the project's own checks (`gateChecks`: lint, typecheck, test, build; detected argument vectors with safe tokens only), the
  ask-first list is the default one. With `unattendedCommandAccess` this makes `allowEdits` true for the Claude CLI.
* **The edition's policy refuses what is not listed** (`editionPolicy`): `permissions.unmatched` and `permissions.network` are `deny`.
  The ask-first list was already refused with nobody to answer (`unattended.whenNobody: deny`). A refusal goes back to the tool as an
  ordinary denial: the run never waits.
* **With nobody watching, only the steps that write the change edit** (`text.ts`): `generate` and `refine`. Planners, readers, the
  classifier and reviews stay read-only on unattended runs. Attended runs keep ADR-0031 (every step but a review).
* **An unattended step that edits is not asked to paste whole files** (`withEditsInPlace`, `shared/artifacts.ts`): `FILE_PROPOSAL_RULE`
  in its rendered prompt becomes `EDIT_IN_PLACE_RULE` (edit in place, end with the files changed and the checks run). The stored prompt
  shows what was sent. The template is not changed, so the assisted app and API providers still propose files; `applyProposals` stays
  as the fallback for an answer that does propose some.
* **Nor is it given the whole project to read** (`filesForAgent`, `shared/agent-context.ts`): in the same step, the pasted `{{files}}` block
  is cut to the project tree and the root instruction files (`AGENTS.md`, `CLAUDE.md`, `CONTEXT.md`), with a fixed note that the other
  files are in its folder. The implement step and every round of fixes used to carry up to 120 KB of source each time. A block in another
  shape is left whole. Steps that cannot open files themselves, and attended runs, still get the whole block.
* **A file outside the project is never allowed by a rule.** The Claude CLI asks the app before it touches a path outside its folder; the
  provider resolves the path the call names (`namesPathOutside`, `core/providers/tool-paths.ts`: relative paths against the folder, the
  real path of the part that exists, `~` counts as outside) and marks the question `outsideProject`. The command gate refuses it on an
  unattended run (`files.outside-project`) and asks a person on an attended one, whatever the policy says.
* **The Claude CLI's own settings cannot widen this** (`claudeModeArgs`, `core/providers/cli.ts`). A call that may not edit runs with
  `--permission-mode dontAsk`, so a default mode in the person's settings (`auto`) can no longer let a read-only step run commands or write
  files: that is how the measured task's read-only implement step copied the repository to `/tmp`. An unattended call runs with
  `--setting-sources user`: the worktree's `.claude/settings*.json` are files the agent can write, and their allow rules and hooks would
  apply before the app is asked. A flag the person put in the provider's own arguments is kept.
* **What the agent left in the worktree is checked before anything reads it.** The edition's `guardChanges`, which runs before every
  verifying step, now also puts back a symbolic link the change made or changed and any changed file over 2 MB (`unsafeChangeReason`),
  on every task, whatever the labels say. Protected files keep ADR-0126.

## Consequences

* The worktree is the confinement: the agent edits it, runs the project's checks in it, and cannot write outside it, run another
  command, or reach the network without a refusal. The checks it runs are the same ones the baseline step runs. A project script
  (`npm test`) can still do what the project's own scripts do, as it already could in the baseline step.
* The Claude CLI still reads the person's own `~/.claude` settings; allow rules there are applied by the CLI before it asks the app.
  Excluding them would also drop the authentication and model settings the person relies on, so they stay. A person who runs the
  autopilot should keep broad allow rules out of their user settings.
* The outside-the-folder refusal relies on the Claude CLI asking the permission tool before it writes outside its working folder under
  `acceptEdits`, which is its documented behaviour but was not run against the real tool here (provider code is tested with fake CLIs).
  `dontAsk` and `--setting-sources` need a CLI recent enough to know them (checked against `claude --help`, 2.1.348).
* Reviews keep [ADR-0115](0115-reviewers-read-the-files-and-never-judge-a-cut-copy.md): they never see the author's answer. A check the agent says it ran is not evidence; only a recorded step is.
* Tested in `tests/engine-command-access.test.ts` (which steps edit, the prompt swap, the outside-project refusal),
  `tests/engine-autonomy.test.ts`, `tests/edition-factory.test.ts` (both factories), `tests/claude-cli-mode.test.ts` (argv), `tests/agent-context.test.ts` (the cut block), `tests/tool-paths.test.ts` and
  `tests/protected-files.test.ts` (links and size).

## Alternatives considered

* Keep proposals and let the model send search-and-replace blocks for existing files: saves output but keeps a parser of model text
  between the answer and the files, and a block that does not match needs another round trip. Kept as a fallback idea.
* A post-step `git diff` check alone: it cannot see a write outside the repository, so the refusal has to happen before the write.
