# ADR-0115: Reviewers read the files and never judge a cut copy

* Status: Accepted
* Date: 2026-12-13

## Context

In the Autopilot edition a task ran 13 rounds of "Verify until everything passes" over two runs, about six million tokens, and did not
converge. The task wrote a 40 KB design document. Each reviewer gets `{{diff}}`, which stops at 30 KB, and a new file only gets what is
left of that. The document was cut in section 4. The task coverage review ran on the fast model, judged the copy it was given, and
failed every round with "section 5 is not shown". Fixing the document could not help, because the missing sections were written.

The official guidance for agents agrees on three points: pass references and let the agent read on demand rather than paste large
artifacts; say how to get the rest when output is cut; and give a hard judgement to a stronger model than a simple check.

## Decision

* A review step (`kind: 'review'`) never edits and never runs commands, whatever the run allows (`engine/text.ts`). It still runs in the
  project folder, so a CLI provider can read any file there.
* A CLI review is told to read and give findings, and to propose no file (`READ_ONLY_REVIEW_RULE`, `GenerateRequest.proposeFiles`); only
  `generate` and `refine` steps ever have files applied (`engine/leaf.ts`).
* `{{diff}}` starts with one line that names the changed files (new files too, up to 80 names), and every cut says that it is only the
  prompt's copy and that the file is in the project folder (`core/git.ts`). The line follows the same rules as the diff: a new file that the
  context ignores or that looks like credentials is not named, because reviewers are told to open what it names.
* Every verification reviewer is told that a cut copy never means a part is missing: it opens the file before it writes that something
  is not there (`READ_THE_FILES`, `core/templates/index.ts`).
* The task coverage review gets a larger diff budget (`ACCEPTANCE_DIFF_BUDGET`, 120 KB; the others keep 30 KB) and the `coverage-review`
  role, which is the middle tier instead of the fast one (`editions/autopilot/shared/subagents.ts`).

## Consequences

* A reviewer can no longer fail a task for what the prompt cut off, and a provider that cannot read files at least sees more of the change.
* The task coverage review costs more per round than before. Fewer rounds are expected to pay for it.
* Review steps of any factory are now read-only; before, a review on an attended run with a CLI provider could edit. Tested in
  `tests/engine.test.ts`, `tests/git.test.ts`, `tests/edition-policy.test.ts`.

## Alternatives considered

* Raise the 30 KB limit for everyone: every reviewer would carry the whole change in every round.
* Leave the cut as it is and trust the model to ask: a small model reads "not shown" as "not done".
