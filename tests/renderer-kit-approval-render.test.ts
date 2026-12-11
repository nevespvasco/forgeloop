import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ApprovalCard } from '@nevespvasco/dark-ui-kit'

describe('the kit approval card shows what a step is about to do', () => {
  it('lists the command and where it runs, with the two buttons named for this app', () => {
    const html = renderToString(
      createElement(ApprovalCard, {
        title: 'This step runs a shell command',
        description: 'Nothing runs until you approve.',
        risk: 'medium',
        details: [{ label: 'Command', value: '$ pnpm test' }, { label: 'Working directory', value: '/work/app' }],
        alwaysAllowLabel: null,
        shortcuts: false,
        labels: { approve: 'Run command', deny: 'Stop run' }
      })
    )
    expect(html).toContain('pnpm test')
    expect(html).toContain('/work/app')
    expect(html).toContain('Run command')
    expect(html).toContain('Stop run')
    expect(html).not.toContain('Always allow')
  })
})
