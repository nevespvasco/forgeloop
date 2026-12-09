import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { commandOutputForPrompt, PROMPT_OUTPUT_CHARS } from '../src/core/prompt-output'

const fixture = (name: string): string => readFileSync(join(__dirname, 'fixtures/runner-output', name), 'utf8')
// eslint-disable-next-line no-control-regex
const plain = (s: string): string => s.replace(/\u001b\[[0-9;]*m/g, '')

describe('commandOutputForPrompt', () => {
  it('returns short output byte for byte', () => {
    const text = 'ok\nexit code: 0'
    expect(commandOutputForPrompt(text)).toBe(text)
    expect(commandOutputForPrompt('x'.repeat(PROMPT_OUTPUT_CHARS))).toBe('x'.repeat(PROMPT_OUTPUT_CHARS))
    const cargo = fixture('cargo-test.txt')
    expect(cargo.length).toBeLessThan(PROMPT_OUTPUT_CHARS)
    expect(commandOutputForPrompt(cargo)).toBe(cargo)
  })

  // Real output of real runners (generated in this repository's own environment): hundreds of passing lines and a few failures.
  describe('with real runner output', () => {
    it('vitest (verbose, with colours): keeps the failing test, its assertion, the diff and the totals', () => {
      const raw = fixture('vitest-verbose.txt')
      expect(raw.length).toBeGreaterThan(60_000)
      const out = plain(commandOutputForPrompt(raw))
      expect(out.length).toBeLessThanOrEqual(PROMPT_OUTPUT_CHARS + 400)
      expect(out).toContain('group 20 > case 4 breaks')
      expect(out).toContain('expected { a: 1, b: [ 1, 2, 3 ] } to deeply equal { a: 1, b: [ 1, 2, 4 ] }')
      expect(out).toContain('a.test.mjs:287:55') // where it failed
      expect(out).toMatch(/1 failed.*1079 passed/)
      expect(out).toMatch(/lines? omitted/)
      expect(out).not.toContain('\u001b') // colours are dropped, they cost tokens and carry nothing
    })

    it('node:test (spec reporter): keeps both failures, their messages and the summary', () => {
      const raw = fixture('node-test-spec.txt')
      expect(raw.length).toBeGreaterThan(PROMPT_OUTPUT_CHARS)
      const out = commandOutputForPrompt(raw)
      expect(out).toContain('case 5 breaks')
      expect(out).toContain('sum is wrong')
      expect(out).toContain('last group fails too')
      expect(out).toMatch(/fail \d+/)
    })

    it('python unittest -v: keeps both tracebacks, the assertion text and the final verdict', () => {
      const raw = fixture('python-unittest-v2.txt')
      expect(raw.length).toBeGreaterThan(PROMPT_OUTPUT_CHARS)
      const out = commandOutputForPrompt(raw)
      expect(out).toContain('FAIL: test_3')
      expect(out).toContain('ERROR: test_14')
      expect(out).toContain('ValueError: boom in last')
      expect(out).toContain('AssertionError')
      expect(out).toMatch(/FAILED \(failures=1, errors=1\)/)
    })
  })

  // Written by hand in the shape of these runners' output (they are not installed here). The point is where the failure sits.
  describe('with failures far from the end', () => {
    const passes = (n: number, make: (i: number) => string): string[] => Array.from({ length: n }, (_, i) => make(i))

    it('go test -v: a failure in the middle, followed by thousands of passing lines', () => {
      const lines = [
        '=== RUN   TestAlpha', '--- PASS: TestAlpha (0.00s)',
        ...passes(400, (i) => `--- PASS: TestMany${i} (0.00s)`),
        '--- FAIL: TestPayment (0.01s)', '    payment_test.go:42: got 90, want 100', '    payment_test.go:43: currency mismatch',
        ...passes(1500, (i) => `--- PASS: TestAfter${i} (0.00s)`),
        'FAIL', 'FAIL\texample.com/pay\t0.512s', 'exit code: 1'
      ]
      const out = commandOutputForPrompt(lines.join('\n'))
      expect(out).toContain('--- FAIL: TestPayment')
      expect(out).toContain('payment_test.go:42: got 90, want 100')
      expect(out).toContain('payment_test.go:43: currency mismatch')
      expect(out.endsWith('exit code: 1')).toBe(true)
      expect(out.length).toBeLessThan(PROMPT_OUTPUT_CHARS + 400)
    })

    it('pytest: keeps the E lines and the short summary, drops the dots', () => {
      const lines = [
        '============ test session starts ============', 'collected 900 items', '',
        ...passes(300, (i) => `tests/test_mod${i}.py ...............                [ ${Math.floor(i / 3)}%]`),
        '=========== FAILURES ===========', '___________ test_refund ___________', '',
        '    def test_refund():', '>       assert refund(10) == 11', 'E       assert 10 == 11', 'E        +  where 10 = refund(10)', '',
        'tests/test_pay.py:17: AssertionError',
        ...passes(900, (i) => `tests/test_x${i}.py ....................                [100%]`),
        '=========== short test summary info ===========', 'FAILED tests/test_pay.py::test_refund - assert 10 == 11',
        '=========== 1 failed, 899 passed in 12.3s ===========', 'exit code: 1'
      ]
      const out = commandOutputForPrompt(lines.join('\n'))
      for (const needle of ['E       assert 10 == 11', 'tests/test_pay.py:17: AssertionError', 'FAILED tests/test_pay.py::test_refund', '1 failed, 899 passed', 'exit code: 1'])
        expect(out).toContain(needle)
    })
  })

  it('keeps the first lines and the exit line, and says what it cut', () => {
    const lines = ['$ npm test', 'starting', ...Array.from({ length: 5000 }, (_, i) => `line ${i} with some filler text to take room`), 'exit code: 2']
    const out = commandOutputForPrompt(lines.join('\n'))
    expect(out.startsWith('$ npm test\nstarting')).toBe(true)
    expect(out.endsWith('exit code: 2')).toBe(true)
    expect(out).toMatch(/… \d+ lines omitted …/)
  })

  it('does not spend the budget on the same error repeated thousands of times', () => {
    const noise = Array.from({ length: 3000 }, (_, i) => `warning: retry ${i} failed to connect to host`)
    const lines = [...noise.slice(0, 1500), 'TypeError: cannot read properties of undefined (reading "id")', '    at handler (src/api.ts:88:14)', ...noise.slice(1500), 'exit code: 1']
    const out = commandOutputForPrompt(lines.join('\n'))
    expect(out).toContain('TypeError: cannot read properties of undefined')
    expect(out).toContain('src/api.ts:88:14')
    expect(out.length).toBeLessThan(PROMPT_OUTPUT_CHARS + 400)
  })

  it('shortens one huge line instead of sending all of it', () => {
    const out = commandOutputForPrompt(`start\n${'a'.repeat(200_000)}\nexit code: 1`)
    expect(out.length).toBeLessThan(PROMPT_OUTPUT_CHARS)
    expect(out.endsWith('exit code: 1')).toBe(true)
  })
})
