# ADR-0072: For each item: a controlled fan-out, off by default

* Status: Accepted
* Date: 2026-12-09

## Context

Many tasks split into parts that do not depend on each other: fix eight failing tests, review twenty files, translate a
page into ten languages. A run did them one after another, or a factory hard-coded a `parallel` group with a fixed number
of branches. A free "swarm" of agents that spawn each other and talk among themselves would be faster, but it breaks what
a factory promises: a known plan, an audit trail you can replay, approvals that cannot be skipped and spending that stays
under a budget.

## Decision

* A new container kind, **`for-each`**. It reads a list from an earlier output (`previous` or a step id) and runs its body
  once per item. Its copies use the loop's `path#i/` scheme, so the timeline, stages, resume and compare work unchanged.
* **Off by default, chosen on two levels.** Settings has a default (`forEach.enabled`, off) and caps (`maxItems`,
  `maxConcurrency`). Each factory picks *Use the app default*, *On* or *Off* (`Factory.forEach`). The resolver is one
  function, `forEachEnabled` in `shared/for-each.ts`, used by core, the mock and the UI. The choice is frozen on the run when
  it starts (`Run.forEach`), like the daily limits. A run that reaches a for-each step while it is off fails there with a
  message saying where to turn it on.
* **It resets on import.** `Factory.forEach` is `reset-on-import` in `FACTORY_FIELD_POLICY`: a file can carry the step, but
  never the permission to run it many times. An imported factory follows this machine's default.
* **Hard caps.** At most 50 items and 8 copies at a time, whatever a file says; Settings can only lower them. A step's own
  limits are clamped to both (`effectiveLimits`).
* **Items are hostile text.** `parseItemList` takes the first JSON array (strings, or objects with `text`, `title`, `name` or
  `path`) or list lines, trims, removes control characters, cuts each item to 2,000 characters, drops empty items and
  repeats, and caps the count. An item reaches a prompt only as `{{each}}` (with `{{each.index}}`, `{{each.total}}`), rendered
  in the same single pass as every variable, so it is never re-expanded. Command steps stay literal, so an item never becomes
  a command. Nested containers, pull-request steps and devices are not allowed inside: they are skipped with a reason.
* **The autonomy policy decides how many copies start without a person.** A new request kind, `for-each` (`count`,
  `concurrency`), goes through `decide`. `supervised` asks every time (the gate lists the items), `guarded` lets up to 5
  through, `autonomous` up to 50; a policy may set `forEach.askAbove`. With nobody to answer, a question is refused, as for
  every gate.
* **Budgets.** The run budget and daily limits are checked before each copy starts, so a spent budget starts no more. A step
  may set `perItemMaxUsd`; a copy that goes over it fails.
* **Failures.** `onItemFail: continue` (default) records the failed item and goes on; the step fails only if every item
  failed. `stop` aborts the copies still running, like a parallel group.
* **Each copy keeps its own outputs.** `steps.<id>.output` inside a copy reads that copy's steps first, so concurrent copies
  never read each other's answers.

## Consequences

* `tests/for-each.test.ts` (parsing, switches, caps, the policy question), `tests/engine-for-each.test.ts` (copies, order,
  concurrency, scoped outputs, failures, gate, unattended refusal, off), the import scenario in `tests/api-contract.test.ts`
  (both adapters) and the e2e "off" check keep this true.
* No new bridge method: `factories.save`, `settings.set` and `runs.start` carry everything.
* A run without a for-each step is byte-for-byte what it was: `Run.forEach` is only stored when it is on.

## Alternatives considered

* **A free swarm** (agents spawning agents): unpredictable plans, cost and approvals. Rejected.
* **A dynamic count on `parallel`**: mixes two meanings in one kind and has no list, no caps and no per-item scope.
* **One global switch only**: no way to allow it for one trusted factory and not the others.
* **A global master switch plus a factory opt-in**: less flexible; a factory could never use it while the app default is off.
