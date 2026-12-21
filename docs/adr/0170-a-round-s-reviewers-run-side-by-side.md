# ADR-0170: A round's reviewers run side by side

* Status: Accepted
* Date: 2026-12-21

## Context

A verification round ran the task coverage, the code review and up to eight category reviewers one after another. Reviewers are read-only,
start their own conversations and do not read each other, so their order only costs time.

## Decision

`buildTaskFactory` and `buildFixFactory` put the model reviewers of a round in one parallel group (`groupReviewers`), after the task
coverage. The coverage stays ahead, so code that misses the task is not reviewed. Commands and the device check stay in the loop's own
list, because only there does a check that could not run become a failing verdict (ADR-0121).

A parallel step may set `staggerSec`: the first child of each tier starts at once, the others of that tier that many seconds later or as
soon as it ends. A cache entry exists only once the first answer has started, so reviewers launched together would each write their own.
The group uses 5 seconds. Restores of protected files (ADR-0126) are done one at a time, since the reviewers share the worktree.

## Consequences

* A round takes about as long as its slowest reviewer. The number of calls does not change.
* Whether later reviewers read the first one's cache was not measured. Each call now records what its first request read from the cache
  (`Usage.firstCacheReadTokens`), so it can be.
* A reviewer that crashes stops its siblings; the run fails as before, and a resume reruns only the unfinished ones.
* Tested in `tests/engine-grouped-reviewers.test.ts` and `tests/edition-factory.test.ts`.

## Alternatives considered

* **All reviewers at once.** Simpler, and likely to pay the cache write once per reviewer.
* **Releasing the others on the first output of the first.** The CLI reports nothing until late in a call, so there is no early signal.
