# ADR-0135: Each step asks the Claude CLI for an effort

* Status: Accepted
* Date: 2026-12-15

## Context

The Claude CLI thinks as hard as its effort level says, and output (thinking included) costs about five times input. Forgeloop never
set one, so every call took the person's own default: the last `/effort` they chose in Claude Code, which sticks in
`~/.claude/settings.json`. On this machine that was `high`. A run therefore classified a task, read the project and ran checklist
reviews with the same effort as it built the code. One task took 97 minutes and wrote 633k output tokens.

The CLI (2.1.347) takes `--effort <low|medium|high|xhigh|max>` for that call only; it does not change the person's default. It works
on the current haiku and opus (checked with one call each). The effort is part of the prompt cache key, so changing it inside one
conversation makes the next call read the whole conversation again.

## Decision

* A step may carry `effort` (`EffortLevelSchema`, optional). The engine passes it to the provider only when the provider is the Claude
  CLI (`continuesSessions`), and records it on the step run (`StepRun.effort`) so the run says what it asked for. Every other provider
  ignores it.
* The CLI provider adds `--effort <level>` before a trailing `-`, for a known level only, and never over an `--effort` the person put
  in the provider's own arguments. A session retry is built from the same request, so it asks for the same effort.
* Autopilot gives the effort with the model tier, from the step's role (`modelForRole` in `shared/subagents.ts`):
  * `low`: reading, classifying, checklist reviews, summaries;
  * `medium`: building, cutting into slices, fixing, judging task coverage and design;
  * `high`: security and architecture reviews.
* The steps that share one conversation (the passes of a loop, the fixes of the verification rounds) have one role each, so the effort
  does not change inside a conversation.
* The assisted app sets no effort on its own: a step there keeps the CLI's default unless its factory says otherwise.

## Consequences

* Routine steps write far less thinking, and a task's time is spent where the work is. Building at `medium` instead of the person's
  `high` is a bet on speed; if quality drops, `implement` is the one line to change.
* The task page shows the effort next to the model (`opus · medium`).
* Tested in `tests/claude-cli-effort.test.ts`: the flag, the person's own flag winning, other CLIs untouched, the retry, the engine
  passing and recording it for the Claude CLI only, and an effort on every model step of a task and of a fix run.

## Alternatives considered

* **`MAX_THINKING_TOKENS=0` for routine steps.** Stronger than `low`, but it does not apply to every current model, and `low` already
  keeps thinking short.
* **One effort for the whole run.** Simpler, but it either slows the cheap steps or weakens the security review.
* **Writing the person's default.** It would change their own Claude Code, which is theirs.
