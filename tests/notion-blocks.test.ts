import { describe, expect, it } from 'vitest'
import { NOTION_TEXT_LIMIT, blocksToMarkdown, markdownToNotionBlocks, notionLanguage, richText } from '../src/core/integrations/notion-blocks'

const types = (md: string) => markdownToNotionBlocks(md).blocks.map((b) => b.type)

describe('markdownToNotionBlocks', () => {
  it('maps headings, lists, quotes, dividers and paragraphs', () => {
    const md = ['# One', '## Two', '#### Deep', '', 'first line', 'second line', '', '- a', '* b', '1. c', '2) d', '- [ ] todo', '- [x] done', '> quoted', '> still', '', '---'].join('\n')
    expect(types(md)).toEqual([
      'heading_1', 'heading_2', 'heading_3', 'paragraph', 'bulleted_list_item', 'bulleted_list_item', 'numbered_list_item', 'numbered_list_item', 'to_do', 'to_do', 'quote', 'divider'
    ])
    const blocks = markdownToNotionBlocks(md).blocks
    expect((blocks[3] as unknown as { paragraph: { rich_text: { text: { content: string } }[] } }).paragraph.rich_text[0]?.text.content).toBe('first line\nsecond line')
    expect((blocks[9] as unknown as { to_do: { checked: boolean } }).to_do.checked).toBe(true)
  })

  it('keeps fenced code intact and maps the language, ignoring a file= hint', () => {
    const { blocks } = markdownToNotionBlocks('```ts file=src/x.ts\nconst a = 1\n\n# not a heading\n```\n\nafter')
    expect(blocks.map((b) => b.type)).toEqual(['code', 'paragraph'])
    const code = (blocks[0] as unknown as { code: { language: string; rich_text: { text: { content: string } }[] } }).code
    expect(code.language).toBe('typescript')
    expect(code.rich_text[0]?.text.content).toBe('const a = 1\n\n# not a heading')
    expect(notionLanguage('weirdlang')).toBe('plain text')
    expect(notionLanguage('')).toBe('plain text')
    expect(notionLanguage('SH')).toBe('shell')
  })

  it('splits text longer than 2000 characters into several rich-text elements', () => {
    const parts = richText('x'.repeat(NOTION_TEXT_LIMIT * 2 + 5))
    expect(parts.map((p) => p.text.content.length)).toEqual([2000, 2000, 5])
    expect(richText('')).toEqual([])
  })

  it('treats an unclosed fence as code to the end and never throws on odd input', () => {
    expect(types('```py\nprint(1)')).toEqual(['code'])
    expect(() => markdownToNotionBlocks('\u0000\r\n- \n> \n#\n```')).not.toThrow()
  })

  it('caps the block count and says so', () => {
    const md = Array.from({ length: 30 }, (_, i) => `- item ${i}`).join('\n')
    const capped = markdownToNotionBlocks(md, 10)
    expect(capped.blocks).toHaveLength(10)
    expect(capped.truncated).toBe(true)
    expect(markdownToNotionBlocks(md, 100).truncated).toBe(false)
  })
})

describe('blocksToMarkdown', () => {
  const rt = (text: string) => ({ rich_text: [{ plain_text: text }] })

  it('flattens the common block types, numbering lists and indenting children', () => {
    const md = blocksToMarkdown([
      { type: 'heading_2', heading_2: rt('Problem') },
      { type: 'paragraph', paragraph: rt('Users are logged out.') },
      { type: 'numbered_list_item', numbered_list_item: rt('first') },
      { type: 'numbered_list_item', numbered_list_item: rt('second'), children: [{ type: 'bulleted_list_item', bulleted_list_item: rt('nested') }] },
      { type: 'to_do', to_do: { ...rt('ship it'), checked: true } },
      { type: 'code', code: { ...rt('npm test'), language: 'shell' } },
      { type: 'quote', quote: rt('someone said') },
      { type: 'divider', divider: {} },
      { type: 'bookmark', bookmark: { url: 'https://example.com' } },
      { type: 'child_page', child_page: { title: 'Sub page' } },
      { type: 'unsupported_thing', unsupported_thing: {} }
    ])
    expect(md).toBe(
      ['## Problem', 'Users are logged out.', '', '1. first', '2. second', '  - nested', '- [x] ship it', '```shell', 'npm test', '```', '', '> someone said', '', '---', 'https://example.com', '[Page: Sub page]'].join('\n')
    )
  })

  it('survives hostile or malformed blocks', () => {
    expect(() => blocksToMarkdown([null, 5, 'x', {}, { type: 'paragraph' }, { type: 'paragraph', paragraph: { rich_text: 'nope' } }, { type: 'code', code: null }] as unknown[])).not.toThrow()
  })

  it('reads table rows as pipes', () => {
    expect(blocksToMarkdown([{ type: 'table', children: [{ type: 'table_row', table_row: { cells: [[{ plain_text: 'a' }], [{ plain_text: 'b' }]] } }] }])).toBe('| a | b |')
  })
})
