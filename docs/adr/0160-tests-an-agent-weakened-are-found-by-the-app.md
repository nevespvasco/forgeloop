# ADR-0160: Tests an agent weakened are found by the app

* Status: Accepted
* Date: 2026-12-21

## Context

An autopilot task has no person approving it. The only thing in a prompt that stops an agent from making a failing test pass by skipping or
deleting it is a sentence ("never weaken or delete a test"). Nothing checked it, and the checks themselves (`test`, `lint`…) pass when a
test is gone.

## Decision

* **A pure check on the diff.** `shared/test-tampering.ts` reads a unified diff in one pass (capped lines and files) and, for the files that
  hold tests, finds: a skip, `only`, `todo` or `fixme` added (net of the ones removed); more test declarations removed than added across all
  test files (a test moved to another file is not a removal; a deleted file counts through its lines); an assertion that said what the value is
  replaced by a truthy or defined one.
* **It runs at the end of every round of a verified loop**, in the engine (`core/engine/loop.ts`), on the same diff the reviewers read. A finding fails the
  project-checks category for the round, in fixed words. The note also goes at the top of the checks' output (`TAMPERING_HEADING`), where the fix step reads it
  as `{{steps.baseline.output}}`. The last line of that output, which the engine writes, is not touched.
* **Findings are never the diff's text.** A path is shown only when it is one plain word; anything else is left out. No model is involved: no
  call, no tokens.
* **A task may remove tests, in words.** The label `autopilot:allow-test-removal` as a whole word in the task's text (the run input or the linked
  item) switches the finding off. It is compared and never put in a prompt, like the label of [ADR-0126](0126-files-an-agent-may-not-change-are-put-back-before-review.md).

## Consequences

* A task that really removes a test must carry the label, or it fails the round and stops at the stall rule after three rounds.
* A heuristic: a line-based reading misses a weakened assertion in a form it does not know, and can flag a rewrite that keeps the test's meaning.
  It is a floor, not a proof.
