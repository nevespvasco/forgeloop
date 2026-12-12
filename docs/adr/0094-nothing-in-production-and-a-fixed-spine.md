# ADR-0094: Nothing in production, and a fixed spine for every task

* Status: Proposed
* Date: 2026-12-12

## Context

The edition acts without a person watching each step. The worst outcome is a change that reaches production, or a task whose flow was invented by a model.

## Decision

* **Production branches are marked in the setup and never touched.** Every pull request, push, merge and worktree base goes through `branch-guard.ts`; a target that is a production branch is refused, whatever asked. Work starts from the **integration branch**, which must exist and must not be a production branch: without it autonomy cannot be switched on (the setup offers to create `develop` in one click).
* **The spine is fixed**: take the task, make a worktree, plan, implement, verify until clean, open the pull request, follow the checks, merge on approval, write back. Only the middle is chosen per task (which reviews, which skills, which model per step). The generated middle never contains new commands, git or pull request steps.
* The factory is built by `factory-builder.ts` from the shipped `autopilot` template. The baseline command is the detected project commands (ADR-0098), joined; the task text is `{{item}}` input and never a command.
* For a task that needs a `ui` check, the verify loop also runs the project's own "run the app" setup (web on loopback, emulator or simulator) and keeps a screenshot with the run; a device step that finishes counts as a pass. Screenshots stay with the run; GitHub has no API to attach an image to a pull request, so they are not posted there.
* The edition may only *recommend* that the person tests on a production branch; nothing in it indicates actions or flows there.

## Consequences

The agent can never ship to production, and a mistake in a task's text cannot become a command. The integration branch is a prerequisite, which is an extra setup step the assisted app does not have.

See ADR-0093 for the edition this belongs to.
