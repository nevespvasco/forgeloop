/**
 * Which existing tests import which files of the project, found by code (ADR-0171). Only relative imports are followed, and only plain
 * paths are kept: the result is written into a prompt template, so no name may hold a brace, a space or a line break.
 */

// No segment starts with a dot or a dash, as for the changed specs.
const SEGMENT = /^[A-Za-z0-9_@][A-Za-z0-9_@.-]*$/
const isSafePath = (path: string): boolean => path.length <= 161 && path.split('/').every((part) => SEGMENT.test(part))
const IMPORT = /(?:\bfrom\s*|\brequire\(\s*|\bimport\(\s*|^\s*import\s+)['"](\.{1,2}\/[^'"\n]{1,200})['"]/gm
const EXTENSION = /\.(?:[cm]?[jt]sx?|vue|svelte)$/
export const TEST_MAP_CHARS = 6000
export const TEST_FILE_GLOBS = ['**/*.test.*', '**/*.spec.*'] as const

/** The path a relative import names, from the folder of the file that imports it. Undefined when it leaves the project. */
function resolveImport(from: string, specifier: string): string | undefined {
  const parts = from.split('/').slice(0, -1)
  for (const part of specifier.split('/')) {
    if (part === '.' || part === '') continue
    if (part !== '..') parts.push(part)
    else if (parts.pop() === undefined) return undefined
  }
  return parts.join('/').replace(EXTENSION, '')
}

/** One line per imported file, `file: test, test`, sorted and cut at `TEST_MAP_CHARS`. Empty when the tests import nothing. */
export function buildTestMap(tests: readonly { path: string; content: string }[]): string {
  const map = new Map<string, Set<string>>()
  for (const test of tests) {
    if (!isSafePath(test.path)) continue
    for (const match of test.content.matchAll(IMPORT)) {
      const target = resolveImport(test.path, match[1] as string)
      if (!target || !isSafePath(target)) continue
      const users = map.get(target) ?? new Set<string>()
      map.set(target, users.add(test.path))
    }
  }
  const lines: string[] = []
  let size = 0
  for (const [file, users] of [...map].sort(([a], [b]) => a.localeCompare(b))) {
    const line = `${file}: ${[...users].sort((a, b) => a.localeCompare(b)).slice(0, 4).join(', ')}`
    if (size + line.length + 1 > TEST_MAP_CHARS) break
    lines.push(line)
    size += line.length + 1
  }
  return lines.join('\n')
}
