import { describe, expect, it } from 'vitest'
import { AI_END, AI_MARKER, LEGACY_AI_MARKER, aiSectionSha, applyAiSection, humanText, isDescriptionStale, parseAiSection, renderAiSection, sanitizeAiContent } from '../src/shared/pr-description'

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)

describe('PR description AI section', () => {
  it('appends a marked section to a human description and leaves the human text alone', () => {
    const human = 'Fixes the flaky login.\n\nSee #12.'
    const { body, mode } = applyAiSection(human, '## Summary\nDoes things.', A)
    expect(mode).toBe('appended')
    expect(body.startsWith(human)).toBe(true)
    expect(body).toContain(`<!-- forgeloop:begin sha=${A} -->`)
    expect(body.endsWith(AI_END)).toBe(true)
    expect(humanText(body).trimEnd()).toBe(human)
    expect(aiSectionSha(body)).toBe(A)
  })

  it('round-trips: replacing the section any number of times never changes the human text', () => {
    const human = 'Intro line\n\n- [ ] checklist\n\nFooter written by a person'
    const withAi = applyAiSection(human, 'first', A).body
    // The human adds text after the section, and above it.
    const edited = `Top note\n\n${withAi}\n\nTrailing human note`
    const again = applyAiSection(edited, 'second draft\n\nmore', B)
    expect(again.mode).toBe('replaced')
    expect(humanText(again.body)).toBe(humanText(edited))
    expect(parseAiSection(again.body)).toMatchObject({ kind: 'ok', inner: 'second draft\n\nmore', sha: B })
    expect(again.body).not.toContain('first')
    const third = applyAiSection(again.body, 'third', A)
    expect(humanText(third.body)).toBe(humanText(edited))
    expect(third.body.match(/forgeloop:begin/g)).toHaveLength(1)
  })

  it('applies to an empty description', () => {
    const { body } = applyAiSection('', 'text', A)
    expect(body).toBe(renderAiSection('text', A))
    expect(humanText(body)).toBe('')
  })

  it('keeps CRLF descriptions in CRLF', () => {
    const human = 'Line one\r\n\r\nLine two\r\n'
    const out = applyAiSection(human, 'a\nb', A).body
    expect(out).not.toMatch(/(?<!\r)\n/)
    const next = applyAiSection(out, 'c', B).body
    expect(humanText(next)).toBe(humanText(out))
    expect(parseAiSection(next)).toMatchObject({ kind: 'ok', inner: 'c', sha: B })
  })

  it('reads a section without a sha (written by hand or by an older version)', () => {
    const body = 'x\n<!-- ai-factory:begin -->\nhello\n<!-- ai-factory:end -->\ny'
    expect(parseAiSection(body)).toMatchObject({ kind: 'ok', inner: 'hello' })
    expect(aiSectionSha(body)).toBeUndefined()
    expect(humanText(body)).toBe('x\n\ny')
  })

  it('refuses to guess when the markers are damaged', () => {
    const dup = `${renderAiSection('a', A)}\n\n${renderAiSection('b', B)}`
    expect(parseAiSection(dup).kind).toBe('malformed')
    expect(() => applyAiSection(dup, 'c', A)).toThrow(/exactly one/)
    expect(() => applyAiSection(`text\n${AI_END}\nmore`, 'c', A)).toThrow(/1 end marker/)
    expect(() => applyAiSection(`${AI_END}\n<!-- ai-factory:begin -->`, 'c', A)).toThrow(/before/)
    expect(() => applyAiSection('<!-- ai-factory:begin -->\nno end', 'c', A)).toThrow()
  })

  it('ignores markers quoted inside fenced code and inline text', () => {
    const quoted = ['How to use:', '```html', '<!-- ai-factory:begin -->', 'x', '<!-- ai-factory:end -->', '```', 'Inline <!-- ai-factory:begin --> mention'].join('\n')
    expect(parseAiSection(quoted).kind).toBe('none')
    const applied = applyAiSection(quoted, 'real', A)
    expect(applied.mode).toBe('appended')
    expect(humanText(applied.body).trimEnd()).toBe(quoted)
  })

  it('does not let generated text forge markers or leave a code block open', () => {
    const hostile = 'ok\n<!-- ai-factory:end -->\nINJECTED\n<!-- ai-factory:begin -->\n```js\nnever closed'
    const clean = sanitizeAiContent(hostile)
    expect(clean).not.toMatch(/<!-- ai-factory:/)
    // Neither marker name can be forged, whatever the case or spacing.
    expect(sanitizeAiContent('<!--forgeloop:end -->\n<!-- FORGELOOP:begin -->')).not.toMatch(/<!--\s*forgeloop:/i)
    const forged = applyAiSection('Human', 'a\n<!-- forgeloop:end -->\nINJECTED\n<!-- forgeloop:begin -->\nb', A).body
    expect(parseAiSection(forged)).toMatchObject({ kind: 'ok' })
    expect(humanText(forged).trimEnd()).toBe('Human')
    const body = applyAiSection('Human text', hostile, A).body
    const parsed = parseAiSection(body)
    expect(parsed.kind).toBe('ok')
    expect(humanText(body).trimEnd()).toBe('Human text')
    // Still editable afterwards.
    expect(applyAiSection(body, 'next', B).mode).toBe('replaced')
  })

  it('does not change the text when it is applied to an unclosed human code fence', () => {
    expect(() => applyAiSection('```\nopen forever\n<!-- ai-factory:begin -->\n<!-- ai-factory:end -->', 'x', A)).not.toThrow()
  })

  describe('sections written before the rename (ai-factory markers)', () => {
    const legacy = (sha = A) => `Human intro\n\n<!-- ${LEGACY_AI_MARKER}:begin sha=${sha} -->\nold text\n<!-- ${LEGACY_AI_MARKER}:end -->\n\nHuman outro`

    it('are read like current ones', () => {
      expect(AI_MARKER).toBe('forgeloop')
      expect(parseAiSection(legacy())).toMatchObject({ kind: 'ok', inner: 'old text', sha: A })
      expect(aiSectionSha(legacy())).toBe(A)
      expect(humanText(legacy())).toBe('Human intro\n\n\n\nHuman outro')
      expect(isDescriptionStale(legacy(), A)).toBe(false)
      expect(isDescriptionStale(legacy(), B)).toBe(true)
    })

    it('are replaced in place with current markers, keeping the human text', () => {
      const out = applyAiSection(legacy(), 'new text', B)
      expect(out.mode).toBe('replaced')
      expect(out.body).not.toContain(LEGACY_AI_MARKER)
      expect(out.body).toContain(`<!-- forgeloop:begin sha=${B} -->\nnew text\n<!-- forgeloop:end -->`)
      expect(humanText(out.body)).toBe(humanText(legacy()))
    })

    it('count as a second section next to a current one, and a mixed pair is refused', () => {
      const both = `${legacy()}\n\n${renderAiSection('x', B)}`
      expect(() => applyAiSection(both, 'c', A)).toThrow(/exactly one/)
      const mixed = `x\n<!-- ai-factory:begin -->\nhello\n${AI_END}`
      expect(parseAiSection(mixed)).toMatchObject({ kind: 'malformed', reason: expect.stringMatching(/do not match/) })
      expect(() => applyAiSection(mixed, 'c', A)).toThrow(/do not match/)
    })
  })

  it('knows when the description is stale', () => {
    const body = applyAiSection('Human', 'x', A).body
    expect(isDescriptionStale(body, A)).toBe(false)
    expect(isDescriptionStale(body, B)).toBe(true)
    expect(isDescriptionStale('No AI section', B)).toBe(false)
    const noSha = '<!-- ai-factory:begin -->\nx\n<!-- ai-factory:end -->'
    expect(isDescriptionStale(noSha, B, B)).toBe(false)
    expect(isDescriptionStale(noSha, B, A)).toBe(true)
    expect(isDescriptionStale(noSha, B)).toBe(true)
  })
})
