# ADR-0097: Moving a state last-word-wins, and a read-only look at production

* Status: Proposed
* Date: 2026-12-12

## Context

A task can be moved by the agent and by the person. Whether a merged task reached production is known outside the app.

## Decision

* The agent moves a task only while it is still in the state the agent gave it; if the person moved it, the person's state stays (`state-map.ts`).
* A task **ends at the merge**: it gets the integration state, its worktree is removed and it is no longer followed.
* **Promotion is optional and per project.** One read-only check per project, with a cursor `head@time`, looks at one signal chosen in the setup: a GitHub deployment, a release or tag, a merge into a branch, or none. Tasks are matched by the merge commit (`compare` says `ahead` or `identical`) or by a task id in the commit messages. It never writes to GitHub, and it moves only tasks the agent still owns. It runs at most every fifteen minutes while the app is open.

## Consequences

Most pipelines register a deployment, some do not; `none` is a valid choice and the task simply ends at the merge.

See ADR-0093 for the edition this belongs to.
