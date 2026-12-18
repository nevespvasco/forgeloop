# ADR-0157: The autopilot installs the browsers its tests need

* Status: Accepted
* Date: 2026-12-18

## Context

A worktree runs the project's install (`npm ci`, [ADR-0098](0098-commands-and-environment-files-of-a-worktree.md)) before the first step.
That install does not fetch the browsers of an end-to-end runner: Playwright and Cypress download them with a second command. When the
lockfile moves to a runner version whose browsers are not in the machine's cache, every end-to-end spec fails with "Executable doesn't
exist", the verification of [ADR-0156](0156-the-app-runs-the-end-to-end-specs-a-change-touches.md) counts that as a failed check, and the
fix agent spends rounds on something no edit can change. One run failed this way after three rounds and a second run repeated it.

## Decision

* **A fixed table, no model.** `detectTestTools` (`core/editions/autopilot/commands.ts`) knows two tools: Playwright
  (`@playwright/test`, `playwright`) and Cypress. The program and its arguments are ours; nothing from the project, the task or a model
  is part of the command, and a project script such as `e2e:install` is never run (it may hold `--with-deps`, which calls `sudo`).
* **Only what the install just made.** A tool counts when `package.json` declares it and its binary is in the worktree's
  `node_modules/.bin` after the install, with the real path inside the folder (a link out is refused). The command runs that local binary
  and never fetches one: `npx --no`, `pnpm exec`, `yarn`, `bunx --no-install`. This is the same trust `npm ci` already has.
* **Right after the install, before any step.** `afterWorkspace` runs each installer as an argument vector through `runCommand` (no
  shell, the allow-listed environment, 15 minutes). A failure ends the run with fixed words, before `implement`, so no tokens are spent.
  Both installers do nothing when the browsers are already there.
* **Never `--with-deps`.** System packages are the person's to install.

## Consequences

The checks no longer meet a missing browser on a machine that can download one, and the cost is a few seconds when nothing is missing.
The download hosts are the runner's own (a network call the user already accepts with the install of that runner), made only from a new
worktree. A task whose worktree already exists is not changed: it needs the installer run once by hand.
