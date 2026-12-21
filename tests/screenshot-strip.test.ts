import { describe, expect, it } from 'vitest'
import { stripPngMetadata } from '../src/editions/autopilot/shared/screenshots'

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const chunk = (type: string, body: number[]): number[] => [(body.length >>> 24) & 255, (body.length >>> 16) & 255, (body.length >>> 8) & 255, body.length & 255, ...[...type].map((c) => c.charCodeAt(0)), ...body, 0, 0, 0, 0]
const png = (...chunks: number[][]) => new Uint8Array([...SIG, ...chunks.flat()])

describe('a screenshot is stripped of what is not pixels (ADR-0168)', () => {
  it('drops text, profile and time chunks and keeps the picture', () => {
    const secret = [...'Comment\0token=abc'].map((c) => c.charCodeAt(0))
    const out = stripPngMetadata(png(chunk('IHDR', new Array(13).fill(1)), chunk('tEXt', secret), chunk('eXIf', [1, 2, 3]), chunk('iCCP', [4]), chunk('tIME', [0, 0, 0, 0, 0, 0, 0]), chunk('IDAT', [9, 9]), chunk('IEND', [])))
    expect(out).toEqual(png(chunk('IHDR', new Array(13).fill(1)), chunk('IDAT', [9, 9]), chunk('IEND', [])))
    expect(Buffer.from(out as Uint8Array).includes('token')).toBe(false)
  })
  it('refuses what is not a whole PNG', () => {
    expect(stripPngMetadata(new Uint8Array([1, 2, 3]))).toBeUndefined()
    expect(stripPngMetadata(png(chunk('IHDR', new Array(13).fill(1)), chunk('IDAT', [1])))).toBeUndefined()
    const lying = png(chunk('IHDR', new Array(13).fill(1)))
    lying.set([0, 0, 0xff, 0xff], 8)
    expect(stripPngMetadata(lying)).toBeUndefined()
  })
})
