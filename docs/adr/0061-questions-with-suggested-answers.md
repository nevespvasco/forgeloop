# ADR-0061: Questions with suggested answers, one at a time

* Status: Accepted
* Date: 2026-12-07
* Amended by [ADR-0064](0064-suggested-first-and-conditional-questions.md): the suggestion is always the first option, and a question can depend on earlier answers.

## Context

An interview step (*Spec after an interview*, *Interview, then update the domain docs*) is one model call. The model wrote
numbered questions as free text and the person answered by typing every answer into the feedback box of the approval gate
and choosing "Try again with feedback" ([ADR-0056](0056-forgeloop-tools-plans-and-questions-for-acp-agents.md) gave ACP
agents a `human_ask` tool, but it is one free-text string and only exists for ACP providers). Nothing read the questions, so
there were no options, no suggested answer to accept with one click, no "something else" and no moving from one question to
the next. The same gap applies outside interviews: a model that is unsure about something in an ordinary step can only guess.

## Decision

* A model step may set `askQuestions`. When it does, a fixed rule (`QUESTIONS_RULE` in `src/shared/questions.ts`) is appended
  to its system prompt after rendering, like skills, never templated. It tells the model to put its questions in one fenced
  block whose info string is `questions`, a JSON array of `{ id, question, options, recommended }`.
* `parseQuestions` (`src/shared/questions.ts`, Zod-free so the engine and the renderer read the same thing) takes the last
  well-formed block. The block is model output and therefore hostile: at most 10 questions, 2 to 6 options, capped lengths,
  control characters removed, unknown shapes dropped.
* After the model answers, if there are questions the engine opens the step's `after` gate with `StepRun.questions` set.
  The renderer shows one question at a time with the suggested option marked and a last choice, "Other", with free text.
  Choosing moves on; the answers to the last question are sent at once as `{ action: 'answer', answers }`.
* The text of an answer is built by the engine from the stored questions and the option index (`resolveAnswers`), never from
  text the UI sends for an option. Only "Other" carries the person's own words (capped, trimmed, non-empty). `RunManager`
  checks the shape (`QuestionAnswersSchema`) and every answer against the pending questions before it reaches the engine; a
  wrong answer is refused and the gate stays open.
* The answers go back to the model as the next attempt's `{{feedback}}` with the previous answer as `{{rejected}}`, the path
  "Try again" already uses, but they count as a *round* (`StepRun.questionRounds`, at most `MAX_QUESTION_ROUNDS` = 10), not
  one of the five retries. A `questions.answered` event keeps the questions and answers in the audit trail.
* Round after round, until the model writes no block. Then the step goes on: if it has an `after` gate, the ordinary review
  gate opens for the last round. "Go on without answering" approves instead and drops the block from the output.
* The autonomy policy never answers questions ([ADR-0052](0052-autonomy-policies.md)): they are not an approval, so the
  engine opens the gate without asking `decide`.
* **Nobody there** (a scheduled or CI run): per step, `whenNobodyAnswers`. `recommended` (the default) takes the model's
  suggestion for every question, or the first option, and records `questions.answered` with `auto: true`; `wait` keeps the
  step paused until a person answers.
* Both interview templates set `askQuestions` on their interview step; `INTERVIEW_ROUND` no longer asks for numbered text.

## Consequences

* An interview works as people expect: pick, or write your own, and the next question appears; the model asks again only
  about what depends on the answers.
* Every model step can ask, without being an ACP agent. ACP agents keep `human_ask` for mid-stream questions.
* A model that ignores the format produces no questions and the step behaves as before. A malformed block is ignored, and the
  text stays in the output.
* The ACP-agent server (ADR-0057) still cannot show questions: a client there can only approve or reject, and approval means
  "go on without answering".
* What must stay true is tested in `tests/questions.test.ts` (parsing and validation), `tests/engine-questions.test.ts` (rounds,
  limits, nobody-there, policy), `tests/run-manager-questions.test.ts` (refusing wrong answers) and
  `tests/renderer-run-reducer.test.ts`.
- Steps the planner proposes: code, not the model's text, sets `askQuestions` on every `plan` step (`proposalToSteps`), and the setup prompt no
  longer asks the model to write an "Open questions" section in prose. Other kinds stay off.

## Alternatives considered

* **Ask during the stream, like `human_ask`.** Needs a tool-calling provider; plain API providers and the CLI have none.
* **A JSON-only structured-output mode for the step.** Every provider differs, and the text before the block ("Settled so
  far") is useful to read; a fenced block follows the pattern of proposed files.
* **Let the autonomy policy answer.** It could silently decide things only the person knows. Unattended runs choose explicitly
  between suggestions and waiting.
