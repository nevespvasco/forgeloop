// SonarJS rules (the same analyser SonarQube runs for JavaScript and TypeScript) through ESLint, for a fast local check that
// needs no server. Run from the repository root: `npm run lint:sonar`. Findings are hints for a person or a fix step to read;
// this is not part of `npm run check`.
import sonarjs from 'eslint-plugin-sonarjs'
import tseslint from 'typescript-eslint'
import globals from 'globals'

export default [
  {
    ignores: ['**/node_modules/**', 'out/**', 'out-autopilot/**', 'build/**', 'release/**', 'release-autopilot/**', 'vendor/**', 'tools/**', '.claude/**']
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.node, ...globals.browser }
    },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    plugins: { sonarjs },
    rules: { ...sonarjs.configs.recommended.rules }
  }
]
