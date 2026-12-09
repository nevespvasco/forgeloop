# Token cost review: every model call in a run (2026-12-09)

A read-only review of where Forgeloop spends model tokens and how to spend fewer. It covers the provider adapters,
prompt assembly in the engine, the built-in templates, the planner, TypeSafe, CI fix runs and spend accounting, checked
against current provider documentation (links in the appendix). No code was changed.

✓ means I re-read the code and confirmed it myself. Other items come from a line-by-line trace with file references
but were not re-run.

---

## Implementation status (branch `feat/token-cost`, 2026-12-09)

| Item | State |
|---|---|
| Phase 0: cache fields, cache-aware cost, parsers, ACP cost fix | Done |
| G5: cut-off answers fail the step; 16k output tokens for code steps | Done |
| G3: failure-focused command output for prompts (real vitest, node:test, unittest, cargo output as fixtures) | Done |
| Refine skipped after an approved review; summary keeps the implementation | Done |
| Phase 2: cache hints for the Anthropic API, planned reads on the same model only (G2, G6) | Done |
| G7: shared ACP sessions skip unchanged text, guarded by a hash | Done |
| TypeSafe memo per run; breakdown goal cap | Done |
| Not done, on purpose | Partial refine (G4: needs a run-level file view first); `{{files}}` and `{{diff}}` together in reviews and skipping `{{files}}` for agents that read the project (changes what models see); refreshing `{{diff}}` per pass; ranking `{{files}}`; effort per tier; pre-run estimate; Batch API; duplicate `FILE_PROPOSAL_RULE` (35 tokens) |
| Not done, needs UI or a ledger | Planner and TypeSafe calls in spend; cache hit % in the run view; cache price fields in Settings; baseline runs with real models (G1) |

## 1. Summary

Forgeloop calls models simply: one system string and one user message per call. It asks for **no prompt caching**,
puts **the large, stable context after the per-step text**, sends **logs and files far larger than prompts need**, and
in a few places **makes the model write output nobody uses**. Accounting is also partly blind. The Claude CLI's usage
is a characters ÷ 4 guess, cached input is priced as full input, planner and TypeSafe calls are never counted, and one
ACP path counts its cost twice.

Most of the savings come from five changes:

| # | Change | Where | Expected effect | Effort |
|---|---|---|---|---|
| 1 | Feed command output to models as a failures-focused tail (~16–24 KB) instead of the 200 KB UI cap | `exec.ts:8`, test-fix / test-first templates | **Largest single cut.** Up to ~80–90% of the input tokens of every fix pass | S |
| 2 | Skip `refine` when the review approved, and have refine reply with changed files only | `feature` template, loop body conditions | ~30–45% fewer **output** tokens in the review loop. Output costs 5× input | S |
| 3 | Prompt caching: stable context first, `cache_control` on Anthropic, `cached_tokens` parsed on OpenAI | `anthropic.ts`, `openai.ts`, templates, engine render | Repeated context billed at 0.05–0.1×. Biggest gains in loops, retries, redos, question rounds and parallel children | M |
| 4 | Stop re-sending context the model already has or does not need: `{{files}}` for agents that can read the project, files and diff together in reviews, full prompts into shared ACP sessions | templates, `acp/provider.ts:437` | 15k+ tokens saved per affected step | S–M |
| 5 | Fix the accounting before tuning anything else: real CLI usage (`--output-format json`), cache-aware prices, count planner and TypeSafe calls, fix the ACP double count | `cli.ts`, `presets`, `spend.ts`, `acp/provider.ts:295` | Not a saving in itself. Without it you cannot see whether the other changes worked | M |

Rough size of the win on the two templates people run most (model in §3):

* **Implement a feature:** about **30–40% cheaper** per run. Most of it comes from output (change 2), plus caching
  across loop passes and redos.
* **Test-fix / test-first:** about **60–85% cheaper** on runs whose tests print a lot, almost all of it from change 1.

---

## 2. How a model call is built today

```mermaid
flowchart LR
  T[Template / step prompt] --> R[render: input, files, memory, diff, item, previous, steps.X.output]
  S[step.system] --> R2[render]
  R2 --> W[+ skills section + QUESTIONS_RULE]
  R --> P[user prompt: one string]
  W --> SYS[system: one string]
  P & SYS --> A[Anthropic: system + 1 user msg, max_tokens 8192, no cache_control]
  P & SYS --> O[OpenAI-compatible: system + user, no output cap, cached_tokens ignored]
  P & SYS --> C[CLI / ACP: system folded into prompt text]
```

