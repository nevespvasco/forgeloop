import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
// `rolldown` is the bundler behind vite 8; it is only used here to read an import graph, never to build the app.
import { rolldown } from 'rolldown'

const root = resolve(__dirname, '..')

/** Every module a browser bundle of `entry` would contain, and the Node built-ins it would still need. */
async function graphOf(entry: string, options: { renderer?: boolean } = {}): Promise<{ modules: string[]; nodeBuiltins: string[] }> {
  const bundle = await rolldown({
    input: resolve(root, entry),
    platform: 'browser',
    resolve: { alias: { '@shared': resolve(root, 'src/shared'), '@core': resolve(root, 'src/core'), ...(options.renderer ? { '@': resolve(root, 'src/renderer/src') } : {}) } },
    // The Electron renderer build: the in-memory mock is dead code there.
    transform: { define: { __MOCK_API__: 'false' } },
    external: [/\.css$/],
    logLevel: 'silent',
    onLog: () => undefined
  })
  const { output } = await bundle.generate({ format: 'esm' })
  await bundle.close()
  const chunks = output.filter((o) => o.type === 'chunk')
  const modules = [...new Set(chunks.flatMap((c) => c.moduleIds))].map((id) => id.replaceAll('\\', '/'))
  const nodeBuiltins = [...new Set(chunks.flatMap((c) => c.imports).filter((i) => i.startsWith('node:')))].sort()
  return { modules, nodeBuiltins }
}

const zodModules = (modules: string[]): string[] => modules.filter((m) => m.includes('/node_modules/zod/'))

describe('import graphs', () => {
  it('the renderer production bundle loads neither Zod, nor core code, nor the mock (AGENTS.md: the renderer talks to the app only through window.factory)', async () => {
    const { modules } = await graphOf('src/renderer/src/main.tsx', { renderer: true })
    expect(modules.length).toBeGreaterThan(100)
    expect(zodModules(modules)).toEqual([])
    expect(modules.filter((m) => m.includes('/src/core/'))).toEqual([])
    expect(modules.filter((m) => m.includes('/src/renderer/src/api/mock'))).toEqual([])
  }, 60_000)

  it('the run engine does not pull Zod in, so the mock can run it inside the renderer build', async () => {
    const { modules } = await graphOf('src/core/engine/engine.ts')
    expect(modules.some((m) => m.endsWith('/src/core/engine/engine.ts'))).toBe(true)
    expect(zodModules(modules)).toEqual([])
  }, 60_000)

  it('the run engine reaches the machine only through its host: no staging overlay, terminals, artifact writes or hashing of its own', async () => {
    const { modules, nodeBuiltins } = await graphOf('src/core/engine/engine.ts')
    expect(modules.filter((m) => /\/src\/core\/(acp\/overlay|acp\/terminals|artifacts)\.ts$/.test(m))).toEqual([])
    expect(nodeBuiltins).toEqual([])
    expect(modules.filter((m) => /\/src\/core\/(project-files|devices\/tools)\.ts$/.test(m))).toEqual([])
  }, 60_000)

  it('the run manager and the in-memory run store can be bundled for a browser: no Node built-ins, no Zod, no folder store', async () => {
    for (const entry of ['src/core/engine/run-manager.ts', 'src/core/store/memory-run-store.ts']) {
      const { modules, nodeBuiltins } = await graphOf(entry)
      expect(nodeBuiltins, entry).toEqual([])
      expect(zodModules(modules), entry).toEqual([])
      expect(modules.filter((m) => m.endsWith('/src/core/store/stores.ts')), entry).toEqual([])
    }
  }, 60_000)
})
