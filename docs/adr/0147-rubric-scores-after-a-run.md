# ADR-0147: Rubric scores after a run

* Status: Accepted
* Date: 2026-12-17
* Builds on: [ADR-0108](0108-the-loop-learns-and-is-measured.md) (usage), [ADR-0118](0118-failures-are-kept-in-a-ledger-not-in-memory.md) (ledger), [ADR-0017](0017-run-start-guards-idempotency-and-daily-budget.md) (daily limits)
* Reopens: an alternative of [ADR-0127](0127-a-small-evaluation-harness-for-the-verification-loop.md) (nothing judged the quality of answers)

## Context

The ledger counts failures and the Usage page counts money and tokens. Nothing said whether the answers got better or worse after a
change to a prompt, a role or a model preset. A person reading every run does not scale, and the evaluation harness only covers the
verification loop on recorded cases.

## Decision

* **`Factory.scorers`** (at most 4): `{ id, name, stepId?, rubric, labels: { value, score 0–1, description? }[2–6], passingScore,
  sampling 0–100 }`. `sampling` is the share of runs scored and defaults to 0: off.
* **After the run, never in it.** `RunManager`'s `onRunFinished` hands a succeeded run to `core/scoring.ts` without waiting for it. A
  scorer whose `sampling` picks the run shows the factory's `fast` tier the rubric, the labels, the task and the judged answer (the named
  step's, else the last step that answered), scrubbed, defused and capped inside data tags. One call per scorer, one at a time, with a
  timeout. The run is never changed, blocked or restarted.
* **The answer is hostile.** Only the last ```` ```score ```` block is read, and only a `label:` that is exactly one of the scorer's
  labels counts (`parseScoreAnswer`); its number comes from the scorer, never from the model. The reason is inert and capped. Anything
  else is recorded as "no score", never as a score.
* **Money.** A run is not scored when a daily limit it would draw on is already reached (the start guard's check). What scoring spends
  is kept on each record and counts toward today's limits (`SpendServiceDeps.extraSpend`), but not as a run.
* **Where scores live.** `scores.json`, machine-local and never exported, capped at 2,000 records. A record without a label says why
  (`limit`, `no-output`, `no-answer`, `error`). `scores.list` is read-only. The run page shows its scores; the Usage page shows the
  average and pass rate per factory, scorer and model preset over the chosen period.
* **Nothing starts from a score**: no run, fix, gate, note or tracker write.
* **Portability**: `scorers` is `reset-on-import`. An export carries them as they are; an import keeps the rubrics and sets every
  `sampling` to 0, so someone else's file never spends money until the person switches it on. The schema is loose enough for a draft to
  save while it is typed; `scorerProblem` is the strict check, and a scorer that fails it is never run.

## Consequences

* A change to a workflow can be compared on the same rubric before and after, and model presets side by side on the Usage page.
* Scoring is a small, bounded cost per sampled run, visible in the daily totals.
* Tested in `tests/scoring.test.ts` (parser, sampling, limit, no answer, error, import) and `tests/api-contract-runs.test.ts`.

## Alternatives considered

* **A number from the model**: a free number drifts and is easy to talk up; fixed labels worth fixed numbers are comparable.
* **Scoring inside the run, as a step**: it would cost on every run and could be mistaken for a gate. A score is a measurement, not a
  decision.
* **Keeping scores on the run**: runs travel to History exports and are pruned with other rules; scores are this machine's view.
