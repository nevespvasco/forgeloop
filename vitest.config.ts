import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@core': resolve('src/core'), '@autopilot': resolve('src/editions/autopilot') } },
  test: { include: ['tests/**/*.test.ts'], environment: 'node', testTimeout: 15_000 }
})
