# Gap analysis: what the larger design asks for, and where this app stands

A design document for a much bigger system was compared with what the app does today. This page records the result:
what already existed, what was added in this round, and what is deliberately not done (with the reason and the
smallest next step). It is product-neutral on purpose; the source of the comparison is a ~150-feature matrix.

**Why not "implement everything".** That design is a separate system: a long-running daemon with a durable DAG
engine, a visual editor, worktree-per-task coding agents, terminals, a browser, sandboxes, team auth and a plugin
SDK, planned as roughly five months for three to five engineers on a different architecture. This app is a local,
single-user Electron workbench with a sequential engine ([ADR-0002](adr/0002-layered-architecture-pure-core.md),
[ADR-0007](adr/0007-sequential-engine-gates-loops.md)). Rebuilding it would discard what works. So the round took the
parts that fit this architecture, plus GitHub and Notion, which were asked for explicitly (Notion is not in the design
at all).

Legend: **Had** = existed before · **Added** = built in this round · **Later** = not done, with the reason · **No** =
outside the product's scope.

## Workflow engine

| Capability | State | Notes |
| --- | --- | --- |
| Ordered steps, gates before/after, review ↔ refine loops, conditions, parallel groups, reject-with-feedback, resume | Had | |
| Retries for transient provider errors; per-run budget (cost / tokens) | Had | |
| Idempotent run start (request id) | **Added** | [ADR-0017](adr/0017-run-start-guards-idempotency-and-daily-budget.md) |
| Daily spend ceiling | **Added** | Checked at start, estimates only (ADR-0017) |
| True DAG with typed ports, join modes, for-each, sub-workflows, error edges | Later | Needs a new engine and a new stored shape; the sequential model is a deliberate choice. Next step: a `for-each` step over lines of a previous output. |
| Durable event-sourced journal in a database, crash recovery mid-run, time travel | Later | Runs are already persisted with a gap-free event log and interrupted runs are marked failed and resumable. A database buys little until the engine is concurrent. |
| Wait-for-external-event nodes, durable timers | Later | Only meaningful with a long-running background process; the scheduler fires only while the app is open ([ADR-0013](adr/0013-scheduler-while-app-open.md)). |

## Interface

| Capability | State | Notes |
| --- | --- | --- |
| Read-only flow graph, run timeline, audit trail, history search, command palette | Had | |
| Runs board (Needs you / Running / Failed / Done) | **Added** | Work → Board |
| Work inbox (assigned issues, review requests, own pull requests, Notion board) | **Added** | Work → Inbox |
| Editable visual canvas, port type checks, undo/redo, auto-layout | Later | Large (the design budgets ~4 weeks for the editor alone) and only pays off together with a DAG engine. |
| Run compare, breakpoints, step-by-step debugging | Later | Next step: side-by-side diff of two runs of the same factory (data already exists). |

## Integrations and operations

| Capability | State | Notes |
| --- | --- | --- |
| GitHub: list my work, read an issue or pull request with comments, diff and check status, comment back | **Added** | [ADR-0016](adr/0016-github-and-notion-integrations.md); enterprise hosts supported; fine-grained token or the `gh` login |
| Notion: board database, read a page, create a page, append to a page | **Added** | Not part of the design; requested. Comments and database writes not done. |
| Warn about classic (over-broad) GitHub tokens | **Added** | Shown after *Test connection* |
| Setup checklist rows for the integrations | **Added** | No network call |
| Workflows as files in the project (`.factory/flows`), stable output, strict validation with locations | **Added** | [ADR-0018](adr/0018-workflows-as-files-in-the-project.md) |
| Setup checklist, secrets in the OS keychain, untrusted imports | Had | |
| Issue-tracker polling that starts runs by itself; webhooks | Later | An unattended run driven by text from other people is a prompt-injection path with nobody watching. Needs a trust policy first (which authors, which labels, mandatory gates). The one narrow exception built so far is fixing failing checks of a pull request you chose to follow ([ADR-0022](adr/0022-following-pull-request-checks-and-proposing-fixes.md)): twice opt-in, one run per commit, bounded attempts and cost, proposal-only. |
| Follow pull request checks, fix failing ones, keep the description current | **Added** | [ADR-0021](adr/0021-pushing-a-fix-to-the-pull-request-branch.md), [ADR-0022](adr/0022-following-pull-request-checks-and-proposing-fixes.md), [ADR-0023](adr/0023-the-ai-section-of-a-pull-request-description.md). Webhooks not possible (no server); checking out the PR branch for you is not done. |
| GitLab, Linear, Jira, Slack / push notifications | Later | The integration layer is one client plus one mapping per service; add per demand. |
| Per-run short-lived GitHub App tokens, one-repo credential helper | Later | Only useful once agents push code; today the app never pushes. |
| Model-judged merge gate, deterministic tripwire, auto-merge, cost per merged pull request | Later | Depends on the app opening and tracking pull requests, and on a safe-merge policy decision. |
| Step control directory (`result.md`, verdict JSON) for command steps; gate checkpoints that free resources | Later | Command steps run in the project folder; a control directory is a contained change to `core/exec.ts` and the engine. |
| Self-updater with signature checks, dependency budget, licence gate in CI | Later | Release engineering, independent of features. |

## Agents, tools and isolation

| Capability | State | Notes |
| --- | --- | --- |
| Model calls through API, CLI or local endpoints; CLI agents as a provider | Had | |
| In-process agent loops with tools, MCP client / server, tool approval | Later | Listed as a non-goal in [CONTEXT.md](../CONTEXT.md); a separate decision because it lets a model act, not only answer. |
| Git worktree per task, parallel coding agents, best-of-N with a judge | Later | A parallel group already runs steps concurrently; worktrees need run-level isolation of the project folder. |
| Terminals, embedded browser, inline diff editor, anchored review comments | Later | Diff before overwrite exists; the rest is a different kind of product surface. |
| OS sandboxes, containers, remote hosts, cloud sandboxes | Later | Commands are approval-gated, not sandboxed ([SECURITY.md](../SECURITY.md)). |
| Semantic memory, working memory, RAG | Later | Memory is plain notes within a character budget. |
| Evals: scorer steps, datasets, experiments | Later | Fits the engine well (a scorer is a step). Next step after run compare. |
| Distributed workers, team mode, roles, SSO, audit views, plugin SDK | No | The product is local and single-user by design. |

## Suggested order for what is left

1. Run compare (two runs of one factory, side by side) and a `for-each` step: small, high daily value, no new engine.
2. A trust policy for unattended triggers, then GitHub issue polling on top of it.
3. A scorer step and datasets (evals).
4. Step control directory and checkpoints for command steps.
5. Only then decide whether a DAG engine and an editable canvas are worth a rewrite of the engine.

## How this round was verified

* `npm run check`: typecheck plus the full unit and integration suite. The new code is covered by tests against local
  fake GitHub and Notion servers (redirects, size caps, timeouts, error mapping, token scrubbing, pagination, path
  traversal), a fake `gh` executable, and end-to-end service tests (runs from items, idempotency, budget, publishing
  with digest checks, workflow files, symlink escapes).
* `npm run e2e`: the built Electron app, real IPC bridge and real UI against the same kind of fake services.

**Not verified:** nothing was run against the real GitHub or Notion; request shapes follow their public REST
documentation (GitHub `2022-11-28`, Notion `2022-06-28`). Light theme and keyboard-only paths in the new screens were
not checked by hand. Try *Test connection* with a real token before relying on it.