* ✓ **Anthropic** (`src/core/providers/anthropic.ts:53-59`) sends `{model, max_tokens: 8192, stream, system, messages:[{role:'user', content}]}`.
  There is no `cache_control`, no effort or thinking control, and `stop_reason` is never read. Only `input_tokens` and
  `output_tokens` are parsed (`:75-82`).
* ✓ **OpenAI-compatible** (`openai.ts:40-53`) sends a system message and a user message. There is no `max_tokens` /
  `max_completion_tokens`, no `prompt_cache_key`, and `finish_reason` and `prompt_tokens_details.cached_tokens` are
  ignored (`:72-76`).
* **CLI** (`cli.ts:94-95`, presets `shared/provider-presets.ts:24-79`): the system text is joined into the prompt. The
  preset says `--output-format text`, but `buildCliArgs` (`cli.ts:49-55`) switches the Claude CLI to `stream-json`, and
  `ClaudeStreamParser` reads the **real** tokens and cost from the final `result` line. *(Correction: an earlier version of
  this report said the Claude CLI's usage was a chars ÷ 4 guess. That holds only for the other CLIs, Codex and Gemini, and
  for a Claude CLI that ends without a result line.)* There is still no `--max-turns`, no `--effort` and no session reuse.
* **ACP** (`acp/provider.ts:437-438`): the system text is joined in the same way. Model and thinking level are set
  through session config options. Cost comes from `usage_update`.
* ✓ **Shared blocks are built lazily once per run** (`engine.ts:306-316`): `{{files}}`, `{{memory}}`, `{{diff}}`,
  `{{item}}`. The same string is pasted into every step that mentions it, so the run pays for it each time.

### Sizes of what gets injected

| Block | Cap | ≈ tokens at the cap | Notes |
|---|---|---|---|
| `{{files}}` | 60,000 bytes default (`domain.ts:608`), max 2 MB | ~15–17k | Whole files in include order, then alphabetical. No ranking. Tree of up to 400 entries included. Frozen for the run |
| `{{diff}}` | 30 KB (`git.ts:236`) | ~8k | `git diff HEAD` at run start. Frozen |
| `{{item}}` | 300,000 chars (`integrations/describe.ts:7`) | ~75k | PR body, 30 comments × 4k and a diff ≤200 KB |
| `{{memory}}` | 8,000 chars (`domain.ts:1463`) | ~2k | Most recent first, not most relevant |
| Skills | 48,000 chars total, ≤8 skills (`skills-helpers.ts:19-24`) | ~12k | Factory skills go into **every** step's system prompt |
| Command output (`steps.test.output`) | ✓ 200 × 1024 chars (`exec.ts:8`) | ~50k | Tail-kept. The cap was sized for the UI, not for prompts |
| CI failure report | 40,000 chars (`ci-logs.ts`) | ~10k | Already scrubbed and trimmed per check: a good example to copy |
| `QUESTIONS_RULE`, skills preamble, `ENGINEER` | fixed | ~250, ~100, ~60 | Small, but sent on every call |

---

## 3. Where a run's tokens go (model)

Assumptions: `{{files}}` at the default cap ≈ 15k tokens, memory 2k, task 0.4k, plan 0.6k out, implementation 4k out,
review 0.8k out. Balanced preset (plan and review on the strong tier, the rest balanced). Current list prices per
MTok: Opus 5.5 $4 / $20, Sonnet 5.5 $2 / $10, Haiku 5.5 $0.10 / $0.50.

### Implement a feature (`templates/index.ts:38-77`), approved on pass 2

| Call | Input | Output | What is wasteful |
|---|---|---|---|
| plan | ~17.5k (files + memory + task) | 0.6k | — |
| implement | ~16k (files again + plan + task) | 4k | Second full copy of `{{files}}` |
| review #1 | ~4.5k | 0.8k | — |
| refine #1 | ~5k | 4k | Writes out **every** file again, changed or not |
| review #2 → "APPROVED" | ~4.5k | 0.8k | — |
| ✓ refine #2 | ~9k (original implementation **and** previous refine + review) | **4k** | ✓ Runs although the review approved. The loop checks `stopWhen` only after the whole pass (`engine.ts:1452-1461`), and the prompt says "return the latest implementation unchanged" |
| summary | ~4.5k | 0.5k | — |
| **Total** | **~61k** | **~14.7k** | Output is about **55% of the cost** at these prices |

