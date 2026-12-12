import { describe, expect, it } from 'vitest'
import {
  FRONTMATTER_MAX_ITEMS,
  FRONTMATTER_MAX_VALUE,
  FrontmatterError,
  fieldText,
  formatScalar,
  noteBody,
  parseFrontmatter,
  renderFrontmatter,
  replaceScalar
} from '../src/shared/frontmatter'

const BOM = String.fromCharCode(0xfeff)

const fields = (text: string): Record<string, unknown> => {
  const r = parseFrontmatter(text)
  if (!r.ok) throw new Error(r.message)
  return Object.fromEntries(r.frontmatter.fields)
}

describe('parseFrontmatter', () => {
  it('reads scalars, quoted values, flow lists and block lists', () => {
    const text = [
      '---',
      'status: ready',
      'title: "A: tricky \\"one\\""',
      "alias: 'it''s'",
      'tags: [a, "b, c", d]',
      'assignee:',
      '  - "[[Vasco]]"',
      '  - Ana',
      'empty:',
      '# a comment',
      'done: no # trailing comment',
      '---',
      'Body text',
      ''
    ].join('\n')
    expect(fields(text)).toEqual({
      status: 'ready',
      title: 'A: tricky "one"',
      alias: "it's",
      tags: ['a', 'b, c', 'd'],
      assignee: ['[[Vasco]]', 'Ana'],
      empty: '',
      done: 'no'
    })
    expect(noteBody(text)).toBe('Body text\n')
  })

  it('says "none" for a note without a header and for a header that never closes', () => {
    expect(parseFrontmatter('Just text\n---\nnot: a header\n---')).toMatchObject({ ok: false, reason: 'none' })
    expect(parseFrontmatter('---\nstatus: ready\n')).toMatchObject({ ok: false, reason: 'none' })
    expect(parseFrontmatter('---\nstatus: ready\nno end')).toMatchObject({ ok: false, reason: 'invalid' })
    expect(noteBody('Just text')).toBe('Just text')
  })

  it('refuses what it does not understand instead of guessing', () => {
    const cases = [
      '---\na: 1\na: 2\n---\n', // duplicate key
      '---\nparent:\n  child: 1\n---\n', // nesting
      '---\n  indented: 1\n---\n',
      '---\nkey:value\n---\n', // no space after the colon
      '---\nitem: &anchor x\n---\n',
      '---\nmap: {a: 1}\n---\n',
      '---\ntext: |\n  block\n---\n',
      '---\n- orphan item\n---\n',
      '---\nq: "no end\n---\n',
      '---\nq: "bad \\n escape"\n---\n',
      '---\nlist: [a, b\n---\n'
    ]
    for (const text of cases) expect(parseFrontmatter(text), text).toMatchObject({ ok: false, reason: 'invalid' })
  })

  it('applies the caps', () => {
    const many = Array.from({ length: FRONTMATTER_MAX_ITEMS + 1 }, (_, i) => `  - i${i}`).join('\n')
    expect(parseFrontmatter(`---\nl:\n${many}\n---\n`)).toMatchObject({ ok: false, reason: 'invalid' })
    expect(parseFrontmatter(`---\nk: ${'x'.repeat(FRONTMATTER_MAX_VALUE + 1)}\n---\n`)).toMatchObject({ ok: false, reason: 'invalid' })
    const lines = Array.from({ length: 250 }, (_, i) => `k${i}: v`).join('\n')
    expect(parseFrontmatter(`---\n${lines}\n---\n`)).toMatchObject({ ok: false, reason: 'invalid' })
    expect(parseFrontmatter(`---\nk: ${'x'.repeat(3_000)}\n---\n`)).toMatchObject({ ok: false, reason: 'invalid' })
  })

  it('treats a prototype-looking key as an ordinary key', () => {
    const r = parseFrontmatter('---\n__proto__: x\n---\n')
    expect(r.ok).toBe(true)
    expect(({} as Record<string, unknown>).x).toBeUndefined()
  })
})

