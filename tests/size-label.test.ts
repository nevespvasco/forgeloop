import { describe, expect, it } from 'vitest'
import { sizeFromLabels } from '../src/editions/autopilot/shared/size-label'

describe('a size from a tracker label', () => {
  it('reads the four exact labels, whatever their case', () => {
    expect(sizeFromLabels(['bug', 'Autopilot:Size-XL'])).toBe('XL')
    expect(sizeFromLabels([' autopilot:size-s '])).toBe('S')
  })
  it('says nothing for other text or for labels that disagree', () => {
    for (const labels of [undefined, [], ['size-s'], ['autopilot:size-huge'], ['autopilot:size-s please'], ['autopilot:size-s', 'autopilot:size-l']]) expect(sizeFromLabels(labels)).toBeUndefined()
  })
})