With changes 2 and 3: no refine after approval, refine returns changed files only (~1.5k), refine gets only the
latest version, and redos and passes hit the cache. That is about 48k in and 8k out: **roughly 35% cheaper**, more
on runs that use all 3 passes.

### Test-fix (`templates/index.ts:157-190`), 3 failed passes, noisy test runner

Each fix pass sends task + generate output + previous fix + **first test log (≤200 KB)** + **latest test log (≤200 KB)**
+ `{{files}}`. That is up to ~115k input tokens per pass and ~350k for the loop. The first log is stale after pass 1
but is still sent every pass. With a ~20 KB failure-focused tail, no stale first log after pass 1, and files cached
across passes (same step, same model, inside the 5-minute window), the loop drops to about 40–60k. That is
**~85% less input**.

### Other templates (pattern: the same big block sent several times)

| Template | Sent more than once |
|---|---|
| `parallel-review` | `{{files}}` + `{{diff}}` × 3 reviewers. Cache them: same model, sent at the same moment |
| `review`, `refactor`, `debug`, `tests`, `docs` | `{{files}}` in 2 steps each. `REVIEW_SUBJECT` (`:34-35`) sends files **and** diff |
| `ci-fix` (`:329-347`) | Failure report (≤40k chars) and files in both steps. `{{item}}` with its up-to-200 KB diff in diagnose |
| `work-on-issue` | `{{item}}` and files in plan and implement |
| `spec-grilling`, `grill-domain-docs` | Up to 10 question rounds, each a full re-render plus the previous attempt |

---

## 4. Findings by area

### 4.1 Provider calls

1. ✓ **No prompt caching anywhere.** A search for `cache_control`, `cached_tokens` or `prompt_cache` in `src` finds
   nothing.
2. **Order defeats prefix caching.** Templates put `Task: {{input}}` first and `{{files}}` later (`templates/index.ts:50, 55, 181`).
   OpenAI's automatic prefix caching can therefore reuse only the short system text. Skills come after the rendered
   system text (`engine.ts:712`), so a dynamic system prompt also pushes them out of the cache.
3. ✓ **Truncation passes as success.** Anthropic is fixed at `max_tokens: 8192` and `stop_reason` is never checked.
   OpenAI sends no cap and never checks `finish_reason`. A cut-off implementation is accepted. It then usually costs a
   reject redo or an extra loop pass, which is the expensive way to discover truncation.
4. **No effort control** on the HTTP providers. Tiers map to models only. ACP maps tiers to thinking levels; the
   Anthropic API path could do the same with `output_config.effort` (thinking is billed as output).
5. **Retries** (`engine.ts:1108-1113`, 2 by default) resend the full prompt. That is correct, and with caching most
   of the resend becomes cheap.

### 4.2 Prompt assembly and templates

6. ✓ Refine runs after an approved review (see §3).
7. Refine always gets the original implementation **and** the previous refinement, which are two full copies of the
   code (`templates/index.ts:68`), and it writes every file back in full.
8. ✓ Command output reaches prompts at the 200 KB UI cap. Test-fix sends both the first and the latest run every pass.
9. **Reject and question redos** append `{{feedback}}` and `{{rejected}}` to the **full** original prompt
   (`engine.ts:206, 688`), up to 5 rejects and 10 question rounds. With caching, the original prompt becomes a cache
   hit and only the suffix is new. The prompt must keep the original as an unchanged prefix for that to work, which it
   already does.
10. **Factory-level skills go into every model step**, summary and review included (`engine.ts:697, 710-716`), up to
    ~12k tokens each time. They are also re-read from disk every step.
11. `{{files}}` is injected even when the step's provider can read and edit the project itself (`canEditProject`,
    `engine.ts:937`). The agent then reads the files again with its tools.
12. **Shared ACP sessions** (`sessions: 'shared' | 'by-kind'`) receive the full rendered prompt each step, files and
    system text included, on top of a conversation that already holds it (`acp/provider.ts:437-438`). Screenshots
    are also re-attached to every later step (`engine.ts:994-1000`).
13. `{{files}}` and `{{diff}}` are **frozen at run start** (`engine.ts:306-316`). Review and fix passes see code from
    before the run's own edits. That causes extra rounds, which is a cost problem as well as a correctness one.
