# ADR-0055: Agent sessions across steps, configuration options and resume

* Status: Accepted
* Date: 2026-12-06

## Context

[ADR-0053](0053-acp-client-provider.md) started one agent process and one session per model step and ignored the step's model. An agent
that keeps its session between steps remembers what it read and did, so a later step does not start from nothing; and a failed run
that is resumed could pick up the agent's own state instead of restarting it. ACP also lets the client choose the model, thinking
level and mode through the session's configuration options, and reports how full the context window is.

## Decision

* **A factory option `sessions`**: `per-step` (default, unchanged), `shared` (one session per provider for the whole run) or
  `by-kind` (shared, except `review` and `test` steps, which start fresh so they judge with clean eyes). Other providers ignore it.
* **A pool per run** in `core/providers/acp/provider.ts`, keyed `<runId>:<providerId>`. A shared agent process stays alive between
  steps; the time limit applies to each prompt, not to the process. The engine closes the run's sessions when it ends, however it
  ends (`session/close` when the agent supports it, then the process tree is stopped). An agent that died, timed out or did not
  answer a cancel is never reused.
* **Configuration options are chosen from what the agent lists, by meaning, and never invented** (`acp/config.ts`):
  * the step's resolved **model** is matched by id or name (exact first, then part of the name) against the `model` option;
  * the step's **difficulty tier** picks a **thinking level** (`fast` → low, `balanced` → medium, `strong` → high); a loop that
    escalates ([ADR-0037](0037-step-difficulty-tiers-and-loop-escalation.md)) therefore raises the thinking level and the model through
    the same resolution;
  * a **`plan` step** asks for a `plan` mode when the agent has one.
  
  A value is set once per session and only when it differs. When the agent does not offer the model, or refuses it, the step says so
  (`StepRun.agentNotes`) and the agent's own default is used.
* **Resume.** Each step stores the agent's own session id (`StepRun.agentSessionId`). When a run that shares sessions is resumed and
  the agent advertises `session/resume`, the app resumes it; otherwise, with `loadSession`, it loads it and **ignores the replayed
  history** (updates arriving with no prompt open are dropped). If neither works, or the agent refuses, a new session starts and the
  step is told. The existing rule still holds: only a prefix of finished steps is reused, so this continues the agent's state, it does not
  skip work.
* **Context meter.** `usage_update.used` and `size` become `StepRun.context`, a small meter on the step, and a note once the window is
  85% full.

## Consequences

* A shared session sees everything earlier steps did; use `by-kind` or `per-step` for steps that must not be influenced.
* Cost and token counts stay per step (the agent's running cost is turned into increments per prompt).
* Not done: a per-factory mapping of step kinds to agent modes. Only `plan` is mapped, and other modes stay as the agent has them.
* Tests: `tests/acp-sessions.test.ts` (the three modes, closing, model/tier/mode selection and notes, resume and load, a session that
  cannot be continued, the context warning, config matching) against the fake agent.

## Alternatives considered

* One long process per provider for the app, not per run: runs would share state and a crash would take them all down.
* Always sharing: it would make review steps agree with the work they review.
