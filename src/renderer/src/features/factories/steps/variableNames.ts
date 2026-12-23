/**
 * Plain names for the variables of `lib/templateLint.ts`, so the "Insert variable" menu reads as what a person gets, not as code. A variable
 * with no name here is shown by its token (`tests/renderer-steps-editor.test.ts` keeps the two in step).
 */
export const VARIABLE_NAMES: Readonly<Record<string, string>> = {
  input: 'The task',
  memory: 'Notes from memory',
  files: 'Project files',
  vault: 'Obsidian notes',
  previous: 'Previous answer',
  iteration: 'Round number',
  each: 'This item',
  'each.index': 'Item number',
  'each.total': 'Number of items',
  'each.done': 'Items already done',
  'each.todo': 'Items still to do',
  item: 'The issue, pull request or note',
  diff: 'Changes so far (git diff)',
  feedback: 'Your feedback',
  rejected: 'The answer you rejected'
}
