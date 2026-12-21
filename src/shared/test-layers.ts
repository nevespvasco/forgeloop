import { isTestPath } from './test-tampering'
import { isDocsPath } from './verification'

/**
 * Layers of the project that changed code and got no test (ADR-0163). A layer is the top-level folder (`web`, `server`, `src`); tests in the
 * same folder cover it, and a root test folder (`tests`, `e2e`…) covers the layers that are not a front end. Pure and linear over a capped list of
 * paths. A change that is only style, text, data or pictures needs no test.
 */

export const NO_TESTS_LABEL = 'autopilot:no-tests'

const MAX_PATHS = 5_000
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|py|go|rb|java|kt|swift|cs|rs|php)$/
const FRONT_END = new Set(['web', 'client', 'frontend', 'front', 'ui', 'renderer', 'app-web', 'webapp'])
const ROOT_TESTS = new Set(['tests', 'test', '__tests__', 'e2e', 'spec', 'specs'])

const clean = (raw: string): string => raw.replace(/\\/g, '/').replace(/^\.\//, '')
const top = (path: string): string => path.split('/')[0] ?? ''

export function layersWithoutTests(rawPaths: readonly string[]): string[] {
  const paths = rawPaths.slice(0, MAX_PATHS).filter((p) => typeof p === 'string').map(clean)
  const tests = paths.filter((p) => isTestPath(p.toLowerCase()))
  const code = paths.filter((p) => CODE.test(p) && !isTestPath(p.toLowerCase()) && !isDocsPath(p) && p.includes('/'))
  const rootTests = tests.some((p) => ROOT_TESTS.has(top(p)))
  const missing = new Set<string>()
  for (const file of code) {
    const layer = top(file)
    if (ROOT_TESTS.has(layer)) continue
    const own = tests.some((t) => top(t) === layer)
    if (!own && !(rootTests && !FRONT_END.has(layer))) missing.add(layer)
  }
  return [...missing].filter((l) => /^[\w.@-]{1,60}$/.test(l)).sort((a, b) => a.localeCompare(b)).slice(0, 5)
}

/** Findings in fixed words, one line for all layers; empty when each changed layer has a test. */
export function layerFindings(paths: readonly string[]): string[] {
  const layers = layersWithoutTests(paths)
  return layers.length === 0 ? [] : [`Code changed in ${layers.map((l) => `\`${l}/\``).join(', ')} and no test of that part was added or changed. Add a test for the new behaviour there.`]
}

/** The label that says a task needs no new test: compared as a whole word, never put in a prompt. */
export const allowsNoTests = (text: string): boolean => new RegExp(`(?:^|[\\s,;"'\\[(])${NO_TESTS_LABEL}(?=$|[\\s,;"'\\]).])`).test(text.slice(0, 200_000))
