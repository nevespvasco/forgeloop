import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string): string => readFileSync(new URL(`../src/renderer/src/${p}`, import.meta.url), 'utf8')

describe('factory settings tab and the one factory menu (ADR-0177)', () => {
  const panel = read('features/factories/workspace/SafetyPanel.tsx')
  const tab = read('features/factories/workspace/FactorySettingsTab.tsx')
  const menu = read('features/factories/useFactoryMenu.tsx')

  it('every setting stays reachable on the page, in one of its parts', () => {
    for (const label of ['Max cost (USD)', 'Trust commands', 'Autonomy', 'Agent sessions', 'Send device screenshots']) expect(panel).toContain(label)
    for (const part of ['limits', 'permissions', 'schedule', 'advanced']) expect(tab).toContain(`factory-settings-${part}`)
  })

  it('there is one factory menu, and it holds every action', () => {
    for (const id of ['rename', 'pin', 'duplicate', 'copy', 'template', 'export', 'project-file', 'versions', 'runs', 'archive', 'delete']) expect(menu).toContain(`id: '${id}'`)
    for (const user of ['features/factories/workspace/WorkspaceHeader.tsx', 'features/factories/list/FactoryCard.tsx']) expect(read(user)).toContain('useFactoryMenu(')
  })
})