14. `{{files}}` fills its budget in alphabetical include order (`project-context.ts:123-161`). Tests, fixtures and
    generated files under `src` can crowd out the files that matter. The remedy is fewer tokens for the same answer,
    not more budget.
15. Memory is picked by recency, not relevance (`memory.ts:12-14`).
16. `FILE_PROPOSAL_RULE` is sent twice on CLI and ACP calls: in the template and again inside `READ_ONLY_RULE`
    (`cli.ts:20, 94`).

### 4.3 Calls outside factory steps

17. **Planner** propose, breakdown and suggest-tiers (`planner.ts:189-331`) are not counted in spend and not gated by
    daily limits. Breakdown has **no length cap** on the goal (`planner-service.ts:58`). Suggest-tiers can send 60
    prompts × 4,000 chars. "Try again" rebuilds and resends everything.
18. **TypeSafe** (judged conditions, judged loop stops, planner skills and tiers, CI classification) is never recorded
    in usage. Each judged question sends up to 100k chars (`typesafe.ts:13`) and is asked again on every loop pass.
    Suggest-tiers fires one `score` request per step in parallel (`planner.ts:364`). When TypeSafe picks skills,
    propose still pays the model for a skill list and then discards it (`planner-service.ts:471-476`).
19. **CI classification** downloads logs before asking. A retryable failure re-downloads and re-asks, because a
    `code` verdict is stored only once a run starts (`ci-fix.ts:250-270`).

### 4.4 Accounting and budgets

20. ✓ **ACP cost double counting in shared sessions.** `turn.lastCost` starts at 0 on every new turn
    (`acp/provider.ts:334`), but the agent reports what the **whole session** has cost (comment at `:294`). On the
    second and later steps of a pooled session, the first `usage_update` adds every earlier step's cost again. The fix
    is to keep `lastCost` on the session or process, not the turn.
21. ✓ **Cached input would be under-counted once caching is on.** Anthropic's `input_tokens` excludes
    `cache_read_input_tokens` and `cache_creation_input_tokens`. Today's parser would report only the uncached tail,
    so caching must ship together with the accounting fix. OpenAI's `cached_tokens` is ignored today, so cached input
    is over-priced.
22. ✓ `PriceSchema` has only `inputPerMTok` and `outputPerMTok` (`domain.ts:51-54`). There are no cache-read or
    cache-write prices.
23. ~~Claude CLI usage is a guess~~ **Withdrawn**: the Claude CLI already reports real usage (see the correction in
    §2). Only Codex CLI and Gemini CLI still use the chars ÷ 4 estimate.
24. A run is held to a whole day's limit, not to what is left of it today (`app-services.ts:264`, `shared/spend.ts:429`).
    That is **documented behaviour** ("one run never spends more than a whole day may"), so it is a design question, not
    a bug. It is left as it is unless you want it changed.
25. No pre-run token estimate. The forecast averages earlier runs only, and the budget is checked at step boundaries
    by default.

---

## 5. Recommendations, in order

Order matters: measure first, then remove waste that needs no new machinery, then add caching, then structural changes.

### Phase 0: measure correctly (do this first)

**Status (2026-12-09).** Done, with `npm run check` green (133 files, 1779 tests): optional cache fields on `Usage` and
`Price`; cache-aware `costOf`; cache tokens parsed for Anthropic, OpenAI-compatible and the Claude CLI; the ACP
shared-session cost fix; ADR-0011 updated. Not done yet: the planner/TypeSafe spend ledger, the cache hit % and
output share in the run view, a settings field for cache prices, and the baseline measurement (G1) on `feature`,
`test-fix` and `parallel-review`.


* **Claude CLI:** already reads real usage and cost. **Done:** its cache read/write tokens are now kept separately.
* **Anthropic:** parse `cache_read_input_tokens` and `cache_creation_input_tokens`; treat input as the sum of all three.
  **OpenAI:** parse `prompt_tokens_details.cached_tokens` (and `cache_write_tokens` where present).
* **Additive schema change:** `Usage` gains optional `cacheReadTokens` / `cacheWriteTokens`, and `Price` gains
  optional `cacheReadPerMTok` / `cacheWritePerMTok`. When they are missing, fall back to multipliers of the input
  price (read 0.1×, write 1.25×). No `SCHEMA_VERSION` bump.
