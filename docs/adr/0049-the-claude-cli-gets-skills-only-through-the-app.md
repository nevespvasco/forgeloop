# ADR-0049: The Claude CLI gets skills only through the app; the planner asks for open questions only when there are some

* Status: Accepted
* Date: 2026-12-06
* Amended by: [ADR-0130](0130-the-claude-cli-starts-no-mcp-servers-of-its-own.md) (the CLI also starts no MCP servers of its own)
* Amends: [ADR-0020](0020-skills-untrusted-instructions.md), [ADR-0045](0045-editable-templates-and-the-two-creation-flows.md)

## Context

* Skills are untrusted instructions. The app finds them, hashes them, asks before the first use and after every change, and
  appends the text of the ones a step names to its prompt (ADR-0020).
* The Claude CLI runs in the project folder and, on its own, also loads skills and slash commands from the user's folder and
  from the project. That path never meets the trust gate or the per-step choice: a skill the user did not pick can shape a step.
* The setup the planner proposes had steps with no system text, so the "say so instead of guessing" rule the shipped templates
  carry never reached them, and nothing asked a plan step to surface what it did not know.
* There was no template for a step that must be answered by the person before work goes on.

## Decision

* `buildCliArgs` adds `--disable-slash-commands` for the Claude CLI (`isClaudeCli`) on every run, ahead of a trailing stdin
  marker. It is added in code, not in the preset: a saved provider keeps the arguments it was saved with. Skills still arrive,
  as text, from the factory or step.
* The CLI still reads the user's own settings and the project's `CLAUDE.md`. Cutting those (`--setting-sources`) also changes
  login and permissions, and is a separate decision.
* The planner's prompt tells a plan step to end with "Open questions" and "Assumptions" **only if** the task leaves real
  decisions open, and names `{{item}}`. `{{feedback}}` is not mentioned: the engine appends the answer and the previous
  attempt when a step is rejected with feedback. Proposed steps carry the shared `ENGINEER` system text (`core/prompts.ts`).
* Templates may suggest several skills (`skillHints`, one picker each). They never pre-select one; a missing skill means the
  template runs without it. New templates: *Spec after an interview*, *Interview, then update the domain docs*, *Build
  test-first*; Debug and Refactor gain a suggestion. An interview is a gated step answered by rejecting it with feedback.

## Consequences

* A skill takes effect only through a factory or step, so it is covered by the trust gate and the audit trail.
* A person who relied on the CLI picking up a skill by itself must now attach it to the factory or step.
* Tested in `tests/providers.test.ts`, `tests/command-access.test.ts`, `tests/propose-setup.test.ts`, `tests/skills.test.ts`.
* Not verified against a real run of the CLI; the flag was read from `claude --help`.

## Alternatives considered

* **Change only the preset's `args`**: does not reach anyone who has already saved a provider.
* **Leave the CLI alone and document it**: the trust gate would stay optional for exactly the provider most people use.
* **Always require an "Open questions" section**: noise when nothing is open, and a reason to invent questions.
* **Fix a skill in a template**: a missing skill fails the run; suggesting keeps templates usable by everyone.
