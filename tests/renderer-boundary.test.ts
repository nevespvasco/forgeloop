import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..', 'src', 'renderer')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

describe('the renderer and core (ADR-0102)', () => {
  it('only the dev:ui mock imports @core, and nothing in the renderer imports electron or the editions', () => {
    const offenders: string[] = []
    for (const file of files(root)) {
      const rel = relative(root, file)
      const text = readFileSync(file, 'utf8')
      const imports = [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1] as string)
      const allowedCore = /^src\/api\/mock[\w-]*\.tsx?$/.test(rel)
      for (const spec of imports) {
        if (spec.startsWith('@core/') && !allowedCore) offenders.push(`${rel} imports ${spec}`)
        if (spec === 'electron' || spec.startsWith('electron/')) offenders.push(`${rel} imports ${spec}`)
        if (spec.startsWith('@autopilot/') && !rel.startsWith('..')) offenders.push(`${rel} imports ${spec}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