* **Fix the ACP double count** (finding 20), with a test that runs two steps in one pooled session.
* **Record planner and TypeSafe calls:** add a small "outside a run" spend ledger that `today()` and the daily limits
  read, and put judged calls on the step that asked them. Cap the breakdown goal like propose (20k).
* Show **cache hit %** and **output share** per run in the run view. These two numbers show whether the next phases
  work.

### Phase 1: remove waste (templates and caps, no new machinery)

1. **Command output for prompts:** keep 200 KB for the UI, and give `{{steps.X.output}}` of a command step a separate,
   smaller prompt cap (16–24 KB). Keep the tail plus lines that look like failures (`FAIL`, `Error`, `✗`, stack
   frames) and drop ANSI and timestamps. `ci-logs.ts` already does this for CI logs, so reuse it. In test-fix and
   test-first, send the first test log only on pass 1 (`{{iteration}}` or a condition).
2. **Review loop:** add a free text condition to `refine` (`when previous` does not contain `VERDICT: APPROVED`).
   Make `summary` fall back to `{{steps.implement.output}}` when no refine ran. Have refine get only the latest
   version (previous refine, else original). Refine writing **only the files it changes** is a separate, later step
   with preconditions (guardrail G4): artifacts are proposed **per step** (`core/artifacts.ts:71`), so a partial
   refine would hide the unchanged files from someone who applies only the last step. It needs a run-level "latest
   version of each file" view first.
3. **Don't send what the step doesn't use:** in review templates, send `{{diff}}` and the changed files, not files
   **and** diff. Leave `{{files}}` out when the step's provider can read the project (CLI or ACP with a project folder
   and edits allowed). That needs either a template variant or an engine rule that renders `{{files}}` as just the
   tree for such providers.
4. **Skills per step, not per factory**, for steps that are summaries or reviews, or at least cache the resolved skill
   text per run instead of re-reading it every step.
5. **Set output caps on purpose:** make Anthropic's `max_tokens` follow the step kind (document and review short,
   generate long), set `max_completion_tokens` on OpenAI, and **treat `stop_reason: max_tokens` /
   `finish_reason: length` as an error or ask the user**, instead of accepting a cut-off answer.
6. Remove the duplicate `FILE_PROPOSAL_RULE` on CLI and ACP.

### Phase 2: prompt caching

**Prompt shape.** Put the stable blocks first and the per-step text last:

```
system:  [ENGINEER + skills + rules]                       ← breakpoint 1 (if ≥ the model's minimum, 512 tokens on 5.5 models)
user:    [block A: project context: files, memory, item]  ← breakpoint 2
         [block B: task, earlier step outputs, instruction, feedback]
```

* **Engine:** never move or rewrite what a prompt says (guardrail G8). Split the rendered prompt into content blocks
  **at a boundary that already exists**: the end of the last stable block (`{{files}}`, `{{memory}}`, `{{item}}`,
  `{{diff}}`, skills) that is preceded only by static template text. The model receives the same bytes in the same
  order, and only the cache marker is new. A prompt that starts with `{{input}}` simply gets no block A. The
  **built-in** templates are then reordered so `{{files}}` comes first. That only affects factories created after the
  change, because factories store their own copy of the steps.
* **Anthropic:** send `system` and the user message as content blocks with `cache_control: {type: 'ephemeral'}` on
  the two breakpoints. Use the default 5-minute TTL. Steps within a run follow each other in seconds to minutes, and a
  hit refreshes the TTL. Use `ttl: '1h'` only for gated runs where a person may approve after more than 5 minutes.
* **When to cache:** a write costs 1.25× and a read 0.05–0.1×, so caching pays as soon as a block is read **once**
  more. It only loses when a block is sent once. Cache block A when the run will send it again **to the same model**.
  The engine can tell: the step is in a loop, a parallel group, has `askQuestions` or a reviewer gate, or another step
  of the run mentions the same block on the same resolved model. Otherwise leave it uncached.
* **Caches are per model.** With Balanced, plan goes to the strong model and implement to the balanced one, so they do
  **not** share a cache. Caching pays mostly within a step (retries, rejects, question rounds), across loop passes and
  across parallel children. Where two steps send the same big context, giving both the same model can now be cheaper
  than "smaller model, no cache". Show that in the cost forecast rather than hard-coding it.
