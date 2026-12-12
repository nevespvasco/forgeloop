# ADR-0101: Skills: the project first, then a pinned allow-list with a clean scan

* Status: Proposed
* Date: 2026-12-12

## Context

ADR-0020 and ADR-0075 keep skills untrusted. An unattended run cannot wait for a person to review each one.

## Decision

* The project's own skills always come first. Outside skills come only from an **allow-list of repositories pinned to a commit**, and are trusted only while a scan (the optional external scanner of ADR-0077) of that exact hash shows no finding of medium or higher. Skill text is still untrusted instructions: appended after rendering, never executed.
* Resolution is per factory and has no screen. A skill whose hash changes loses its trust.
* **Outside skills** are fetched by `skill-adoption.ts`: each allow-list entry is imported at its pinned commit (a commit that differs is refused), the built-in scan and the external scanner both run on the exact content, and only a result with nothing of medium or higher severity gets `trust`. Without the scanner, or if it fails, nothing outside the project is trusted.
* **Learned skills** are off by default (`learnSkills` per project). When the same check fails on three distinct tasks the app writes a short skill from the recorded facts (never a model's free text; a check name with anything unusual is not used), scans it, and proposes it as a pull request to the integration branch that adds only `.claude/skills/<name>/SKILL.md` (`githubEdition.proposeNewFile`). It reaches the project only when a person merges it.

## Consequences

Unattended runs can use known-good outside skills without a person, and nothing a skill folder holds is ever run.

See ADR-0093 for the edition this belongs to.
