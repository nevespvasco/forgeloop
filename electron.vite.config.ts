import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { relaxDevCsp } from './src/renderer/vite.dev-csp'

const alias = {
  '@shared': resolve('src/shared'),
  '@core': resolve('src/core')
}

export default defineConfig({
  main: {
    resolve: { alias },
    build: {
      outDir: 'out/main',
      // zod is bundled into main now (it is a devDependency), so minify the ~500 KB bundle.
      minify: true,
      rollupOptions: {
        // `approval-bridge` is a second, self-contained entry: the Claude CLI runs it as a separate process (ADR-0034).
        // It is `.mjs` so it stays an ES module once `asarUnpack` copies it out of the archive, away from package.json.
        input: { index: resolve('src/main/index.ts'), 'approval-bridge': resolve('src/main/approval-bridge.ts'), 'forgeloop-mcp': resolve('src/main/forgeloop-mcp.ts'), 'forgeloop-acp': resolve('src/main/forgeloop-acp.ts') },
        // `forgeloop-mcp` is the same kind of entry: an ACP agent runs it to reach the app's tools (ADR-0056).
        // `forgeloop-acp` is the relay an editor starts to use Forgeloop as an ACP agent (ADR-0057).
        output: { entryFileNames: (chunk) => (chunk.name === 'approval-bridge' || chunk.name === 'forgeloop-mcp' || chunk.name === 'forgeloop-acp' ? '[name].mjs' : '[name].js') }
      }
    }
  },
  preload: {
    resolve: { alias },
    build: {
      outDir: 'out/preload',
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts') },
        // Sandboxed preload scripts must be CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    root: resolve('src/renderer'),
    resolve: { alias: { ...alias, '@': resolve('src/renderer/src') } },
    plugins: [react(), tailwindcss(), relaxDevCsp()],
    // The in-memory mock API is only for `npm run dev:ui`; Electron always has the preload bridge, so the
    // mock (and its top-level await) is dead code and is dropped from this build.
    // Dev only: FORGELOOP_MOCK_API=1 runs the real Electron shell with the in-memory mock API (never set for dist/pack builds).
    define: { __MOCK_API__: process.env.FORGELOOP_MOCK_API === '1' ? 'true' : 'false' },
    build: {
      outDir: resolve('out/renderer'),
      // electron-vite defaults the renderer to minify:false, which ships a ~1.2 MB unminified entry.
      minify: true,
      cssMinify: true,
      // A small font written into the stylesheet as a data: address is refused by the page's content policy.
      assetsInlineLimit: 0,
      sourcemap: false,
      rollupOptions: { input: { index: resolve('src/renderer/index.html') } }
    }
  }
})
