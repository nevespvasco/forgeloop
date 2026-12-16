# ADR-0136: New tasks may go to another tool than the source

* Status: Accepted
* Date: 2026-12-15

## Context

The edition reads a project's tasks from one tool (Linear, Notion or an Obsidian vault) and writes the follow-ups a run notes back to
that same tool: a sub-issue in Linear, a page in the Notion board, a note next to the original in the vault. People keep their work
in more than one place. A common case is a team board in Notion that holds what is ready, and a personal vault where loose ideas wait
for triage. The follow-ups are those loose ideas, so they belong in the second place, not on the team board.

## Decision

* A project may set `followUpTarget` (`same`, `notion`, `linear` with a team key, or `obsidian` with a vault and a folder). Unset, or
  the same tool as the source, keeps the old behaviour. The field is optional, so stored configs read as before.
* Only the follow-ups move. Reading ready tasks, moving their status and commenting on them stay with the source.
* `shared/follow-up-target.ts` resolves the target and says what it still needs (`followUpTargetIssues`); the app (`configIssues`)
  and the setup form (`formIssues`) both call it. The checklist gains a line for the target's integration when it is not the source.
* A follow-up written to another tool cannot link to its original, so its text names the original's id and, when the source gave one,
  its https link (`TaskRow.url`, kept at intake). In a vault the header holds `follow-up-of: <id>` as plain text, never a `[[link]]`.
* The rules of each tool are unchanged. A Linear issue is created in the team found by its key (`createInTeam`, values as GraphQL
  variables) and gets the team's default state. A Notion page goes to the board database of the settings. An Obsidian note goes
  through `createFollowUpIn` into a listed vault (`vaultFor`), with no status, no assignee and the text made inert (ADR-0109). None
  of them is ever ready, so the edition never takes its own follow-ups.

## Consequences

* Read from Notion and write to Obsidian (or any other pair) is one choice in the Tasks tab.
* A vault project whose new tasks go to Linear or Notion sends the follow-up text off the machine. A vault on its own never does
  (ADR-0109); here it is the person's choice in the setup, and the text names the note by its title and id, never by its path.
* A Linear target must be one of the teams in Settings when that list is not empty.
* The vault for new tasks is checked against the listed vaults when the setup is saved, like the source vault.
* Tested in `tests/edition-scenarios.test.ts` (Q: Linear source, Obsidian target, end to end), `tests/edition-obsidian.test.ts`
  (the note and the config issues) and `tests/edition-integrations.test.ts` (the team lookup).

## Alternatives considered

* **Several sources and several targets per project.** More than anyone asked for, and the state map would then need one per tool.
* **Linking across tools** (a Notion relation to a Linear issue, a vault link to a Notion page). Each tool would need the other's ids
  and hosts; a plain id and https link in the text is enough for a person and adds no network call.
