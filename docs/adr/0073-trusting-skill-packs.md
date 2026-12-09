# ADR-0073: Trusting skill packs: queue, batch trust and an import that outlives the screen

* Status: Accepted
* Date: 2026-12-09

## Context

A repository can hold dozens of skills, and importing one lands them all untrusted ([ADR-0020](0020-skills-untrusted-instructions.md)).
Trusting them one by one meant opening each, pressing Trust, and getting one more toast each time. The import itself lived in
the Skills screen's state: leaving the tab hid its progress and its Stop button while the loop kept running.

## Decision

* **Trust is unchanged: explicit, per content hash.** `skills.trustMany` takes `{ ref, sha256 }` items; each is checked like
  `skills.trust` (a changed or unknown skill is refused on its own, the rest still go through) and the file is written once.
  Nothing is ever trusted that the caller did not name, and an import never trusts anything.
* **Packs** are imported skills grouped by their repository (`origin.repo`, else read from the link). A pack's review dialog
  goes through its skills one by one (*Trust & next*, *Skip*) or trusts the ticked ones together; each skill can be read in full
  and unticked. A "needs review" queue does the same across packs. A row's *Trust* button asks first, showing the hash.
* **The import is a job outside the screen** (`features/skills/importJob.ts`): the link, the list, each row's state and a running
  *Save all* survive leaving the Skills page; one toast follows the work everywhere and has Stop-able state on return. One batch
  at a time. A "replace this skill?" question waits until a Skills screen is showing.
* Repeated "Skill trusted" toasts merge into one that counts.

## Consequences

* Forty skills are one decision per skill at most, and one click when the user chooses to trust the pack.
* A skill that changed between the listing and the click is refused, not trusted by surprise.
* Tested in `tests/skills.test.ts` (`trustMany`), `tests/api-contract.test.ts`, `tests/renderer-skill-packs.test.ts`,
  `tests/renderer-skill-job.test.ts` and the e2e smoke.

## Alternatives considered

* *Trust a whole repository's owner or repository by name:* rejected; trust must stay tied to the exact content, and a pack can change.
* *Trust on import:* rejected; ADR-0020 says an import is always untrusted.
