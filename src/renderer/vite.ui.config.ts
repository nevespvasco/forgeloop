import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { relaxDevCsp } from './vite.dev-csp'

/** Runs the renderer in a normal browser against the in-memory mock API (`npm run dev:ui`). */
export default defineConfig({
  root: resolve(import.meta.dirname),
  plugins: [react(), tailwindcss(), relaxDevCsp()],
  define: { __MOCK_API__: 'true' },
  resolve: {
    alias: {
      '@shared': resolve(import.meta.dirname, '../shared'),
      // Only `dev:ui`: the preview runs the app's own run engine on pretend adapters (`src/renderer/src/api/mockHost.ts`, ADR-0102).
      '@core': resolve(import.meta.dirname, '../core'),
      '@': resolve(import.meta.dirname, 'src')
    }
  },
  server: { host: '127.0.0.1', port: 5173, strictPort: false },
  build: { outDir: resolve(import.meta.dirname, '../../out/renderer-ui'), emptyOutDir: true, target: 'esnext' }
})
