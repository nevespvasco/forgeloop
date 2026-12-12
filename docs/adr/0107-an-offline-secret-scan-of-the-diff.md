# ADR-0107: An offline secret scan of the diff

* Status: Proposed
* Date: 2026-12-12

## Context

The security review is a model's opinion. A credential added to the code is a fact that can be found without a model, and without the
network (ADR-0016's list of network calls does not allow audit services, so none are added here).

## Decision

* When evidence is recorded for a commit (ADR-0105), the lines the branch adds to the integration branch are scanned
  (`shared/secret-scan.ts`): known token shapes, private key headers, and a secret assigned to a literal. Placeholders and environment reads are ignored.
* A finding fails the **security** category for that commit and appears as a warning with the file, the line and the kind of secret. The value is
  never kept. The merge gate (ADR-0105) therefore says no until a later commit has none.
* Linear, capped in lines, line length and findings. The scan is a hint: it never starts anything and never touches trust or policy.
* Audit tools that need the network stay out until an ADR widens the list of network calls (off by default, opt-in).
