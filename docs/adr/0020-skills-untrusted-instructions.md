# ADR-0020: Skills are untrusted instructions, trusted by content hash

* Status: Accepted
* Date: 2026-12-03

## Context

Review and implementation quality came only from a step's own prompt. Market and in-house "skills" (a folder with a
`SKILL.md`, reference documents and sometimes scripts and a JSON schema) encode a method that a step can follow, for
example a security audit. Providers have no tool loop (see CONTEXT.md non-goals), so a model cannot open a skill's
reference files on demand: whatever it should know must be inlined into the prompt. A skill is text written by
someone else, and a project skill is exactly as hostile as the repository it lives in; a skill folder may also contain
scripts that a careless implementation would run.

## Decision

* **Discovery** (`src/core/skills/`, pure Node). Project skills are read from `.factory/skills`, `.claude/skills` and
  `.agents/skills`; the user's own skills from `~/.claude/skills`; imported market skills from `<data>/skills`. On a
  name clash the higher source wins: project, then user, then imported (the loser is listed as shadowed). All reads go
  through the existing path rules (`core/project-files.ts`): relative path, realpath inside the root, no symlink
  following, size and file-count caps. Symlinked skill folders are skipped and reported.
* **The user's own skills are off by default.** They are never read unless the user enables them globally
  (`Settings.userSkillsEnabled`) or for one factory (`Factory.allowUserSkills`). The per-factory flag is never exported
  and is reset on import, like `trustCommands`.
* **Nothing in a skill is ever executed.** Only text references (`.md`, `.markdown`, `.txt`, `.json`, `.yaml`, `.yml`)
  are read. Scripts (`.cjs`, `.sh`, ...) and anything else are listed as "not loaded"; on import they are not even
  downloaded. A skill never causes a `command` step to run, and command, loop and parallel steps never take skills.
* **Use.** `Step.skills` and `Factory.skills` (names only, both optional; unset on a step means "the factory's",
  `[]` means none). At render time the engine appends the skill text to the step's **system prompt after template
  rendering**, so it is never re-expanded as template syntax and `{{...}}` inside a skill stays literal. Each skill is
  budgeted (`Settings.skillBudgetChars`, split equally among the step's skills): `SKILL.md` first, then only the
  reference files it mentions, in order of mention, cut at a line boundary. The text is wrapped in delimiters whose
  closing marker cannot occur inside the skill.
* **Trust by content.** The hash of a skill is a sha256 over every file that would be inlined (path and content). A
  skill is used without asking only when that exact hash has been trusted (`<data>/skill-trust.json`); project skills
  are scoped by the project's real path. The first use, and every use after any change (even one reference file), makes
  the step wait at a `before` gate, exactly like an untrusted command, with the skill names and hashes shown. The hash
  is computed from the same bytes that are inlined (read once per step), so a file changed between check and use cannot
  slip through. Trusting needs the hash the user previewed.
* **Imports always reset trust.** `skills.previewImport(url)` fetches a GitHub folder pinned to a commit SHA through
  the GitHub integration's `ApiHttp` ([ADR-0016](0016-github-and-notion-integrations.md): the one configured host,
  response caps, token scrubbing; it needs GitHub switched on with a credential, and only links on that host are
  accepted) and keeps it in memory; when the link holds several skills it returns their folders as links pinned to the
  same commit, built from the parsed URL, and downloads none until one is picked;
  `commitImport(token)` saves exactly what was previewed, untrusted, even when the same name or content was trusted
  before. Each blob is checked against its git object id in that commit's tree. There is no auto-update. Saving several
  skills from the list ("Save all") is the same `previewImport` then `commitImport` for each one, one at a time and
  untrusted; the renderer does it, so the core's pending-preview cap is never exceeded and nothing new crosses the bridge.
* **Audit.** A `skill.used` run event (`name`, `source`, `sha256`, file count, truncated, `trusted`) is recorded for
  every skill inlined into a step, through the normal `RunManager.record` path, so `seq` stays gap-free. `StepRun.skills`
  carries the same metadata for the approval panel.
* **Exports carry references, not content.** A factory export contains skill names only.
* **Suggestions never load anything.** The UI may mark a skill as suggested by matching its description to the step
  kind, and the Code review and Parallel review templates offer "Use a security skill if one is available", but the
  user ticks the option, sees the match and can change or clear it; nothing is enabled silently.
* No new network calls: only the import, only the configured GitHub host.

## Consequences

* A hostile repository can ship a skill, but it cannot use it without the user's gate approval or trust, and it
  cannot run code. It can still try to steer the model (prompt injection), which is why the gate shows what is used and
  the same untrusted-output rules apply to everything the model returns.
* A skill changing under a trusted factory (for instance after a `git pull`) pauses runs until reviewed again.
  Scheduled runs wait at that gate.
* A step that names a skill which is not available fails with a clear message instead of running without it.
* Skill text spends tokens; the budget is per step and visible in the audit event (`truncated`).
* Tested in `tests/skills.test.ts` and the e2e smoke test.

## Alternatives considered

* Executing bundled validators (for example `.cjs` report validators): they would run with the user's privileges on
  code from a stranger. Rejected; the model is told to describe what a validator would check.
* Trust per skill name or per source: a name says nothing about content, and "trust once" would silently cover later
  edits. Rejected in favour of a content hash.
* Letting the model fetch reference files on demand: needs a tool loop, which is a non-goal today.
* Templating skill text so it can use `{{files}}`: reopens the injection path ADR-0007 closed.
