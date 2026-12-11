# 0092. One overflow menu per title bar, selection and notices without colour

Status: accepted. Amends ADR-0079 (rule B) and the Callout look of ADR-0090.

## Context
Factory and project title bars carried a settings button, Pin, Run app, a second "Run app options" menu and a third menu.
Selected rows used an orange edge, and kit notices tinted their whole background (muddy olive and red on the dark surface).

## Decision
* A title bar has its main buttons (Run app, Run, New factory here, Revert, Save project) and **one** ⋯ menu. Settings…, Pin,
  Run app settings…, the app log, copy, template, export, save into the project folder, version history, clean up, archive and
  delete live in it, in groups, with Delete… last. `useRunApp` returns the app's state, its two menu items and its dialogs.
* The factory settings drawer is split into Budget, Safety, Agents and Schedule; each group is a titled card.
* A selected row is marked by a stronger neutral border, never the accent (the accent is for what the user can act on, ADR-0019).
  A factory card that waits for the user keeps its accent edge.
* Notices use `components/Callout`: a neutral raised surface, with the tone only on the icon and title.
* A global list reset (`ul, ol`) removes browser markers from kit lists (breadcrumb, status rows); table rows are clickable
  as a whole through a stretched link.

## Consequences
Fewer controls per header; every former action is still one menu away and the palette keeps its settings command.