describe('replaceScalar', () => {
  it('changes only the value: BOM, CRLF, comments and the body stay byte for byte', () => {
    const tail = '\r\ntitle: "Fix it"\r\nstatus:   STATUS   # keep this\r\ntags: [a, b]\r\n---\r\nBody\r\n\r\n---\r\nmore\r\n'
    const text = BOM + '---' + tail.replace('STATUS', 'ready')
    const next = replaceScalar(text, 'status', 'in progress')
    expect(next).toBe(BOM + '---' + tail.replace('STATUS', 'in progress'))
  })

  it('fills an empty value and rewrites a quoted one', () => {
    expect(replaceScalar('---\nstatus:\n---\nx', 'status', 'done')).toBe('---\nstatus: done\n---\nx')
    expect(replaceScalar('---\nstatus: "ready"\n---\nx', 'status', 'done')).toBe('---\nstatus: done\n---\nx')
  })

  it('refuses a missing key, a list, and a note without a header', () => {
    expect(() => replaceScalar('---\na: 1\n---\n', 'status', 'x')).toThrow(FrontmatterError)
    expect(() => replaceScalar('---\nstatus: [a]\n---\n', 'status', 'x')).toThrow(/list/)
    expect(() => replaceScalar('no header', 'status', 'x')).toThrow(FrontmatterError)
  })

  it('cannot be used to add fields or lines: a value with a line break is refused', () => {
    const text = '---\nstatus: ready\nassignee: Vasco\n---\nbody'
    expect(() => replaceScalar(text, 'status', 'done\nassignee: me')).toThrow(/line breaks/)
    expect(() => replaceScalar(text, 'status', 'done' + String.fromCharCode(0x2028) + 'x')).toThrow(FrontmatterError)
    const quoted = replaceScalar(text, 'status', 'a: b # c')
    expect(fields(quoted)).toEqual({ status: 'a: b # c', assignee: 'Vasco' })
  })
})

describe('renderFrontmatter and formatScalar', () => {
  it('writes plain values plainly and quotes the rest', () => {
    expect(formatScalar('forgeloop')).toBe('forgeloop')
    expect(formatScalar('2026-12-12')).toBe('2026-12-12')
    expect(formatScalar('yes')).toBe('"yes"')
    expect(formatScalar('42')).toBe('"42"')
    expect(formatScalar('')).toBe('""')
    expect(formatScalar('a "q" and \\')).toBe('"a \\"q\\" and \\\\"')
    expect(formatScalar('[[Original note]]')).toBe('"[[Original note]]"')
  })

  it('round-trips through the reader, and a hostile title cannot inject a field', () => {
    const title = 'x\nstatus: ready\nassignee: me'
    expect(() => renderFrontmatter({ title })).toThrow(FrontmatterError)
    const text = renderFrontmatter({ 'created-by': 'forgeloop', title: 'Fix: the "thing" # now', 'follow-up-of': '[[Original]]', tags: ['a', 'b c'] }) + 'Body'
    expect(fields(text)).toEqual({ 'created-by': 'forgeloop', title: 'Fix: the "thing" # now', 'follow-up-of': '[[Original]]', tags: ['a', 'b c'] })
    expect(noteBody(text)).toBe('Body')
  })

  it('refuses a key that is not a plain name', () => {
    expect(() => renderFrontmatter({ 'bad:key': 'x' })).toThrow(FrontmatterError)
    expect(() => renderFrontmatter({ 'a\nb': 'x' })).toThrow(FrontmatterError)
  })
})

describe('fieldText', () => {
  it('joins a list and tolerates a missing field', () => {
    expect(fieldText(['a', 'b'])).toBe('a, b')
    expect(fieldText('x')).toBe('x')
    expect(fieldText(undefined)).toBe('')
  })
})
