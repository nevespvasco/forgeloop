import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@core': resolve('src/core'), '@autopilot': resolve('src/editions/autopilot') } },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15_000,
    // Only for `npm run test:coverage` (the local SonarQube reads coverage/lcov.info); a plain `npm test` collects nothing.
    coverage: { provider: 'v8', reporter: ['lcov', 'text-summary'], reportsDirectory: 'coverage', include: ['src/**/*.{ts,tsx}'] }
  }
})
