import { describe, expect, it } from 'vitest'
import { extractArtifacts } from '../src/shared/artifacts'
import { isSafeRelativePath } from '../src/shared/paths'
import { listVariables, renderTemplate } from '../src/shared/template'

describe('renderTemplate', () => {
  it('substitutes variables and reports missing ones', () => {
    const r = renderTemplate('Do {{input}} using {{ steps.plan.output }} and {{nope}}', { input: 'X', 'steps.plan.output': 'P' })
    expect(r.text).toBe('Do X using P and ')
    expect(r.missing).toEqual(['nope'])
  })

  it('never re-expands injected content', () => {
    const r = renderTemplate('{{files}} / {{input}}', { files: 'secret {{input}}', input: 'real' })
    expect(r.text).toBe('secret {{input}} / real')
  })

  it('lists variables once, in order', () => {
    expect(listVariables('{{b}} {{a}} {{b}}')).toEqual(['b', 'a'])
  })
})

describe('isSafeRelativePath', () => {
  it.each(['src/a.ts', 'a.txt', 'deep/er/x.md'])('accepts %s', (p) => expect(isSafeRelativePath(p)).toBe(true))
  it.each(['/etc/passwd', '../x', 'a/../../x', 'a//b', '~/x', 'C:/x', 'a\\b', '', 'a/./b', 'x\0y'])('rejects %j', (p) =>
    expect(isSafeRelativePath(p)).toBe(false)
  )
})

describe('extractArtifacts', () => {
  it('reads file= info strings, bare paths and marker comments', () => {
    const md = [
      'Intro',
      '```ts file=src/a.ts',
      'export const a = 1',
      '```',
      '```python lib/b.py',
      'print("b")',
      '```',
      '```js',
      '// file: c.js',
      'console.log(1)',
      '```',
      '```bash',
      'echo not a file',
      '```'
    ].join('\n')
    const found = extractArtifacts(md)
    expect(found.map((f) => f.file)).toEqual(['src/a.ts', 'lib/b.py', 'c.js'])
    expect(found[2]?.content).toBe('console.log(1)\n')
    expect(found[0]?.language).toBe('ts')
  })

  it('drops unsafe paths and keeps the last duplicate', () => {
    const md = ['```ts file=../evil.ts', 'x', '```', '```ts file=a.ts', '1', '```', '```ts file=a.ts', '2', '```'].join('\n')
    const found = extractArtifacts(md)
    expect(found).toHaveLength(1)
    expect(found[0]?.content).toBe('2\n')
  })

  it('keeps a whole file whose three-fence block holds fenced blocks of its own', () => {
    const md = ['```md file=docs/d.md', '# Design', '```ts', 'type A = 1', '```', '## 7. Tray', 'more', '```', '', '```verification', '{}', '```'].join('\n')
    const found = extractArtifacts(md)
    expect(found).toHaveLength(1)
    expect(found[0]?.content).toBe('# Design\n```ts\ntype A = 1\n```\n## 7. Tray\nmore\n')
    expect(found[0]?.incomplete).toBeUndefined()
  })

  it('marks a file whose block the answer never closed', () => {
    const [file] = extractArtifacts(['Done.', '```ts file=a.ts', 'export const a ='].join('\n'))
    expect(file).toMatchObject({ file: 'a.ts', incomplete: 'unclosed' })
  })

  it('handles longer outer fences containing inner fences', () => {
    const md = ['````md file=README.md', '```', 'inner', '```', '````'].join('\n')
    expect(extractArtifacts(md)[0]?.content).toBe('```\ninner\n```\n')
  })
})
