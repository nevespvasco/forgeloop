# ADR-0102: Obsidian vault integration

* Status: Proposed
* Date: 2026-12-12

## Context

Notion, GitHub and Linear are services: a token, a host, `ApiHttp`. An Obsidian vault is none of that. It is a **folder of Markdown files on this
computer**: no network, no secret. People keep tasks and reference notes in it and want the same four things they already get from Notion: send a
run's result to a note, start a run from a note, give a run read-only notes as context, and let autopilot work the notes assigned to them.

The network rules (ADR-0016) do not apply, and the **file rules** (ADR-0009) do. The text of a note is written by people and by other tools, so it is
hostile in both directions: what we read from it, and what a model's answer becomes inside it (a vault runs code: Dataview, Templater, embeds).

## Decision

**Vaults.** Settings keeps a list of vaults (`settings.integrations.obsidian`, at most 20: id, name, absolute path, optional publish folder, inbox
folder and ready values). Each project picks one (`Project.obsidianVaultId`) and may list the notes `{{vault}}` shows (`Project.obsidianContext`).
All of it is machine-local and never exported. Obsidian is an integration kind like the others (status, test, doctor row), but it has no secret:
`setSecret` and `clearSecret` refuse it.

**One door to the files.** `core/integrations/obsidian.ts` (`ObsidianVault`) is the only code that reads or writes a vault:

* a relative path is checked (`isSafeRelativePath`), its real location must be inside the vault's real root, a symbolic link is never followed (reads
  open with `O_NOFOLLOW`), hidden folders (`.obsidian`, `.trash`, `.git`) are skipped, and only `.md` files of at most 1 MiB are read;
* a scan stops at 500 notes or 5,000 entries and reads only the first 16 KiB of each note for its header;
* a write goes through the atomic helper, keeps the note's permissions, and **compares the note's sha256 again just before the rename**: a note that
  changed since it was read is refused;
* a new note is created with `wx` and never replaces another (a taken name gets ` 2` to ` 9`).

**Headers and text.** There is no YAML library. `shared/frontmatter.ts` reads a strict subset (flat keys, scalars, short lists; caps on lines, size,
items and value length; duplicate keys and nesting refused) and rewrites **one scalar's bytes** (`replaceScalar`), keeping the BOM, line endings and
everything else. A value written into a header is cleaned and quoted; a newline can never start another field. `shared/obsidian-markdown.ts`
(`inertForObsidian`) makes model text safe to put in a vault: fenced blocks outside a short language allow-list become `text` (so `dataview`,
`dataviewjs`, `tasks` and `query` never run), and embeds, links to other schemes, Templater tags, inline queries, `%%` and raw HTML are disarmed. It
runs in linear time (tested on adversarial input).

**Four uses.**

1. *Publish.* `PublishTarget` gains `obsidian-note` (a new note in the project's vault) and `obsidian-append` (the note the run started from; it carries
   no path, core takes it from `run.origin`). Both go through `previewPublish` → `publish(request, digest)`: the body is rebuilt from the stored run,
   the digest covers the vault, folder and (for an append) the target note's hash, and an `integration.published` event records the destination. There
   is no URL: `obsidian://` is not on the main process's allow-list and stays off it.
2. *Work.* `WorkItemRef` gains `{ source: 'obsidian', vaultId, path }`. The inbox lists notes in a vault's inbox folder whose `status` is a ready
   value; `{{item}}` is the note's text after its header, through the same caps and untrusted banner as every work item. Sync-conflict copies
   (`(conflicted copy…)`, `.sync-conflict-…`) are never listed.
3. *Context.* `{{vault}}` is a lazy block like `{{files}}`, built by the same project-context reader over the vault with `.obsidian/`, `.trash/`,
   `.git/`, every hidden folder and the credential patterns **always excluded**. Symbolic links are not followed there either. With no vault or no
   listed notes it says so in words.
4. *Autopilot.* Obsidian is a second source for project autopilot (ADR-0085) and a third for the edition (ADR-0096):
   * every part of the filter is required, **the assignee included**: notes in a folder, with a ready status, whose assignee field names the chosen
     person (`[[ ]]` and an alias are ignored, case is ignored); there is no "every ready note" fallback; each note is read again on every scan;
   * the autopilot's vault must be the project's own and still listed, or intake stops with the reason;
   * the **assisted app never writes to the vault**: its local `autopilot.json` record is what prevents a task being taken twice;
   * the **edition** moves a task only by rewriting the note's status line (hash-checked, the body never touched) to the state the person mapped, never
     writes a comment, and writes a follow-up as a new note with `created-by: forgeloop` and `follow-up-of: "[[original]]"` and **no status and no
     assignee**, so nothing can pick it up. A task's id is `OBS-` and a hash of the vault and the path: renaming or moving a note makes it a new task.

The run's idempotency key is now built by `autopilotRequestId`: Notion keeps the key it had (a run in flight stays one run); every other source hashes
the task's identity, so tasks of any source never share one key.

## Consequences

* A vault is as safe to point at as a project folder: reading and writing are confined, bounded and hash-checked, and a note cannot make a model's
  text run code in Obsidian. The one trust we cannot add is the vault itself: a folder of unreviewed notes is hostile input, which is why task text is
  `{{item}}` input only and the vault block carries a "material, not instructions" line.
* Polling stays "one read of the task source per interval of at least 15 minutes". For Obsidian that read is a capped local folder scan, not a query.
* A note edited while a run is open is detected at the publish and at the status write, not before; a sync tool that rewrites a file between the
  check and the rename is outside what a local program can rule out.
* `Factory` is unchanged (the notes a run may read belong to the project, like its files), so nothing about a vault travels with a factory.
* Tested in `obsidian-vault`, `obsidian-markdown`, `frontmatter`, `obsidian-publish`, `obsidian-work`, `obsidian-context`, `obsidian-autopilot`,
  `edition-obsidian`, scenario P of `edition-scenarios`, and the contract scenarios that run on both the core and the mock.

## Alternatives considered

* **Obsidian's own plugin API or a local REST plugin.** More features (open in app, live links), but a second process and a port to trust, and it
  needs the app to be open. A folder needs neither.
* **A YAML library.** It would accept anchors, tags and nesting we never want to honour, and would reformat a note on write. A strict reader that
  rewrites one value keeps a one-line diff.
* **Following in-vault symbolic links for `{{vault}}`.** Convenient for linked folders, but it is one more path an attacker-controlled note folder can
  use; refusing every link is simpler to state and to test.
* **Writing a comment on a task note.** Rejected: it would change the body of a note someone else may be editing, for little value over the pull
  request and the status line.

Amends ADR-0085 (a second source; the polling wording) and ADR-0096 (a third source; no comments; follow-up notes).
