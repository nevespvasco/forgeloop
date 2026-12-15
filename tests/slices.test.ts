import { describe, expect, it } from 'vitest'
import { stripArtifacts, extractArtifacts } from '../src/shared/artifacts'
import {
  MAX_NOTES_CHARS,
  MAX_SLICE_TEXT_CHARS,
  MAX_SLICE_TITLE_CHARS,
  SLICE_RETRIES,
  advanceLedger,
  checksPassed,
  currentSlice,
  ledgerComplete,
  newLedger,
  parseSliceList,
  sliceNotes,
  sliceView,
  stepOutputVariables
} from '../src/shared/slices'
import { autoCompactWindow, parseCompactWindow, windowFromArgs } from '../src/shared/claude-cli-windows'

/** ADR-0133: the engine keeps the ledger of slices; a pass reads its slice and short notes, never the last pass's files. */

describe('reading the slice list a plan wrote', () => {
  it('reads a JSON array of slices, keeping what each delivers and when it is done', () => {
    const parsed = parseSliceList('Here:\n[{"title":"Scaffold","delivers":"the app shell","doneWhen":"it builds"},{"title":"Search","delivers":"a search box","doneWhen":"tests pass"}]')
    expect(parsed?.items).toEqual([
      { title: 'Scaffold', text: 'Scaffold\nDelivers: the app shell\nDone when: it builds' },
      { title: 'Search', text: 'Search\nDelivers: a search box\nDone when: tests pass' }
    ])
    expect(parsed?.dropped).toBe(0)
  })

  it('reads a numbered Markdown list, with the lines under each number belonging to it', () => {
    const text = [
      '1. **Scaffold, TMDB server proxy and app shell**',
      '   - Delivers:',
      '     - Next.js app shell',
      '   - Done when: the shell renders',
      '2. **Search, suggestions and results grid**',
      '   - Delivers: a grid',
      '3. Request queue'
    ].join('\n')
    const parsed = parseSliceList(text)
    expect(parsed?.items.map((s) => s.title)).toEqual(['Scaffold, TMDB server proxy and app shell', 'Search, suggestions and results grid', 'Request queue'])
    expect(parsed?.items[0]?.text).toContain('Next.js app shell')
    expect(parsed?.items[0]?.text).not.toContain('a grid')
  })

  it('reads nothing when fewer than two slices can be found, so the loop runs as before', () => {
    expect(parseSliceList('Just build it.')).toBeUndefined()
    expect(parseSliceList('1. Only one')).toBeUndefined()
    expect(parseSliceList('[]')).toBeUndefined()
  })

  it('caps the list, the titles and the texts, drops repeats and removes control characters', () => {
    const many = JSON.stringify(Array.from({ length: 9 }, (_, i) => ({ title: `Slice ${i}\u0007`, delivers: 'x'.repeat(5000) })))
    const parsed = parseSliceList(many)
    expect(parsed?.items).toHaveLength(6)
    expect(parsed?.dropped).toBe(3)
    expect(parsed?.items[0]?.title).toBe('Slice 0')
    expect(parsed?.items[0]?.text.length).toBeLessThanOrEqual(MAX_SLICE_TEXT_CHARS)
    expect(parseSliceList(JSON.stringify([{ title: 'y'.repeat(500) }, { title: 'b' }]))?.items[0]?.title.length).toBe(MAX_SLICE_TITLE_CHARS)
    expect(parseSliceList('1. Same\n2. Same\n3. Other')?.items.map((s) => s.title)).toEqual(['Same', 'Other'])
  })

  it('keeps a slice text that looks like a template as plain text', () => {
    const parsed = parseSliceList('[{"title":"A {{input}}"},{"title":"B"}]')
    expect(parsed?.items[0]?.title).toBe('A {{input}}')
  })
})

describe('the ledger', () => {
  const items = [
    { title: 'One', text: 'One' },
    { title: 'Two', text: 'Two' },
    { title: 'Three', text: 'Three' }
  ]

  it('moves to the next slice when the project checks pass', () => {
    let l = newLedger(items)
    expect(currentSlice(l)).toBe(0)
    l = advanceLedger(l, 0, true)
    expect(l.done).toEqual([0])
    expect(currentSlice(l)).toBe(1)
    l = advanceLedger(advanceLedger(l, 1, true), 2, true)
    expect(ledgerComplete(l)).toBe(true)
    expect(l.failedChecks).toEqual([])
  })

  it('builds a slice again when the checks fail, then moves on and remembers the failure', () => {
    let l = newLedger(items)
    l = advanceLedger(l, 0, false)
    expect(currentSlice(l)).toBe(0)
    expect(l.attempts[0]).toBe(1)
    for (let n = 0; n < SLICE_RETRIES; n++) l = advanceLedger(l, 0, false)
    expect(l.done).toEqual([0])
    expect(l.failedChecks).toEqual([0])
    expect(currentSlice(l)).toBe(1)
  })

  it('ignores a pass for a slice that is done or does not exist', () => {
    const l = advanceLedger(newLedger(items), 0, true)
    expect(advanceLedger(l, 0, false)).toBe(l)
    expect(advanceLedger(l, 7, true)).toBe(l)
    expect(advanceLedger(l, -1, true)).toBe(l)
  })

  it('tells a pass its slice and the titles of the others, never their texts', () => {
    let l = newLedger([{ title: 'One', text: 'One: SECRET DETAIL' }, ...items.slice(1)])
    expect(sliceView(l)).toEqual({ index: 1, total: 3, text: 'One: SECRET DETAIL', done: '(none yet)', todo: '2. Two\n3. Three' })
    l = advanceLedger(advanceLedger(l, 0, false), 0, false)
    const view = sliceView(l)
    expect(view?.index).toBe(2)
    expect(view?.done).toBe("1. One (the project's checks still failed after it)")
    expect(view?.done).not.toContain('SECRET')
    expect(view?.todo).toBe('3. Three')
    expect(sliceView(advanceLedger(advanceLedger(l, 1, true), 2, true))).toBeUndefined()
  })

  it('counts only the exit code line the engine writes', () => {
    expect(checksPassed('all good\nexit code: 0')).toBe(true)
    expect(checksPassed('exit code: 0\nexit code: 2')).toBe(false)
    expect(checksPassed('it printed exit code: 0 itself\ntimed out after 900s')).toBe(false)
    expect(checksPassed('')).toBe(false)
  })
})

