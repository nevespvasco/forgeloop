import { describe, expect, it } from 'vitest'
import { allowsNoTests, layerFindings, layersWithoutTests } from '@shared/test-layers'

describe('layers without a test (ADR-0163)', () => {
  it('finds a front end that changed with only a root test added', () => {
    expect(layersWithoutTests(['src/server/a.ts', 'web/src/b.tsx', 'tests/a.test.ts'])).toEqual(['web'])
  })
  it('accepts a test in the same folder, and a root test for a back end', () => {
    expect(layersWithoutTests(['web/src/b.tsx', 'web/src/b.test.tsx'])).toEqual([])
    expect(layersWithoutTests(['src/a.ts', 'tests/a.test.ts'])).toEqual([])
  })
  it('asks for a test when code changed and none did', () => {
    expect(layerFindings(['src/a.ts'])[0]).toContain('`src/`')
  })
  it('does not ask for a test for styles, text, data, pictures or a file at the root', () => {
    expect(layersWithoutTests(['web/src/a.css', 'docs/x.md', 'web/data.json', 'web/a.png', 'vite.config.ts'])).toEqual([])
  })
  it('keeps hostile names out and is bounded', () => {
    expect(layersWithoutTests(['we b$(x)/a.ts'])).toEqual([])
    expect(layersWithoutTests(Array.from({ length: 20_000 }, (_, i) => `l${i}/a.ts`)).length).toBeLessThanOrEqual(5)
  })
  it('reads the label as a whole word', () => {
    expect(allowsNoTests('labels: autopilot:no-tests')).toBe(true)
    expect(allowsNoTests('autopilot:no-tests-x')).toBe(false)
  })
})