* **OpenAI-compatible:** the reordering is the work; caching is automatic above about 1,024 tokens. Add
  `prompt_cache_key: run.id` only for official OpenAI endpoints; other endpoints may reject unknown fields, so make it
  a preset flag.
* **Claude CLI:** it caches by itself. Add `--max-turns` and `--max-budget-usd` (from the step and run budget) and
  `--effort` (from the tier). Optionally use `--exclude-dynamic-system-prompt-sections` so steps share the CLI's own
  system prompt cache.
* **ACP shared sessions:** on the second and later steps of a shared session, send only block B. The agent already
  holds block A. Keep a hash of what was sent per session and resend A only if it changed.

Needs an ADR: it changes what `GenerateRequest` carries (`system` and `prompt` become parts with a cache hint) and
adds no network calls.

### Phase 3: structural (bigger, measured against Phase 0 numbers)

* **Refresh `{{diff}}` (and the changed files) per loop pass** instead of freezing them. It's cheaper than an extra
  round caused by stale context.
* **Rank `{{files}}`**: files named in the task or plan, files in the diff, then the rest, with tests and fixtures
  last. Same budget, more relevant tokens.
* **Effort per tier on the Anthropic API** (`output_config.effort`): low for document, summary and review, matching
  what ACP already does with thinking levels. Keep it fixed within a step so it doesn't break the cache.
* **Pre-run estimate:** render the first step's prompt and count it (`chars/4` locally, or Anthropic's free
  `count_tokens`, which is a call to an endpoint the user already configured) to warn before a run that will clearly
  exceed its budget.
* **Batch for unattended work:** scheduled runs with no gates could opt into the Message Batches / Batch API at 50%
  off, at the price of latency. Only worth it if scheduled runs become a real share of spend.
* **TypeSafe:** memoise `(question, text hash)` within a run. Batch suggest-tiers through `noulMany`. Skip the
  model's skill list in propose when TypeSafe picks skills. Store a CI `code` verdict before fetching anything else.
* **Planner:** cache the project overview for "Try again" within a few minutes.

---

## 5b. Guardrails for the implementation (nothing may break)

Each rule says how it is met and which test proves it. A change that cannot meet its rule does not ship.

| # | Rule | How it is met | Proof |
|---|---|---|---|
| G1 | **Fix cost counting first.** Without real numbers you cannot tell whether anything got better or worse | Phase 0 lands and is used on real runs **before** any change that alters prompts. Record a baseline (tokens in/out, cache %, cost) for `feature`, `test-fix` and `parallel-review` on a fixed task and project | A short before/after table in each later PR, using the same task |
| G2 | **Cache and counting ship together** | The Anthropic parser reads `cache_creation_input_tokens` + `cache_read_input_tokens` and adds them to input **in the same change** that adds `cache_control`. A request with a cache marker but a response with no cache fields counts as "unknown", never as 0 | Fake-provider tests: an SSE stream with cache fields gives the right totals and cost; a stream without them still matches today's numbers exactly |
| G3 | **Filter logs carefully: always keep the tail and the error lines** | A separate prompt cap for command output. The UI keeps the full 200 KB. Always keep the last N lines **plus** lines matching failure patterns, with their stack frames and a few lines of context. Fall back to the plain tail when no pattern matches. Mark what was cut (`… 1,234 lines omitted …`) | Fixtures from real verbose runners (vitest, jest, pytest -v, go test -v, cargo test, gradle, xcodebuild): the failing test name, the assertion and the first stack frame of each failure must survive. Run as unit tests on the filter |
| G4 | **Partial refine: define deletion so that leaving a file out is never mistaken for removing it** | Leaving a file out **always means "unchanged"**. This phase adds **no** deletion: the artifact parser has no delete today, and adding one would touch ADR-0009's safety rules. If deletion is ever wanted it is an explicit, separate marker that goes through `writeArtifact`'s checks and asks for approval. Partial output only ships after a run-level "latest version per file" view exists | Tests: a refine that lists 1 of 3 files leaves the other 2 proposed (from implement) and deletes nothing; a block that looks like a deletion is ignored |
| G5 | **Treat cut-off answers as errors** | `stop_reason: "max_tokens"` (Anthropic) and `finish_reason: "length"` (OpenAI) become a step error, retryable **once** with a larger cap. Otherwise the step fails with a clear message; it is never accepted as complete. This lands **before or with** any lower output cap | Fake-provider tests for both stop reasons. The step does not succeed, and its artifacts are not offered for apply |
| G6 | **Cache only when the same model reads the block again** | The engine marks block A cacheable only if the run's plan shows another read **with the same resolved provider + model**, within the run, before the TTL runs out: loop body, parallel siblings, retries, reject redos or question rounds, or a later step on the same model. Otherwise no marker | Unit tests for the decision function: plan on the strong model + implement on the balanced one gives no marker; 3 parallel reviewers on one model gives a marker; a loop body gives a marker |
| G7 | **Shared ACP sessions: stop resending context only when a hash proves it has not changed** | Per pooled session, store a SHA-256 of the block A text that was sent. Send only block B when the hash matches **and** the session was not resumed or reloaded. Resend in full on any mismatch, a new session, a resume, a load, a different model, or when the context warning has fired | Tests: same context twice gives one copy; changed files resend; a resumed session resends |
| G8 | **Everything backwards compatible: new fields optional, user templates behave as before** | Additive Zod fields only (`Usage.cacheRead/WriteTokens?`, `Price.cacheRead/WritePerMTok?`). No `SCHEMA_VERSION` bump. Rendered prompt text stays byte-identical for user templates: caching only splits it at existing boundaries. Template changes apply to built-ins only, and existing factories keep their copied steps. Old runs without the new fields still load and total the same | `tests/api-contract.test.ts` against core and the mock. A snapshot test: every built-in and a sample user prompt render to the same text before and after (apart from the deliberate built-in template edits). Loading stored runs from before the change gives the same totals |

