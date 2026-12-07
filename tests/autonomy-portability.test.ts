import { describe, expect, it } from 'vitest'
import { FactorySchema } from '../src/shared/domain'
import { autonomousPolicy, detectPreset } from '../src/shared/autonomy-helpers'
import { exportFactory, importFactory } from '../src/core/portability'
import { stableFlowJson } from '../src/core/project-flows'

const base = () => FactorySchema.parse({ id: 'x', name: 'X', createdAt: 1, updatedAt: 1, autonomy: autonomousPolicy() })

describe('the autonomy policy stays on this machine (ADR-0052)', () => {
  it('is never exported, in a file or in a flow file', () => {
    expect(JSON.parse(exportFactory(base())).factory.autonomy).toBeUndefined()
    expect(JSON.parse(stableFlowJson(base())).factory.autonomy).toBeUndefined()
  })

  it('is reset to supervised on import, even when the file carries a policy', () => {
    const text = JSON.stringify({ format: JSON.parse(exportFactory(base())).format, schemaVersion: 1, exportedAt: 1, factory: base() })
    const imported = importFactory(text)
    expect(detectPreset(imported.autonomy ?? autonomousPolicy())).toBe('supervised')
  })

  it('keeps an imported policy only when the user chose to accept them', () => {
    const text = JSON.stringify({ format: JSON.parse(exportFactory(base())).format, schemaVersion: 1, exportedAt: 1, factory: base() })
    expect(detectPreset(importFactory(text, { keepAutonomy: true }).autonomy ?? autonomousPolicy())).toBe('autonomous')
  })
})
