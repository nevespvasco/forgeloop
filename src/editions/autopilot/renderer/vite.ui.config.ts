import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { relaxDevCsp } from '../../../renderer/vite.dev-csp'

/** The edition's window in a normal browser against its in-memory mock API (`npm run dev:ui:autopilot`). */
export default defineConfig({
  root: resolve(import.meta.dirname),
  plugins: [react(), tailwindcss(), relaxDevCsp()],
  define: { __MOCK_API__: 'true' },
  resolve: { alias: { '@shared': resolve(import.meta.dirname, '../../../shared'), '@autopilot': resolve(import.meta.dirname, '..'), '@': resolve(import.meta.dirname, 'src') } },
  server: { host: '127.0.0.1', port: 5174, strictPort: false },
  build: { outDir: resolve(import.meta.dirname, '../../../../out-autopilot/renderer-ui'), emptyOutDir: true, assetsInlineLimit: 0, target: 'esnext' }
})
