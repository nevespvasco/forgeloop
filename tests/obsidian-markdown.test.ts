import { describe, expect, it } from 'vitest'
import { inertForObsidian } from '../src/shared/obsidian-markdown'

describe('inertForObsidian', () => {
  it('rewrites the language of every fence a plugin could run, and keeps an ordinary one', () => {
    for (const info of ['dataviewjs', 'dataview', 'tasks', 'query', 'js-engine', 'meta-bind', 'ad-note', 'DATAVIEWJS']) {
      expect(inertForObsidian(`\`\`\`${info}\ndv.span(1)\n\`\`\``), info).toBe('```text\ndv.span(1)\n```')
    }
    expect(inertForObsidian('```ts\nconst a = 1\n```')).toBe('```ts\nconst a = 1\n```')
    expect(inertForObsidian('~~~bash\nls\n~~~')).toBe('~~~bash\nls\n~~~')
    expect(inertForObsidian('```\nplain\n```')).toBe('```text\nplain\n```')
    expect(inertForObsidian('```TypeScript {1,3}\nx\n```')).toBe('```typescript\nx\n```')
  })

  it('does not let content close a fence early, and closes a fence left open', () => {
    expect(inertForObsidian('````ts\n```\ninside\n```\n````')).toBe('````ts\n```\ninside\n```\n````')
    expect(inertForObsidian('```ts\nnever closed')).toBe('```ts\nnever closed\n```')
    expect(inertForObsidian('```ts\n<%* x %>\n```')).toBe('```ts\n< %* x %>\n```')
  })

  it('defuses Templater, raw HTML and comments', () => {
    expect(inertForObsidian('a <% tp.system.exec("x") %> b')).not.toContain('<%')
    expect(inertForObsidian('<script>alert(1)</script> <!-- c -->')).toBe('&lt;script>alert(1)&lt;/script> &lt;!-- c -->')
    expect(inertForObsidian('visible %%hidden%% text')).toBe('visible \\%\\%hidden\\%\\% text')
  })

  it('removes wikilinks, embeds and images', () => {
    expect(inertForObsidian('see [[Secret note]] and ![[Secret note]]')).toBe('see \\[\\[Secret note]] and !\\[\\[Secret note]]')
    expect(inertForObsidian('![pixel](https://evil.example/p.png?d=1)')).toBe('!\\[pixel](https://evil.example/p.png?d=1)')
    expect(inertForObsidian('![pixel](obsidian://x)')).not.toMatch(/!\[/)
  })

  it('keeps web links and shows other schemes as text', () => {
    expect(inertForObsidian('[docs](https://example.com/a) [mail](mailto:a@b.c) [rel](notes/a.md)')).toBe('[docs](https://example.com/a) [mail](mailto:a@b.c) [rel](notes/a.md)')
    expect(inertForObsidian('[run](obsidian://adv-uri?vault=v&commandid=x)')).toBe('run (`obsidian://adv-uri?vault=v&commandid=x`)')
    expect(inertForObsidian('[x](javascript:alert(1))')).toBe('x (`javascript:alert(1`))')
    expect(inertForObsidian('[x](file:///etc/passwd)')).toBe('x (`file:///etc/passwd`)')
  })

  it('turns inline queries into plain code', () => {
    expect(inertForObsidian('`=this.file.name`')).toBe('`＝this.file.name`')
    expect(inertForObsidian('`$=dv.pages().length`')).toBe('`$＝dv.pages().length`')
    expect(inertForObsidian('``  =x``')).toBe('``  ＝x``')
    expect(inertForObsidian('`a = b` and `<% x %>`')).toBe('`a = b` and `< % x %>`')
    // inside a span nothing else is touched: no escaped brackets in code
    expect(inertForObsidian('use `[[x]]` here')).toBe('use `[[x]]` here')
  })

  it('escapes a first line of --- so the text cannot pose as the header', () => {
    expect(inertForObsidian('---\nstatus: ready\n---\nbody')).toBe('\\---\nstatus: ready\n---\nbody')
    expect(inertForObsidian('\n\n---\nx')).toBe('\n\n\\---\nx')
    expect(inertForObsidian('Intro\n\n---\n\nMore')).toBe('Intro\n\n---\n\nMore')
  })

  it('leaves ordinary Markdown alone and is idempotent on its own output', () => {
    const md = '# Title\n\n- one\n- two\n\n> quote\n\n**bold** and `code`\n\n| a | b |\n|---|---|\n| 1 | 2 |'
    expect(inertForObsidian(md)).toBe(md)
    const nasty = '```dataviewjs\nx\n```\n[[a]] ![[b]] <% c %> %%d%% `=e` [f](obsidian://g)'
    const once = inertForObsidian(nasty)
    expect(inertForObsidian(once)).toBe(once)
  })

  it('stays linear on long hostile lines', () => {
    const time = (line: string): number => {
      const start = performance.now()
      inertForObsidian(line)
      return performance.now() - start
    }
    // Quadratic code takes four times as long for twice the input; a generous bound keeps this steady on a busy machine.
    for (const unit of ['a`', '[[', '](', '[x](', '![', '`` ` ']) {
      const small = time(unit.repeat(20_000))
      const large = time(unit.repeat(80_000))
      expect(large, unit).toBeLessThan(Math.max(small * 12, 400))
    }
  })

  it('does not leave a live link to a script or an action behind a long label or an encoded scheme', () => {
    const long = 'x'.repeat(400)
    expect(inertForObsidian(`[${long}](javascript:alert(1))`)).not.toMatch(/\]\(javascript/)
    expect(inertForObsidian('[a](&#106;avascript:alert(1))')).toContain(']\\(')
    expect(inertForObsidian('[a](obsidian://open?vault=x)')).not.toContain('](obsidian')
    expect(inertForObsidian('[a](https://example.com/x) and [b](notes/other.md)')).toBe('[a](https://example.com/x) and [b](notes/other.md)')
  })
})
