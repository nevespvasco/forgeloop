# ADR-0094: Nothing in production, and a fixed spine for every task

* Status: Proposed
* Date: 2026-12-12

## Context

The edition acts without a person watching each step. The worst outcome is a change that reaches production, or a task whose flow was invented by a model.

## Decision

* **Production branches are marked in the setup and never touched.** Every pull request, push, merge and worktree base goes through `branch-guard.ts`; a target that is a production branch is refused, whatever asked. Work starts from the **integration branch**, which must exist and must not be a production branch: without it autonomy cannot be switched on (the setup offers to create `develop` in one click).
* **The spine is fixed**: take the task, make a worktree, plan, implement, verify until clean, open the pull request, follow the checks, merge on approval, write back. Only the middle is chosen per task (which reviews, which skills, which model per step). The generated middle never contains new commands, git or pull request steps.
* The factory is built by `factory-builder.ts` from the shipped `autopilot` template. The baseline command is the detected project commands (ADR-0098), joined; the task text is `{{item}}` input and never a command.
* For a task that needs a `ui` check, the verify loop also runs the project's own "run the app" setup (web on loopback, emulator or simulator) and keeps a screenshot with the run; a device step that finishes counts as a pass.
* **Screenshots go into the pull request's description.** A person drags a picture into the description; that upload goes through a GitHub web endpoint that a token cannot use. So the edition commits the run's PNGs (signature checked, at most 6, 5 MB each) to a branch that holds only pictures, `autopilot/screenshots`, made as an orphan commit (no history shared with the code) and **never a pull request base or merged**. Path `<task>/<run>/<file>.png`. The description gets one marked section of `![name](https://github.com/<repo>/blob/<commit>/<path>?raw=true)` links, pinned to that commit and built only from checked parts (repository, commit hash, task and run ids, file name), never from model text. It is replaced after each fix run that took new pictures, so there is always one section. A failure leaves a note on the task and changes nothing else. The branch guard refuses it if it is marked as production.
* **Files an implement or fix step proposes are written into the task's worktree as the step ends** (`applyProposals`, only for `autopilot` runs in a worktree, through the confined artifact writer), so the checks that follow and the pull request see them; an agent that edits files itself proposes nothing there.
* The policy's "open the pull request when checks pass" runs the project's own commands (ADR-0098) as separate argument vectors in the worktree; a project with none detected runs `true`, and CI plus a person still decide the merge.
* The edition may only *recommend* that the person tests on a production branch; nothing in it indicates actions or flows there.

## Consequences

The agent can never ship to production, and a mistake in a task's text cannot become a command. The integration branch is a prerequisite, which is an extra setup step the assisted app does not have.

See ADR-0093 for the edition this belongs to.
