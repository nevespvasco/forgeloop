import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { relaxDevCsp } from './src/renderer/vite.dev-csp'

/** The Autopilot edition's build (ADR-0093): its own entry points and its own output folder, `out-autopilot`. */
const alias = {
  '@shared': resolve('src/shared'),
  '@core': resolve('src/core'),
  '@autopilot': resolve('src/editions/autopilot')
}

export default defineConfig({
  main: {
    resolve: { alias },
    build: {
      outDir: 'out-autopilot/main',
      minify: true,
      rollupOptions: {
        // The approval script and the MCP script are run by other processes, so they are entries of their own, as in the assisted app.
        input: { index: resolve('src/editions/autopilot/main/index.ts'), 'approval-bridge': resolve('src/main/approval-bridge.ts'), 'forgeloop-mcp': resolve('src/main/forgeloop-mcp.ts') },
        output: { entryFileNames: (chunk) => (chunk.name === 'approval-bridge' || chunk.name === 'forgeloop-mcp' ? '[name].mjs' : '[name].js') }
      }
    }
  },
  preload: {
    resolve: { alias },
    build: {
      outDir: 'out-autopilot/preload',
      rollupOptions: { input: { index: resolve('src/editions/autopilot/preload/index.ts') }, output: { format: 'cjs', entryFileNames: '[name].cjs' } }
    }
  },
  renderer: {
    root: resolve('src/editions/autopilot/renderer'),
    resolve: { alias: { ...alias, '@': resolve('src/editions/autopilot/renderer/src') } },
    plugins: [react(), tailwindcss(), relaxDevCsp()],
    // Dev only: FORGELOOP_MOCK_API=1 runs the real Electron shell with the in-memory mock API (never set for dist/pack builds).
    define: { __MOCK_API__: process.env.FORGELOOP_MOCK_API === '1' ? 'true' : 'false' },
    build: {
      outDir: resolve('out-autopilot/renderer'),
      // Every font stays a file: the page's content policy refuses one written into the stylesheet.
      assetsInlineLimit: 0,
      minify: true,
      cssMinify: true,
      sourcemap: false,
      rollupOptions: { input: { index: resolve('src/editions/autopilot/renderer/index.html') } }
    }
  }
})
