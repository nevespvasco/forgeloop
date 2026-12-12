# ADR-0095: Merging on the integration branch, only on a human approval

* Status: Proposed
* Date: 2026-12-12

## Context

Forgeloop never merges (ADR-0033). An unattended product that opens pull requests still needs the last step to be safe.

## Decision

* The edition merges **only into the integration branch** and only when `decideMerge` (`shared/merge-gate.ts`) allows it. Every condition must hold: checks green on the latest commit, a human **Approve** on the latest commit (the agent's own account never counts), every review thread resolved, the pull request not a draft and mergeable, the base the integration branch, and no pending topic according to TypeSafe in the review comments. Any doubt, including TypeSafe being off or failing, is a "no" and the pull request waits.
* After too many failed fixes, an exhausted budget or a question nobody can answer the task is **Blocked**: a comment on the source, the pull request turned to draft, and the queue goes on. The worktree is swept seven days later.
* **Fixing a failing check** runs a separate factory saved for each task (`buildFixFactory`): fix from the scrubbed report of the failing checks, then the project's checks, with no pull-request or git step. The task's pull-request step names it as `afterOpen.fixFactoryId`, so a fix never runs the whole spine again. It runs in the task's own worktree; the app commits and pushes the result on the task's branch.
* A project can only be switched on when **following and fixing checks** are both on (Settings → Integrations → GitHub); without them a red check would never be fixed.
* A fix that **cannot even start** is retried on the next look; the third failure in a row blocks the task with the reason.
* Reviewers come from the setup (the person by default) plus CODEOWNERS, and are requested when the checks turn green.
* The merge goes through `ApiHttp` with the existing token, and the result is checked by reading the pull request again.

## Consequences

A person reads and approves every change that lands, and the product never merges something that is not on the integration branch. Teams with no required reviewer must still have an Approve; that is deliberate.

See ADR-0093 for the edition this belongs to.
