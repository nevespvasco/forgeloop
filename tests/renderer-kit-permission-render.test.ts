import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PermissionRequest } from '@nevespvasco/dark-ui-kit'
import { toKitPermission } from '../src/renderer/src/kit/permission'

describe('the kit prompt renders what the adapter gives it', () => {
  it('shows the command, where it runs and both ways to allow it', () => {
    const p = toKitPermission({ tool: 'Bash', text: 'git push origin HEAD', canAlways: true }, '/work/app')
    const html = renderToString(
      createElement(PermissionRequest, {
        agent: { name: 'Claude CLI', icon: null },
        action: p.action,
        target: { icon: null, label: p.target },
        reason: p.reason,
        detailsTitle: p.detailsTitle,
        details: p.details.map((d) => ({ id: d.id, icon: null, label: d.text })),
        scopes: p.scopes,
        animateIn: false
      })
    )
    expect(html).toContain('git push origin HEAD')
    expect(html).toContain('/work/app')
    expect(html).toContain('Just this once')
    expect(html).toContain('Rest of this run')
  })
})
