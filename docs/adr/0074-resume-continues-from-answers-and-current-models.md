# ADR-0074: Resume continues from the answers given and reads the model choice again

* Status: Accepted
* Date: 2026-12-09

## Context

A run stopped because the provider account ran out of credit. The person switched provider and strategy and pressed
Resume. Two things went wrong: a step that had asked questions (ADR-0061) asked them all again, because its answers lived
only in the running step and a failed step is never reused; and the resumed run kept the model choices frozen on the
old run, so the change was ignored.

## Decision

* The answers a person gave are kept on the step run (`StepRun.answeredReview`, with `questionRounds`). A resumed run that
  stops at such a step goes on from them: its first model request already carries the answers, and no gate asks again.
  `MAX_QUESTION_ROUNDS` still bounds later rounds. Loops and groups also go on from where they stopped
  ([ADR-0113](0113-resume-continues-inside-loops-and-groups.md)); for-each steps still restart whole.
* Resume takes how models are picked from the factory as it is now (`withCurrentModelChoice`: provider, model, strategy,
  preset, tier table, and each step's provider, model and tier) and the provider tier tables from Settings. Steps, prompts
  and everything else stay as the run had them, so finished steps still match their seeds. A deleted factory keeps the snapshot.

## Consequences

* Switching provider after a failure works. Re-run is unchanged: it keeps the frozen choice.
* A new optional field on `StepRun`: additive, no schema bump. The mock API does the same, so `dev:ui` matches.
* Tested in `tests/engine-questions.test.ts`, `tests/backend.test.ts` and `tests/resume-model-choice.test.ts`.

## Alternatives considered

* Reusing the failed step's output: there is none, the failure came after the answers.
* Keeping the frozen choice and asking the person to re-run: loses every finished step.
