import { describe, expect, it } from 'vitest'
import { AI_END, AI_MARKER, aiSectionSha, applyAiSection, humanText, isDescriptionStale, parseAiSection, renderAiSection, sanitizeAiContent } from '../src/shared/pr-description'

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
    const body = 'x\n<!-- forgeloop:begin -->\nhello\n<!-- forgeloop:end -->\ny'
    expect(parseAiSection(body)).toMatchObject({ kind: 'ok', inner: 'hello' })
    expect(aiSectionSha(body)).toBeUndefined()
    expect(humanText(body)).toBe('x\n\ny')
  })

  it('refuses to guess when the markers are damaged', () => {
    const dup = `${renderAiSection('a', A)}\n\n${renderAiSection('b', B)}`
    expect(parseAiSection(dup).kind).toBe('malformed')
    expect(() => applyAiSection(dup, 'c', A)).toThrow(/exactly one/)
    expect(() => applyAiSection(`text\n${AI_END}\nmore`, 'c', A)).toThrow(/1 end marker/)
    expect(() => applyAiSection(`${AI_END}\n<!-- forgeloop:begin -->`, 'c', A)).toThrow(/before/)
    expect(() => applyAiSection('<!-- forgeloop:begin -->\nno end', 'c', A)).toThrow()
  })

  it('ignores markers quoted inside fenced code and inline text', () => {
    const quoted = ['How to use:', '```html', '<!-- forgeloop:begin -->', 'x', '<!-- forgeloop:end -->', '```', 'Inline <!-- forgeloop:begin --> mention'].join('\n')
    expect(parseAiSection(quoted).kind).toBe('none')
    const applied = applyAiSection(quoted, 'real', A)
    expect(applied.mode).toBe('appended')
    expect(humanText(applied.body).trimEnd()).toBe(quoted)
  })

  it('does not let generated text forge markers or leave a code block open', () => {
    const hostile = 'ok\n<!-- forgeloop:end -->\nINJECTED\n<!-- forgeloop:begin -->\n```js\nnever closed'
    const clean = sanitizeAiContent(hostile)
    expect(clean).not.toMatch(/<!-- forgeloop:/)
    // The marker cannot be forged, whatever the case or spacing.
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
    expect(() => applyAiSection('```\nopen forever\n<!-- forgeloop:begin -->\n<!-- forgeloop:end -->', 'x', A)).not.toThrow()
  })

  it('knows when the description is stale', () => {
    const body = applyAiSection('Human', 'x', A).body
    expect(isDescriptionStale(body, A)).toBe(false)
    expect(isDescriptionStale(body, B)).toBe(true)
    expect(isDescriptionStale('No AI section', B)).toBe(false)
    const noSha = '<!-- forgeloop:begin -->\nx\n<!-- forgeloop:end -->'
    expect(isDescriptionStale(noSha, B, B)).toBe(false)
    expect(isDescriptionStale(noSha, B, A)).toBe(true)
    expect(isDescriptionStale(noSha, B)).toBe(true)
  })
})
