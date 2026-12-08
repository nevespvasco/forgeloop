# ADR-0067: TypeSafe can rate step difficulty and pick skills in the planner, behind its own switch

* Status: Accepted. Extends [ADR-0066](0066-typesafe-judged-conditions.md) and [ADR-0037](0037-step-difficulty-tiers-and-loop-escalation.md) (tiers)
* Date: 2026-12-08

## Context

"Suggest tiers" and "propose a setup" ask a general model to answer in JSON and then parse the text. Two of those answers
are judgments with a number inside: how hard a step is, and whether a skill helps a task. TypeSafe returns exactly that
shape (a *score* along ordered levels, a *noul* probability), with nothing to parse.

Unlike a judged condition, these calls send what the user typed to plan with: the task and the step prompts. That is
more than ADR-0066 promised, so enabling TypeSafe is not consent for it.

## Decision

**Its own switch.** `settings.integrations.typesafe.planner` (default off) and the integration itself must both be on,
with a saved key. Otherwise the planner runs exactly as before and TypeSafe is never contacted
(`IntegrationService.assist.available()`).

**Difficulty is a Score.** One request per model step, with three levels described in `DIFFICULTY_LEVELS` (mechanical,
carrying out clear instructions, deep reasoning others rely on). The score is a number between 0 and 2, mapped to a tier in
code (`tierFromScore`: below 2/3 fast, above 4/3 strong). The `why` is built in code from the number, never from service text.

**Skills are a Noul each.** One request with a question per available skill, from the skill's name only (never its text, as
in ADR-0020). Skills at or above `SKILL_KEEP_ABOVE` (0.6) are kept; they replace the model's list for the whole setup.
Question ids are positional (`s0`, `s1`, …): a name is never used as a key.

**Sent:** the task text, the step kind, title and prompt (shortened as before), the workflow purpose, skill names. No project
files, no memory, no keys.

**Failure never blocks.** Any error, or a step TypeSafe could not rate, falls back to the model path that already existed;
the user sees a normal result. A cancelled request is cancelled.

## Consequences

* Ratings are repeatable numbers instead of model prose, and cost one small request per step.
* Two switches to understand; the settings text says what the second one sends.
* The service's answers are validated numbers only. Nothing it returns reaches a prompt, a command or a template.
