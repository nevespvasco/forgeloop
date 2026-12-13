import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/** The evaluation harness (ADR-0127): not part of `npm test`, run with `npm run eval`. */
export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@core': resolve('src/core'), '@autopilot': resolve('src/editions/autopilot') } },
  test: { include: ['eval/**/*.test.ts'], environment: 'node', testTimeout: 15_000 }
})
