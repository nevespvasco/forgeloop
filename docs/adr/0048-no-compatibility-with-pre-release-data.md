# ADR-0048: No compatibility code for data written by earlier pre-release versions

* Status: Accepted
* Date: 2026-12-05
* Supersedes: [ADR-0026](0026-renaming-the-app-to-forgeloop.md) (only the parts that read the old name; the rename stands)
* Amends: [ADR-0046](0046-every-factory-belongs-to-a-project.md) (no migration of factories without a project),
  [ADR-0043](0043-projects-inherited-by-factories.md) (`projectOverrides` and `PROJECT_FIELDS` are gone)

## Context

The app has no users yet besides its developer, but it carried code to read data written by earlier versions:

* the copy of the `AI Factory` user data folder on first start, and the old keychain name kept for it;
* `ai-factory.*` localStorage keys and the old `sidebar-collapsed` key;
* the `ai-factory.workflow` format tag on exports and project flow files;
* `ai-factory:` markers in pull request descriptions;
* factories without a project, attached once to the project for their own folder (`migrateStandalone`), and
  `factories.save` attaching a factory that only carries a folder;
* the `projectOverrides` field, read from old files and ignored;
* provider files written before the `added` flag existed.

Each of these was tested and documented, and each made the code it lived in harder to read for no one's benefit.

## Decision

Remove them. Only the current shapes are read:

* `<userData>` is whatever Electron derives from the product name (`Forgeloop`), or `--user-data-dir`.
* Preferences are read from `forgeloop.*` keys only.
* `FactoryExportSchema.format` is the literal `forgeloop.workflow`; any other tag is "not a Forgeloop workflow".
* Only `forgeloop:` markers delimit the AI section of a pull request description.
* `factories.save` refuses a factory without a `projectId`, whatever folder it carries. `projectId` stays optional in
  the schema only because imports and templates are placed into a project after parsing.
* `projectOverrides` is not in `FactorySchema`; Zod drops the key if a file still has it, so it can never be imported.
* A provider file entry without `added` takes the preset's default.

Repairing a run whose `summary.json` is missing (a write interrupted between `run.json` and `summary.json`) stays: it is
recovery from a crash, not compatibility.

## Consequences

* Data written by 0.3.x or by builds before ADR-0046 is not read. Anyone holding such data starts fresh.
* From now on, until there are real users, a stored shape may change without a migration. Once the app has users, the
  rule in AGENTS.md applies again: change persisted shapes additively, or bump `SCHEMA_VERSION` and migrate on load.
* Tests that covered the removed paths are gone; `tests/projects.test.ts` checks that a factory without a project is
  refused even when it carries a folder, and that `projectOverrides` never survives an import.

## Alternatives considered

* **Keep the compatibility code until 1.0.** It protects no one today and every feature built on top must keep it
  working.
* **Remove it behind a `SCHEMA_VERSION` bump with a one-shot migration.** That is more compatibility code, for the same
  absent users.
