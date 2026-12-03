# ADR-0033: Opening a pull request from a run: one step, always approved, planned in core and re-checked before it writes

* Status: Accepted. Extends [ADR-0016](0016-github-and-notion-integrations.md) (GitHub writes) and [ADR-0021](0021-pushing-a-fix-to-the-pull-request-branch.md) (pushing)
* Date: 2026-12-03

## Context

A factory could produce a change but never finish the job. Applying files, committing and pushing were separate
actions the user did by hand after the run, and nothing could open a pull request at all: the GitHub integration only
reads items and comments on or edits the description of ones that already exist. People want a flow that ends in a
pull request.

Doing that from inside a run is different from the existing outward-facing actions. Several things happen in order
(branch, commit, push, pull request), each is hard to undo, the text comes from a model or from earlier steps (hostile
by assumption), and a run can wait for hours between the moment it was planned and the moment someone says yes.

People also want the work to happen somewhere safe from the start: on a branch of its own, or in a git worktree so the
checkout they are using stays untouched. Some skills and command steps already do that themselves, so it has to be
optional.

## Decision

* **One step kind, `pull-request`.** Its optional `pullRequest` settings say who writes the text (`template` or `model`),
  the title and description templates, the base branch, an existing branch to push as it is, and whether it is a draft
  (the default). It is not a model kind, so the planner never proposes it, and a parallel group skips it (two steps
  cannot share one repository).
* **The plan is made in core, from the run, and shown before anything is written.** `prepare` works out the repository
  (the item the run started from, else the project's own remote), head and base branch, the files a commit would hold,
  the title and the description (capped, with a footer naming the run). The engine stores it on the step and raises the
  existing *after* gate with it. The approval panel shows exactly that plan.
* **It always asks.** The gate is raised whatever `step.gate` says and whatever `trustCommands` is. Text sent back with
  the approval is ignored: what is written is the plan, never the screen. Rejecting stops the run; **Reject & retry**
  asks a model-written pull request again with feedback (it would only repeat a template).
* **Nothing is written unless the folder is as it was when it was planned.** The plan carries a fingerprint of the
  branch, the head commit and every changed file's path, state and content hash (`gitPendingFiles`; for an explicit
  branch, its tip). `open` recomputes it after the approval and stops with nothing written if it differs.
* **Then it does exactly the plan, in order**: create the branch if the run is on the base branch, commit exactly the
  listed files with the title as message, push (`gitPush`: the repository-pinned remote, one explicit refspec, never
  forced, hostile configuration refused, ADR-0021), then open the pull request, or report the open one if the branch
  already has one. Each part is an audit event (`git.committed`, `git.pushed`, `pr.opened`) written through
  `RunManager.record`.
* **No new permission and no new network host.** The pull request is `POST /repos/{o}/{n}/pulls` through `ApiHttp`
  with the token the integration already holds (*Pull requests: write*). The default branch and the lookup of an open
  pull request are two more reads against the same host. The repository name is validated again before it reaches a path.
* **The title and description come from templates or from a model.** Templates use the usual variables (including a
  command step's output through `{{steps.<id>.output}}`) and are rendered like a prompt; the default description is the
  previous output. In `model` mode the step is a model step: its prompt, system prompt, provider and skills write the
  text, the first line of the answer is the title, and a skill may bring its own template. Skills keep their ADR-0020
  rules. To choose between the two by situation, use the step's existing `when` condition on two steps.
* **Where a run works is the factory's `workspace`**: `folder` (default, today's behaviour), `branch` (a new branch in
  the project folder) or `worktree` (a new branch in its own folder under a folder the user picked). `RunManager.launch`
  makes it before the run is saved, so a failure refuses the start and leaves no run behind. The frozen factory's project
  folder is pointed at it, so commands, `{{files}}`, `{{diff}}` and artifacts all act there; the folder the user chose
  is kept as `run.workspace.sourcePath`. The branch name comes from a pattern with fixed tokens
  (`{factory}`, `{item}`, `{date}`, `{run}`), is never template-rendered, is sanitised, and is validated by git itself.
  A re-run makes a new workspace from `sourcePath`; a resume reuses the old one, or refuses clearly if it is gone.
  Worktrees are never removed automatically.
* **Persisted shapes change only additively** (optional fields). `workspace.worktreeRoot` belongs to a computer, so
  exports and imports drop it, like `projectPath`. Imports never carry trust: the pull-request step asks anyway.

## Consequences

* A run can end in a pull request with one deliberate human decision that shows everything first.
* The project folder must be a git repository whose remote points at GitHub. Hooks (`pre-commit`, `pre-push`) run as in
  a terminal and can refuse; the step then fails with git's message after nothing but local work.
* In `branch` mode the run starts from the current working tree, so changes the user already had are listed like any
  other file and committed only if approved. `worktree` mode starts clean from the branch tip.
* A pull request opened for a branch that GitHub rejects (for example no commits between the branches) fails the step
  after the branch was pushed. The branch is left on the remote.
* Forks are not supported: the head repository is always the base repository.
* Tested with real temporary repositories, a local bare remote and a fake GitHub: `tests/pull-request-step.test.ts`
  (plan before writing, always asks, edited text ignored, reject writes nothing, a changed file stops it, model and
  template writers, retry with feedback, an open pull request reused, an existing branch pushed, workspaces, re-run,
  resume, no token in events), `tests/git-workspace.test.ts`, `tests/github.test.ts`, `tests/workspace-helpers.test.ts`
  and the mock API in `tests/renderer-pull-request.test.ts`.

## Alternatives considered

* **Separate commit, push and pull-request steps.** More flexible, but each needs its own approval to be as safe, the
  user loses one place to see everything, and branch names would flow between steps as text a model wrote.
* **Open the pull request through the GitHub API's contents endpoints** (no local git): needs *Contents: write*, which the
  integration deliberately never asks for (ADR-0021), and it bypasses the user's hooks and signing.
* **Shell out to the GitHub CLI** (`gh pr create`): hands the whole decision to a tool whose arguments and credentials we
  do not control, and needs it installed.
* **Let the approval panel edit the text.** Friendly, but then what is written is what the UI sent. Rejecting and
  retrying (model) or changing the step (template) keeps the plan in core.
* **A trusted mode that skips the approval.** Rejected: opening a pull request is visible to colleagues and cannot be
  quietly undone, and a scheduled or imported factory would be able to do it by itself.
