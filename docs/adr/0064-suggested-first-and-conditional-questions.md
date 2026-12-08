# ADR-0064: The suggested answer comes first, and questions can depend on earlier answers

* Status: Accepted
* Date: 2026-12-08
* Amends: [ADR-0061](0061-questions-with-suggested-answers.md)

## Context

ADR-0061 shows the model's options in the order it wrote them, with a "Suggested" badge on one of them, so the suggestion
could sit anywhere in the list. A model also sends every question of a round at once, and they never changed once the
person started answering: choosing Vue for the framework still left a later question about a React component library.
The only way to avoid that was for the model to keep dependent questions for the next round, which costs a model call
(and the wait) for every dependency.

## Decision

* **The suggestion is always the first option.** `parseQuestions` moves the recommended option to position 0 and sets
  `recommended` to 0. Index bookkeeping is done once, in `checkQuestions`: repeated or dropped options no longer shift
  `recommended` (a latent bug), and `QUESTIONS_RULE` asks the model to write it first anyway. With no usable suggestion
  nothing is marked and the written order stays (the first option is what "use the suggestions" takes).
* **A question may carry `when`**: `{"<earlier id>": [option indexes]}` in the model's block, stored as
  `StepQuestion.when: { id, options }[]`. Every condition must hold, and a condition holds when the earlier question was
  answered with one of the listed options.
  * A condition may only name a question that comes **earlier** in the same block, so there are no cycles and the first
    question always applies. The indexes are the model's own, so they are rewritten through the option map of the question
    they point to (reordering, repeats), and at most 3 conditions are kept.
  * Skipping chains: a question whose own condition fails counts as skipped for the ones that depend on it.
  * **When in doubt, ask**: a condition that is malformed, names an unknown or later id, or has no valid index is dropped
    (the question always applies). An answer in the person's own words (`other`) and a question not answered yet count as
    holding, since nobody can tell what the words mean.
* **The app skips, it does not ask the model again.** The panel works out which questions apply from the picks so far
  (an unvisited question counts with its suggestion), moves to the next one that applies, and shows progress over those.
  Changing an earlier pick (with Back) changes which questions come next. What is sent is exactly the questions that
  apply (`completeAnswers`).
* **The answers are checked the same way on the other side.** `resolveAnswers` asks for an answer to every question that
  applies and **refuses** an answer to one that does not ("An answer is for a question that does not apply"), so the
  audit trail, `{{feedback}}` and the `questions.answered` event only ever hold questions the person was shown.
  `recommendedAnswers` (nobody there, "Use suggested for the rest") follows the suggestions through the conditions.
* `QUESTIONS_RULE` and the interview prompt tell the model to use `when` for a dependent question, to write one variant per
  branch when the right options depend on the answer, and to leave what it cannot foresee for the next round.

## Consequences

* Accepting the model's recommendation is always the first option and key `1`; the badge stays.
* A dependency no longer costs a round when the model can express it. When it cannot (the options depend on free text, or on
  something the model only learns from the answer), it still asks again next round, as before.
* Stored shapes change additively (`when` is optional), so no schema version bump. A question stored before this change
  keeps its order and has no conditions.
* An unconditional interview behaves exactly as before except for the order of the options.
* Tested in `tests/questions.test.ts` (parsing, reordering, conditions, chaining, navigation), `tests/engine-questions.test.ts`
  (the suggestion first, a refused answer, nobody there), `tests/run-manager-questions.test.ts` and the question section of
  `e2e/smoke.mjs`. The panel itself has no component test; its navigation and completion logic is the pure helpers above.

## Alternatives considered

* **Only ask dependent questions in the next round (prompt change only).** Simple, but each dependency costs a model call.
  It remains the fallback for what the model cannot foresee.
* **Let the model rewrite later options after every answer.** A model call per question, with the same latency problem.
* **Conditions on the person's own words.** The app cannot read them; the question is simply kept.
