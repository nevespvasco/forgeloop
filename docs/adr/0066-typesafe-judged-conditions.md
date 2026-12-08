# ADR-0066: TypeSafe judgments for step and loop conditions are opt-in, and doubt goes to a human

* Status: Accepted. Extends [ADR-0012](0012-parallel-and-conditional-steps.md) (conditions) and [ADR-0016](0016-github-and-notion-integrations.md) (opt-in, host-pinned services)
* Date: 2026-12-08

## Context

A step's `when` knows three operations on text: contains, does not contain, matches a regular expression. A loop stops
when an output contains a text. So factories make the model end with a magic word (`VERDICT: APPROVED`, `LGTM`), and a
run breaks when the model words it differently. What the user means ("did the review find anything that blocks?") is a
judgment, not a string.

TypeSafe offers small typed judgments over HTTPS. A *noul* question returns the probability of "yes" as a number
between 0 and 1: no text to parse. That is the shape a condition needs. It is also a new outbound destination, and the
answer comes from a model, so it can be wrong.

## Decision

**It is an integration, not a model provider.** It does not generate text, has no tiers and must never be picked by
step model resolution. It follows ADR-0016: off by default (`settings.integrations.typesafe.enabled`), all traffic
through `ApiHttp` (validated https root, same-origin only, timeout, size cap, key scrubbed from errors), the key stored
under `integration:typesafe` and write-only from the UI. While it is off, nothing is contacted and nothing else in the
app changes.

**What is sent.** The question the user wrote and the text of the one output the condition looks at (cut to a fixed
length), as a single `noul` question. No project files, no memory, no other steps, no secrets.

**Two new condition kinds, both optional.**
* `when.op = 'judged'` with `question`, `yesAbove` (default 0.7) and `noBelow` (default 0.3). Text operations are
  untouched.
* `stopWhenJudged` on a loop (same three fields). It lives beside `stopWhen`; the text check runs first and costs nothing.

**The answer is a number, nothing more.** It is validated (finite, 0 to 1) and compared with the two thresholds in code
(`judgeOutcome`). It never becomes text in a prompt, a command or a template. Probability at or above `yesAbove` is
*yes*, at or below `noBelow` is *no*, anything between is *unsure*.

**Doubt goes to a human.** On *unsure*, or when the service cannot answer (off, no key, network, 4xx/5xx, a malformed
body), the engine opens a new approval gate, `condition`, showing the question and the probability. For a step,
*Approve* runs it and *Reject* skips it. For a loop, *Approve* stops it and *Reject* goes on. When nobody can answer
(`schedule` and `ci` runs, unless the autonomy policy says to wait) a step is skipped and a loop goes on until
`maxIterations`: a failure of this service never makes anything run by itself.

**Every judgment is in the audit trail**: a `condition.judged` event with the question, probability and outcome,
persisted before it is published like every event. A resumed run reuses what it recorded and does not ask again.

**Import and export keep the condition.** A judged condition grants nothing (it only asks), so imports do not strip it.
If TypeSafe is off on the importing machine, the run falls into the doubt gate, and the editor says that the step
needs TypeSafe. The thresholds and the question are ordinary factory data; the key and the switch are machine-local.

**The service is hostile input.** The response goes through a schema; anything else is a failure. Thresholds and the
question are length- and range-checked in the schema and again in core.

## Consequences

* Users can write conditions as questions. Runs that use them stop depending on a magic word.
* One more outbound destination, only when the user switched it on. `AGENTS.md`, the architecture document and the
  README name it.
* A wrong answer can skip a step or stop a loop early. That is why the thresholds are visible, doubt asks a person, and
  the event is recorded.
* A judged condition costs one request per evaluation. Loops cost one per pass.
* Tested with a local fake server (request shape, response validation, errors, key never leaked), engine tests for yes,
  no, unsure, failure, no human and cancellation, loop tests, import/export, and an e2e assertion.
* Not done on purpose: using it in the planner and for CI failures (later phases, each its own change), batching several
  questions in one request, the JavaScript SDK (it would bypass `ApiHttp`).

## Alternatives considered

* **A model provider kind.** Rejected: nothing to stream, no tiers or pricing, and it would sit in model resolution.
* **Asking the user's own model for yes or no.** Works today with text, which is the problem; it costs a full model call
  and gives no calibrated number.
* **Stripping judged conditions on import.** Rejected: they cannot widen access, and stripping would silently change
  what a shared factory does.
* **Treating unsure as no.** Simple, but it would skip steps that should run. Asking is cheap and rare.
