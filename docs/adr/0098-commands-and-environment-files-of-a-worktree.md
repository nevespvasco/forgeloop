# ADR-0098: Detected commands and a filtered environment for each worktree

* Status: Proposed
* Date: 2026-12-12

## Context

A worktree needs the project's install and its secrets to run, and the model must never see values.

## Decision

* **Commands are detected** from the project's own files (`commands.ts`): install, lint, typecheck, test, build, as argument vectors. They are the only commands a task may run; they are spawned directly, never through a shell, and the install runs in the worktree before the first step.
* **The app, never the model, reads the environment files.** It reports key names only. `env.ts` writes a `0600`, git-ignored `.env` into the worktree, filtered by **value**: hosts the person marked as production, and live-key prefixes, are dropped, and a key that only exists in production counts as missing. The person can give a key its own value for worktrees (secret store, this machine only), or an explicit exception per key, shown with a warning. Without either, the task is Blocked.
* Values never appear in logs, events, prompts or the renderer.

## Consequences

A worktree is runnable without ever touching production data, and a forgotten variable is found before the run, not in the middle of it.

See ADR-0093 for the edition this belongs to.
