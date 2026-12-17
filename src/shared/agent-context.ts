/**
 * The `{{files}}` block cut down for a CLI that edits the project itself (ADR-0140): the tree and the project's instruction files stay,
 * every other file is left out, since the tool opens what it needs in its own folder. Pure; the block's shape is the one
 * `buildProjectContext` writes: an optional tree, then one `### File: <path>` section per file in a fence longer than any inside it.
 */

/** The files every agent should read before it starts, kept whole wherever they are listed. */
const KEPT_NAMES: ReadonlySet<string> = new Set(['agents.md', 'claude.md', 'context.md'])

const HEADER = /^### File: (.+)$/

/** Said where the other files used to be. Fixed words. */
export const FILES_LEFT_OUT_NOTE =
  'The other project files are not pasted here: they are in your working folder. Open the ones you need with your own tools, starting from the tree above.'

/** A block with only the tree and the instruction files. A block in another shape is returned as it is, so nothing is lost by a mismatch. */
export function filesForAgent(block: string): string {
  const lines = block.split('\n')
  const kept: string[] = []
  let left = 0
  let i = 0
  while (i < lines.length) {
    const header = HEADER.exec(lines[i] as string)
    const fence = lines[i + 1] ? /^(`{3,})/.exec(lines[i + 1] as string)?.[1] : undefined
    if (!header || !fence) {
      kept.push(lines[i] as string)
      i++
      continue
    }
    // The section ends at the first line that is exactly its fence; a section that never closes ends the block.
    let end = i + 2
    while (end < lines.length && lines[end] !== fence) end++
    if (end >= lines.length) return block
    const path = (header[1] as string).trim()
    const name = path.split('/').pop()?.toLowerCase() ?? ''
    if (!path.includes('/') && KEPT_NAMES.has(name)) kept.push(...lines.slice(i, end + 1))
    else {
      left++
      // The blank line that separated this section from the one before goes with it.
      if (kept.at(-1) === '') kept.pop()
    }
    i = end + 1
  }
  if (left === 0) return block
  while (kept.length > 0 && kept.at(-1) === '') kept.pop()
  return `${kept.join('\n')}\n\n${FILES_LEFT_OUT_NOTE}\n`
}
