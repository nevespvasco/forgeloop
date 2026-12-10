# ADR-0080: Memory is for what the project's docs do not say

* Status: Accepted
* Date: 2026-12-09

## Context

Memory entries are scoped to `global` or to one factory, and a step reads them only when its prompt has `{{memory}}`
(`core/memory.ts`). In practice the page filled with run reports: the setup planner switched a step's `remember` on for
any step "worth keeping", and two built-in templates (*PR summary*, *Propose fix*) had it on. `remember` saves the whole
output, up to 2,000 characters, after every run. A report of what one run did is already in History, says nothing a later
run needs, and takes a quarter of the default 8,000-character budget each time.

Most project facts (how to build and test, layout, decisions) already live in the repository: README, AGENTS.md and
decision records. Agents read those from the project folder, and they stay current when the code changes. Copying them into
memory makes a second source of truth that drifts.

The page also made scope hard to read. It listed every entry in one list with a small badge, and its wording ("notes your
factories can read in every run") suggested that every factory, in every project, reads every note.

## Decision

* Memory is for short, lasting facts that the project's own docs do not say: preferences that hold everywhere, facts about
  this machine or a repository you do not want to commit to, and things a run learned that no doc says yet.
* The setup planner never switches `remember` on and its prompt no longer offers it; the built-in templates ship with it off.
  The step switch stays for people who want it, and its summary says that it saves the whole output after each run.
* The agent tool `memory_save` describes the same rule to the agent: a lasting fact that is not in the docs, not a summary.
* The Memory page groups entries by who reads them: **Global** (every factory, every project), then one section per factory
  with its project and what one run is offered (global plus its own) against the budget, then notes whose factory no longer
  exists. A factory with no `{{memory}}` step is marked *Not read*. A short guide says what to keep here and what belongs in
  the project's docs.
* A note over 600 characters (`LONG_NOTE_CHARS`) is marked *Long note* with its share of the budget, and the dialogs count
  characters as you type. This is a hint only: nothing refuses a long note.

## Consequences

Stored shapes do not change, and existing entries and factories keep working as before (a step with `remember` on still saves
its output). The grouping and the per-run count are pure (`renderer/src/lib/memoryGroups.ts`) and use the same filter as
`buildMemoryBlock`; `tests/renderer-memory-groups.test.ts` checks that, and `tests/propose-setup.test.ts` checks that the
planner never sets `remember`.

## Alternatives considered

* **A project scope** shared by every factory of a project: useful, but it needs a contract change, and the project's docs
  already fill most of that role. Left for later.
* **Removing `remember`**: it would break saved factories and flow files for little gain; leaving it off by default is enough.
* **Saving a proposed AGENTS.md edit instead of a note**: the right home for project facts, but it needs its own review flow
  through the artifact path. Left for later.
* **Refusing long notes**: a hard cap would surprise people with notes that are long for a good reason.
