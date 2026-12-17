import { describe, expect, it } from 'vitest'
import { FILES_LEFT_OUT_NOTE, filesForAgent } from '../src/shared/agent-context'

const block = [
  'Project tree (app):',
  'app/',
  '  AGENTS.md',
  '  src/',
  '',
  '### File: AGENTS.md',
  '```md',
  'Run npm test.',
  '```',
  '',
  '### File: src/a.ts',
  '````ts',
  'const s = "```"',
  '### File: fake.ts',
  '````',
  '',
  '### File: docs/CLAUDE.md',
  '```md',
  'nested instructions',
  '```',
  ''
].join('\n')

describe('the project block for a CLI that edits in place (ADR-0140)', () => {
  it('keeps the tree and the root instruction files, and leaves the rest out with a note', () => {
    const out = filesForAgent(block)
    expect(out).toContain('Project tree (app):')
    expect(out).toContain('### File: AGENTS.md\n```md\nRun npm test.\n```')
    expect(out).not.toContain('src/a.ts\n')
    expect(out).not.toContain('const s')
    expect(out).not.toContain('fake.ts')
    expect(out).not.toContain('nested instructions')
    expect(out.trimEnd().endsWith(FILES_LEFT_OUT_NOTE)).toBe(true)
  })
  it('returns a block it cannot read, or one with nothing to leave out, unchanged', () => {
    expect(filesForAgent('### File: a.ts\n```ts\nnever closed')).toBe('### File: a.ts\n```ts\nnever closed')
    const only = 'Project tree (app):\napp/\n\n### File: CLAUDE.md\n```md\nx\n```\n'
    expect(filesForAgent(only)).toBe(only)
    expect(filesForAgent('')).toBe('')
  })
})
