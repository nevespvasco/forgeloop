import { describe, expect, it } from 'vitest'
import { TEST_MAP_CHARS, buildTestMap } from '../src/shared/test-map'

describe('which tests import which files', () => {
  it('follows relative imports of every form, from the folder of the test', () => {
    const map = buildTestMap([
      { path: 'tests/a.test.ts', content: "import { x } from '../src/core/x'\nconst y = require('./helpers.js')\nimport 'node:fs'\nimport z from 'zod'" },
      { path: 'src/web/b.spec.tsx', content: "const m = await import('../core/x.ts')" }
    ])
    expect(map).toBe('src/core/x: src/web/b.spec.tsx, tests/a.test.ts\ntests/helpers: tests/a.test.ts')
  })

  it('keeps only plain paths inside the project, and stops at its size', () => {
    expect(buildTestMap([{ path: 'a.test.ts', content: "import '../outside'\nimport './{{input}}'\nimport './two words'\nimport './.hidden/x'\nimport './a/-flag'" }])).toBe('')
    expect(buildTestMap([{ path: 'bad {{x}}.test.ts', content: "import './a'" }])).toBe('')
    const many = Array.from({ length: 800 }, (_, i) => `import './module-number-${i}'`).join('\n')
    expect(buildTestMap([{ path: 'a.test.ts', content: many }]).length).toBeLessThanOrEqual(TEST_MAP_CHARS)
  })
})
