import { describe, expect, it } from 'vitest'
import { describeAsk, toKitPermission } from '../src/renderer/src/kit/permission'

describe('a tool request in the kit', () => {
  it('names a shell command and any other tool', () => {
    expect(describeAsk({ tool: 'Bash' })).toEqual({ action: 'run a command', target: 'Shell' })
    expect(describeAsk({ tool: 'WebFetch' })).toEqual({ action: 'use WebFetch', target: 'WebFetch' })
  })

  it('lists the text it wrote, where it would run, and offers "always" only when it can', () => {
    const p = toKitPermission({ tool: 'Bash', text: 'pnpm test', canAlways: true }, '/work/app')
    expect(p.details.map((d) => d.text)).toEqual(['$ pnpm test', 'In /work/app'])
    expect(p.scopes.map((s) => s.value)).toEqual(['once', 'always'])
    expect(toKitPermission({ tool: 'Read', text: 'a.ts' }, undefined).scopes.map((s) => s.value)).toEqual(['once'])
    expect(toKitPermission({ tool: 'Read', text: '' }, undefined).details[0]?.text).toBe('(nothing shown)')
  })
})
