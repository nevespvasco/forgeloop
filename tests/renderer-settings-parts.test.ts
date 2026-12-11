import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string): string => readFileSync(new URL(`../src/renderer/src/${p}`, import.meta.url), 'utf8')

describe('factory settings drawer and header menu (ADR-0092)', () => {
  const panel = read('features/factories/workspace/SafetyPanel.tsx')
  const drawer = read('features/factories/workspace/SettingsDrawer.tsx')
  const header = read('features/factories/workspace/WorkspaceHeader.tsx')

  it('every setting stays reachable in one of the three parts', () => {
    for (const part of ['budget', 'safety', 'agents']) expect(panel).toContain(`part === '${part}'`)
    for (const label of ['Max cost (USD)', 'Trust commands', 'Autonomy', 'Agent sessions', 'Send device screenshots']) expect(panel).toContain(label)
    expect(drawer).toContain("'schedule'")
  })

  it('the header has one overflow menu holding settings, pin and the former project-file button', () => {
    expect(header.match(/<Menu/g)).toHaveLength(1)
    for (const id of ['settings', 'pin', 'project-file', 'archive', 'delete']) expect(header).toContain(`id: '${id}'`)
  })
})
