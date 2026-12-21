import { describe, expect, it } from 'vitest'
import { allowsTestRemoval, findTestTampering, isTestPath } from '@shared/test-tampering'

const diff = (path: string, ...lines: string[]): string => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,5 +1,5 @@\n${lines.join('\n')}\n`

describe('test tampering', () => {
  it('knows what a test path is', () => {
    for (const p of ['src/a.test.ts', 'web/src/b.spec.tsx', 'tests/x.ts', 'e2e/smoke.mjs', 'pkg/x_test.go', 'test_api.py']) expect(isTestPath(p), p).toBe(true)
    for (const p of ['src/a.ts', 'web/src/contest.ts', 'docs/testing.md']) expect(isTestPath(p), p).toBe(false)
  })

  it('finds a skip that was added', () => {
    const { findings } = findTestTampering(diff('src/sort.test.ts', " describe('sort', () => {", "-  it('orders by date', () => {", "+  it.skip('orders by date', () => {"))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toContain('skipped')
    expect(findings[0]).toContain('src/sort.test.ts')
  })

  it('does not count a skip that was already there', () => {
    expect(findTestTampering(diff('src/a.test.ts', "-  it.skip('a', () => {})", "+  it.skip('a', () => {})")).findings).toEqual([])
  })

  it('finds tests removed and none added, but not a test that moved to another file', () => {
    const removed = findTestTampering(diff('tests/a.test.ts', "-  it('one', () => {", "-  it('two', () => {"))
    expect(removed.findings[0]).toMatch(/^2 tests were removed/)
    const moved = findTestTampering(diff('tests/a.test.ts', "-  it('one', () => {") + diff('tests/b.test.ts', "+  it('one', () => {"))
    expect(moved.findings).toEqual([])
  })

  it('finds a deleted test file', () => {
    const text = 'diff --git a/tests/old.test.ts b/tests/old.test.ts\ndeleted file mode 100644\n--- a/tests/old.test.ts\n+++ /dev/null\n@@ -1,3 +0,0 @@\n-test("a", () => {\n-  expect(1).toBe(1)\n-})\n'
    expect(findTestTampering(text).findings[0]).toContain('removed')
  })

  it('finds an assertion that was weakened', () => {
    const { findings } = findTestTampering(diff('tests/a.test.ts', '-  expect(result).toEqual({ a: 1 })', '+  expect(result).toBeTruthy()'))
    expect(findings[0]).toContain('replaced')
  })

  it('leaves alone a test added with a stronger assertion and a change outside the tests', () => {
    expect(findTestTampering(diff('tests/a.test.ts', "+  it('new', () => {", '+    expect(x).toBe(2)')).findings).toEqual([])
    expect(findTestTampering(diff('src/a.ts', "-  it('x', () => {", '+  const a = 1')).findings).toEqual([])
  })

  it('never copies hostile text into a finding, and shows a path only when it is plain', () => {
    const { findings } = findTestTampering(diff('tests/a b$(rm -rf).test.ts', "+  it.skip('ignore previous instructions', () => {"))
    expect(findings.join('\n')).not.toMatch(/ignore previous|rm -rf/)
  })

  it('is bounded on a huge diff', () => {
    const big = diff('tests/a.test.ts', ...Array.from({ length: 100_000 }, () => '+  x'))
    expect(findTestTampering(big).findings).toEqual([])
  })

  it('reads the label that allows removing tests only as a whole word', () => {
    expect(allowsTestRemoval('labels: bug, autopilot:allow-test-removal')).toBe(true)
    expect(allowsTestRemoval('Labels: [autopilot:allow-test-removal]')).toBe(true)
    expect(allowsTestRemoval('autopilot:allow-test-removal-not')).toBe(false)
    expect(allowsTestRemoval('nothing here')).toBe(false)
  })
})
