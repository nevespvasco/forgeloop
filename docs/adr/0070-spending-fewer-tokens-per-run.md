# ADR-0070: Spending fewer tokens per run

* Status: Accepted
* Date: 2026-12-09

## Context

A review of every model call in a run ([docs/token-cost-review-2026-12.md](../token-cost-review-2026-12.md)) found that
prompts carried far more than the model needed: whole 200 KB test logs, a rewrite of the code after a review that had
approved it, the same project files sent again by each step, and answers accepted although the provider had cut them
off. Cached input was also invisible to the cost maths, so nothing could be measured.

## Decision

* **Count first.** `Usage.inputTokens` stays the whole input; `cacheReadTokens` and `cacheWriteTokens` are optional parts of
  it, and `Price` may carry cache prices ([ADR-0011](0011-cost-as-user-priced-estimates.md)). Anthropic, OpenAI-compatible
  servers and the Claude CLI report them.
* **A cut-off answer is an error.** `stop_reason: max_tokens` (Anthropic) and `finish_reason: length` (OpenAI-compatible) fail the
  step with code `truncated`. Anthropic steps that write files get 16 384 output tokens instead of 8 192, so real answers fit.
* **Models see a failure-focused version of long command output.** `core/prompt-output.ts` keeps the first lines, the lines that
  look like failures with their context (one per distinct text) and always the end, with a note for every cut. Output up to
  24 000 characters is unchanged. The step keeps the whole output; only `{{steps.x.output}}`, `{{previous}}` and conditions read the short form.
* **Cache only when the same model reads the same start again.** `engine/cache-plan.ts` unrolls the run's calls, finds the part of
  a prompt that is the same for the whole run (system, skills, then the template up to its first changing variable), and asks the
  provider to cache it only when a later call has the same start on the same resolved model and no gate, approval or pull
  request that may hold the run up longer than the cache lives sits between them. Parallel siblings never count (they start together).
  Only the Anthropic API takes the hint (one `cache_control` breakpoint; the text and its order are exactly what they were).
* **A shared agent session is not sent the same text twice.** An ACP provider leaves the instructions and the stable context out
  of a later step only when this live session was sent exactly that text before (SHA-256 of both), it was not resumed from
  elsewhere, and the agent reported its context less than half full. Anything else sends everything.
* **Built-in templates only**: an approved review no longer triggers a refine pass (`when` on the step); the test-fix loops put the
  project context first so their passes can share it. Factories already saved keep their own copies of the steps.
* TypeSafe is asked a question about the same text once per run (failures are not remembered); the planner's goal is capped like its task.

## Consequences

* Short outputs, existing prompts and stored runs behave exactly as before: the new fields are optional and new behaviour only
  starts when a prompt is long, a provider reports cache tokens or a later call can read the cache.
* A run that used to finish with a half-written answer now fails with a message that says so.
* A cache write can still be wasted when a loop stops early or a retry happens; the plan only promises a read is *planned*.
* Tests: `tests/cache-usage.test.ts`, `tests/prompt-output.test.ts` (output of real runners in `tests/fixtures/runner-output/`),
  `tests/cache-plan.test.ts`, `tests/template-token-use.test.ts`, `tests/acp-provider.test.ts`, `tests/providers.test.ts`.

## Alternatives considered

* Caching every large block: pays 25 % more for nothing whenever it is not read again.
* Rewriting the user's saved prompts: it would change behaviour people rely on.
* A refine step that returns only the changed files: artifacts are proposed per step, so unchanged files would disappear from
  what a person applies, and the parser has no way to say "delete this file". Left for later, with a run-level view of each file first.