**Order this gives:** Phase 0 (G1, with G2's parser part) → G5 → the Phase 1 template and log changes (G3, G8) →
caching with G2 + G6 → ACP session dedupe (G7) → partial refine (G4) last, and only after the run-level file view
exists. Each step: `npm run check`, plus `npm run e2e` where it crosses the bridge or changes run flow.

## 6. Things to keep as they are

* Lazy, once-per-run blocks (`engine.ts:306-316`) and single-pass rendering. Caching builds on them.
* The free text check before the TypeSafe judgment (`engine.ts:1458-1463`).
* The CI log pipeline (scrub, tail, per-check split, 40k total). It's the model for command output.
* Prices entered by the user (ADR-0011). Cache multipliers can stay derived from the user's input price, so no bundled
  price list is needed.

---

## 7. Appendix: provider facts this relies on (fetched 2026-12-09)

* Anthropic prompt caching: up to 4 breakpoints; automatic mode with top-level `cache_control`; minimum 512 tokens on
  the 5.5 models (1,024–4,096 on older ones); 5-minute write 1.25×, 1-hour write 2×, read 0.1× (0.05× on Opus/Sonnet
  5.5); order is tools → system → messages; usage fields `cache_creation_input_tokens`, `cache_read_input_tokens`;
  `input_tokens` counts only what is after the last breakpoint.
  <https://platform.claude.com/docs/en/build-with-claude/prompt-caching>
* Prices (Opus 5.5 $4/$20, Sonnet 5.5 $2/$10, Haiku 5.5 $0.10/$0.50 per MTok):
  <https://platform.claude.com/docs/en/about-claude/pricing>
* Effort (`output_config.effort`, affects all output tokens; changing it can invalidate the cache):
  <https://platform.claude.com/docs/en/build-with-claude/effort>
* Token counting (free, estimate): <https://platform.claude.com/docs/en/build-with-claude/token-counting>
* Message Batches (50% off, most finish within an hour): <https://platform.claude.com/docs/en/build-with-claude/batch-processing>
* OpenAI prompt caching (automatic above about 1,024 tokens, exact prefix, `cached_tokens`, `prompt_cache_key`):
  <https://developers.openai.com/api/docs/guides/prompt-caching>; Batch: <https://developers.openai.com/api/docs/guides/batch>
* Claude Code headless (`--output-format json` with `usage` and `total_cost_usd`, `--max-turns`, `--max-budget-usd`,
  `--effort`, automatic caching): <https://code.claude.com/docs/en/headless>, <https://code.claude.com/docs/en/cli-reference.md>,
  <https://code.claude.com/docs/en/prompt-caching.md>
* ACP `usage_update` with cumulative session `cost`: <https://agentclientprotocol.com/protocol/prompt-turn>

Not verified: whether OpenAI-compatible local servers and gateways honour or reject `prompt_cache_key` and report
cached tokens. Treat both as optional per preset.
