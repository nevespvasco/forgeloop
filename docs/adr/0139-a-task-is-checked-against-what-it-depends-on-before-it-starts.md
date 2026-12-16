# ADR-0139: A task is checked against what it depends on before it starts

* Status: Accepted
* Date: 2026-12-16
* Builds on: [ADR-0138](0138-a-task-starts-again-from-the-branch-its-work-is-on.md) (a task whose code is on another branch starts again from it: a dependency that is only in review is the case it was made for), [ADR-0128](0128-verification-stops-polishing-documents-and-conceptual-tasks-are-asked-about.md) (a question before a run), [ADR-0117](0117-large-autopilot-tasks-are-built-in-slices.md) (slices), [ADR-0131](0131-the-task-coverage-review-fails-only-on-the-core-of-the-task.md) (coverage review)

## Context

A task note said `Depende de: [[MR-002 - Explorar filmes e séries sem limite fixo]]`. MR-002 was not done, and it was in the same queue.
Nothing read that line. The classify step wrote "which I haven't seen", the reader wrote "MR-002 is not in the repo", and the slice
plan, which did not see the readers' map at all, spoke of "the layer MR-002 paginates". The task was built on a base that lacked its
dependency, the agent put the filters on the one page that existed, and the coverage review passed because the three acceptance
criteria could be met there. Nobody was told. Compared with a person doing the same ticket, the run also cost about twice as much:
five slices on the strongest model for a medium task, a plan that added documentation and end-to-end slices nobody asked for, and a
code review on the strongest tier in every round.

## Decision

* **The scheduler looks up what a task depends on** (`shared/dependencies.ts`, `gateDependencies` in `scheduler.ts`), before the size is
  judged and before any allowance is used. Lines that start with `Depende de`, `Depends on`, `Blocked by` or `Bloqueada por` name notes as
  wikilinks; each is looked up in the task's own source through the new optional `TaskSourcePort.resolveDependency` (Obsidian today:
  `ObsidianEditionClient.resolveLink` finds the note by file name under the tasks folder, as Obsidian does, and reads its status; it
  writes nothing). A source that cannot look a link up leaves its tasks exactly as they were.
* **What it does about each dependency** (`judgeDependencies`, pure):
  * the dependency is **ready** and in this project's queue, or its task is going on: the dependent task **waits** (queued, with the reason),
    and the app runs the dependency first, by itself. When the dependency leaves the ready state the next evaluation lets the task go;
  * the dependency is in **any other state** (in review, done, in progress by hand): the task **goes ahead on its own**, and a note in fixed
    wording says on what it stood ("`MR-002` was `in-review` at the start: its changes may not be in the base branch yet");
  * the note **cannot be found**, is **blocked**, is ready but **not in the queue**, or two tasks wait for each other: the task is **blocked
    with a question** (the lifecycle's `onNeedsAnswer`, as in ADR-0128), asked once; a Resume goes ahead as written. The label
    `autopilot:dependency-confirmed` skips the check.
  * a dependency that **cannot be read** holds the task back and is tried again at the next evaluation; the app never starts blind.
* **The notes reach the person.** They travel as `StartTaskInput.notes` into the task factory's description (one line each, after a fixed
  marker) and the pull request opens with "What this stood on": those notes plus what the first reader could not confirm. The first reader
  ends its answer with a fenced `premises` block (`shared/premises.ts`: capped, cleaned, never a command or a template, a bad block is
  nothing). It is only a warning; it never fails a task.
* **The slice plan sees the project.** When readers ran it gets their map, plans two to three slices for L (up to six for XL), plans only what
  the task text asks for (no slice that only documents, polishes or adds end-to-end tests), and says in the first slice when something the
  task stands on does not exist.
* **The coverage review checks where the change was made**: a change somewhere the task does not name is not done, however well it works.
  The rule of ADR-0131 for optional parts and tools the agent lacks stays.
* **Code review runs on the middle tier** for S, M and L, and on the strongest only for XL (`reviewRoleFor`).

## Consequences

* A task cannot be built before the work it names first, and when it is built on a dependency that is only in review, the pull request says so.
* The same rules hold for every source, through two optional methods of the port. **Linear**: issue keys on a "depends on" line (`ENG-12`) and
  the issues that have a "blocks" relation pointing at the task (`blockersOf`, `lookup`: a title and a state, reading only). **Notion**: the
  pages in a relation property whose name says depends on / blocked by / requires (English or Portuguese) (`dependencyPages`, `lookupPage`);
  Notion tasks have no text loaded, so the relation is the only way there. **Obsidian** also finds a note by an `id:` field or by a title
  that starts with the key. What a tracker records itself (`declaredDependencies`) is added to what the text says, and a relation that cannot
  be read counts as none known: it never holds back the project's tasks. A dependency named in the text that cannot be read does hold the task.
* A dependency named outside the source's own tool (a Linear key in an Obsidian note, say) is looked up in the task's own source only, so it
  is asked about when not found.
* The first reader's premises are a hint for the person reading the pull request. They do not stop a run: the dependency check is what stops one.
* Cost: a medium task no longer gets four extra slices of padding, and every round's code review is cheaper. Not done here and left for a
  measured change (`npm run eval`): the size default when the judge is off (`L`) and starting UI and API reviewers only when the diff
  touches them. Skipping the first round's no-op fix step was done meanwhile on `main` (#236).
* Tested in `tests/autopilot-dependencies.test.ts` (parser, decision, scheduler scenarios, the vault lookup on a real folder, premises, the factory).

## Alternatives considered

* **Stacking the task on the dependency's branch** in this step: ADR-0138 already does it, when the implement step reports that the code it
  needs is on another branch. A dependency that is only in review therefore needs nothing more here than the note: the agent sees what is
  missing and the app moves the task onto that branch.
* **Asking a model whether the task has unmet dependencies**: a call per task, and the task text could steer it. A fixed line format and a
  state read from the note cannot be talked round.
* **Always asking the person**: the case in the incident was one the app could settle by looking.
