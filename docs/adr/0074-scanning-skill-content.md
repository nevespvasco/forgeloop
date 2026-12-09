# ADR-0074: Scanning skill content: a built-in, offline first look

* Status: Accepted
* Date: 2026-12-09

## Context

Skills are untrusted instructions ([ADR-0020](0020-skills-untrusted-instructions.md)). The gate is the content hash: nothing is used
until a person trusts exactly that text. But a person trusting forty imported skills cannot read forty files, and ADR-0020 offered
them no help in knowing where to look.

## Decision

* `src/shared/skill-scan.ts` reads the loaded text files of a skill and returns findings (rule, severity `high|medium|low`, file,
  line, a printable excerpt): hidden direction-control and tag characters, zero-width characters, "ignore previous instructions" and
  "do not tell the user" phrasing, role resets and prompt reveals, downloads piped into a shell, destructive commands, credential
  stores named together with sending something out, secrets read from the environment, dynamic eval, long encoded blobs, HTML
  comments that read like instructions, very long lines, and links to hosts outside a short list (low).
* It is **pure, offline and never executes anything**. It lives in `shared` so the core and the dev:ui mock apply the same rules.
  Rules read at most 2000 characters of a line and comments are found with `indexOf`, so a hostile file costs a linear pass
  (tested). Excerpts are capped and hidden characters are shown as `U+XXXX`, never rendered.
* The core runs it per content hash (cached) on `skills.list` (counts on `SkillSummary.scan`), `skills.preview` and
  `skills.previewImport` (`findings`). The review and import dialogs show the lines first; rows show the counts; in a pack review a
  skill with a high finding starts **unticked** and says so.
* **It is a hint, never a gate.** A clean scan does not make a skill safe and a finding does not stop anyone from trusting; trust
  still goes by the reviewed hash only. Nothing in the policy, the engine or `trustMany` reads a scan.

## Consequences

* A reviewer meets the dangerous-looking lines before the prose. False positives cost one glance; plain mentions of `.env`-style files
  do not count unless something is sent out (the common "never commit `.env`" advice stays quiet).
* Heuristics are evadable (paraphrase, other languages). The scan complements ADR-0020; it does not replace reading or the hash gate.
* Tested in `tests/skills-scan.test.ts` (a fixture per rule, quiet text, a hostile large file) and `tests/skills.test.ts`.

## Alternatives considered

* *Block trust on a high finding:* rejected; false positives would make the app unusable for legitimate security skills that quote
  attack patterns, and the user stays the decider.
* *An external scanner as the only check:* rejected as a requirement; an optional one can be added on top (it would run a local
  program and, for a cloud analyzer, send text out, so it needs its own opt-in and decision).
