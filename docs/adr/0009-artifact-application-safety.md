# ADR-0009: Applying model-proposed files is confined and re-derived

* Status: Accepted
* Date: 2026-12-03

## Context

Models propose files in fenced code blocks. Writing those to disk is the most dangerous routine action in the app:
paths may escape the project, symlinks may redirect writes, and the UI could be tricked into sending different
content than the model produced.

## Decision

* An artifact is only recognised when a fence names a relative file path (info-string `file=`, a bare path, or a
  marker comment).
* `writeArtifact` enforces a safe relative path, a realpath-inside-the-project check, refuses symlinks, caps size,
  and writes atomically.
* `runs.applyArtifact` ignores the content sent by the UI: it re-extracts the artifact from the **stored run output**
  and only applies a file that the step actually proposed.
* The UI always confirms create vs overwrite and shows a real diff for overwrites (reads go through the equally
  confined `project.readFile`).
* Each applied file is recorded as an `artifact.applied` event.

## Consequences

* A compromised renderer or a hostile model cannot write outside the project or inject different content.
* Legitimate setups that rely on symlinks inside the project are not written through; that is intentional.
* Tested with traversal, symlink, size and tampered-content cases.

## Alternatives considered

* Trusting the renderer's payload: simpler, unsafe.
* Auto-applying without confirmation: faster, removes the human from the one step that matters.

See also [ADR-0114](0114-reading-fenced-blocks-in-model-output.md): how the blocks are read, and why a file whose block never closed is not applied.