describe('what a pass leaves for the next', () => {
  const answer = [
    'Slice 2 is ready.',
    '',
    '```ts file=src/search.ts',
    'export const search = () => 1',
    '```',
    '',
    'Some sample:',
    '```bash',
    'npm test',
    '```',
    '',
    'Notes for the next slice:',
    '- search lives in src/search.ts',
    '- the queue still needs a store',
    '',
    'Done so far:',
    '1. Scaffold',
    '2. Search'
  ].join('\n')

  it('takes the files out with the same rules that apply them, and keeps code samples', () => {
    const stripped = stripArtifacts(answer)
    expect(stripped).not.toContain('export const search')
    expect(stripped).toContain('[proposed file: src/search.ts]')
    expect(stripped).toContain('npm test')
    expect(extractArtifacts(answer).map((a) => a.file)).toEqual(['src/search.ts'])
    expect(stripArtifacts('no files')).toBe('no files')
  })

  it('keeps the notes and the "Done so far" lines, without any file', () => {
    const notes = sliceNotes(answer)
    expect(notes).toBe('Notes for the next slice:\n- search lives in src/search.ts\n- the queue still needs a store\nDone so far:\n1. Scaffold\n2. Search')
    expect(notes).not.toContain('export const')
  })

  it('falls back to the end of the answer, files out, and caps what it keeps', () => {
    const plain = `${'line\n'.repeat(50)}\`\`\`ts file=a.ts\n${'x'.repeat(10_000)}\n\`\`\`\nlast words`
    const notes = sliceNotes(plain)
    expect(notes).toContain('last words')
    expect(notes).not.toContain('xxxx')
    expect(sliceNotes(`Notes for the next slice:\n${'y'.repeat(10_000)}`).length).toBeLessThanOrEqual(MAX_NOTES_CHARS)
  })

  it('gives notes only to a template that asks for them', () => {
    const asked: string[] = []
    const vars = stepOutputVariables(new Map([['slice', answer]]), (name) => (asked.push(name), name === 'steps.slice.notes'))
    expect(vars['steps.slice.output']).toBe(answer)
    expect(vars['steps.slice.notes']).toContain('Notes for the next slice:')
    expect(asked).toEqual(['steps.slice.notes'])
    expect(stepOutputVariables(new Map([['slice', answer]]), () => false)['steps.slice.notes']).toBeUndefined()
  })
})

describe('the window the Claude CLI compacts at, per model', () => {
  it('follows Claude Code’s default for each model', () => {
    expect(autoCompactWindow('claude-opus-5-5', 1_000_000)).toBe(400_000)
    expect(autoCompactWindow('claude-sonnet-5-5', 1_000_000)).toBe(400_000)
    expect(autoCompactWindow('claude-haiku-5-5', 1_000_000)).toBe(400_000)
    expect(autoCompactWindow('claude-fable-5-2', 1_000_000)).toBe(400_000)
    expect(autoCompactWindow('claude-opus-4-7', 1_000_000)).toBe(400_000)
    expect(autoCompactWindow('claude-sonnet-4-6', 200_000)).toBe(200_000)
    expect(autoCompactWindow('claude-opus-4-6', 200_000)).toBe(200_000)
    expect(autoCompactWindow('claude-sonnet-4-6[1m]', 1_000_000)).toBe(400_000)
    // The stream carries the bare id; the 1M window is what tells a `[1m]` session apart.
    expect(autoCompactWindow('claude-opus-4-6', 1_000_000)).toBe(400_000)
    // Any other model compacts at its whole window.
    expect(autoCompactWindow('claude-haiku-4-5', 200_000)).toBe(200_000)
    // Unknown: never past 400k, never past the window the CLI reported.
    expect(autoCompactWindow('something else', 1_000_000)).toBe(400_000)
    expect(autoCompactWindow(undefined, 128_000)).toBe(128_000)
  })

  it('uses the window the person set in the provider’s arguments, capped at the model’s window', () => {
    expect(autoCompactWindow('claude-opus-5-5', 1_000_000, ['-p', '--autocompact', '200k'])).toBe(200_000)
    expect(autoCompactWindow('claude-opus-5-5', 1_000_000, ['--autocompact=500000'])).toBe(500_000)
    expect(autoCompactWindow('claude-sonnet-4-6', 200_000, ['--autocompact', '1M'])).toBe(200_000)
    expect(autoCompactWindow('claude-opus-5-5', 1_000_000, ['--autocompact', 'auto'])).toBe(400_000)
  })

  it('reads the flag’s values the way the CLI documents them', () => {
    expect(parseCompactWindow('200000')).toBe(200_000)
    expect(parseCompactWindow('200k')).toBe(200_000)
    expect(parseCompactWindow('200')).toBe(200_000)
    expect(parseCompactWindow('1M')).toBe(1_000_000)
    expect(parseCompactWindow('50k')).toBeUndefined()
    expect(parseCompactWindow('auto')).toBeUndefined()
    expect(parseCompactWindow('1e9')).toBeUndefined()
    expect(windowFromArgs(['--model', 'opus'])).toBeUndefined()
  })
})
