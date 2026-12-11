import { describe, expect, it } from 'vitest'
import { SettingsSchema } from '../src/shared/domain'

describe('settings written before the app had one theme (ADR-0086)', () => {
  it('still load: the old theme choice is ignored, whatever it was', () => {
    for (const theme of ['dark', 'light', 'system']) {
      const parsed = SettingsSchema.parse({ theme, uiScale: 1.25 })
      expect(parsed.uiScale).toBe(1.25)
      expect(parsed).not.toHaveProperty('theme')
    }
  })
})
