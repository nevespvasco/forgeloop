# ADR-0023: The AI section of a pull request description: marked, previewed, and never touching human text

* Status: Accepted
* Date: 2026-12-03

## Context

A pull request description goes stale as commits land, and people want it kept current. But the description is the
author's text: overwriting it, even once, is the kind of surprise that ends trust in a tool.

## Decision

* The generated text lives between two HTML comment markers that Markdown does not render:
  `<!-- ai-factory:begin sha=<head commit> -->` … `<!-- ai-factory:end -->` (written as `forgeloop:` since the rename,
  with the old name still read: [ADR-0026](0026-renaming-the-app-to-forgeloop.md)). Only that region is ever replaced;
  everything else in the description is preserved byte for byte (`shared/pr-description.ts`, tested as a round trip).
  Without a region, one is appended at the end.
* The begin marker records the commit the text was written for. The watch stores the same SHA locally. A description is
  **stale** when its section's SHA differs from the head; a PR without a section is not stale (nothing is out of date),
  and one whose section has no SHA is treated as stale (it cannot be shown to be current).
* **Damaged markers stop everything.** Two begin markers, an end before a begin, a missing marker or an unclosed code
  fence make the update refuse and ask the user to fix the description by hand. Markers inside fenced code and inline
  mentions are ignored, so a person documenting them does not break anything. Generated text cannot forge a marker and
  cannot leave a code fence open.
* **It goes through the same preview and digest as every write** (ADR-0016): target `github-pr-description`. The preview
  body is the WHOLE new description, fetched fresh from GitHub; the digest covers it, so if a person edits the
  description between preview and confirmation, the confirmation is refused instead of overwriting their edit.
  A closed or merged pull request is left alone; the text is capped to GitHub's 65 536 characters.
* **The marker says what the text describes**, not what is current: a run knows the head SHA it started from
  (`WorkOrigin.headSha`); if the branch moved on since, the preview says so and the section is written, and stays, marked
  stale. The text is drafted by the existing "PR summary" step (template `pr-description-sync`).
* Writing the description needs the *Pull requests: write* permission the integration already requires.

## Consequences

* The user can always see, in GitHub, which part is the tool's, and delete it by deleting the block.
* A person who edits inside the markers loses that edit at the next update (the section is the tool's by definition).
* Only one section per description; no per-file or per-commit sections.
* Tested: `tests/pr-description.test.ts` (round trips, CRLF, fences, forged and damaged markers),
  `tests/ci-integration.test.ts` (preview, digest, concurrent human edit, stale, closed PR) and `e2e/smoke.mjs`.

## Alternatives considered

* **Replace the whole description**: simplest, destroys human text.
* **A bot comment kept up to date**: harmless, but the description is where reviewers look, and a comment cannot be
  "marked stale" in the place it matters.
* **A hidden footer without end marker**: cannot tell where generated text ends, so cannot replace it safely.
