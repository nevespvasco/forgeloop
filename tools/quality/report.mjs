#!/usr/bin/env node
// Local quality report: SonarJS rules (through ESLint) and duplicated code (jscpd), written as short plain text for a person or a
// fix step to read. No server, no network.
//
//   node tools/quality/report.mjs              the whole of src/
//   node tools/quality/report.mjs --changed    only files changed against main (committed, staged, unstaged or new)
//   node tools/quality/report.mjs --max 60     list at most 60 findings (default 40); the totals always count everything
//
// Exit code 0 and a last line QUALITY_LOCAL_CLEAN when nothing was found, 1 when something was, 2 when the tools could not run.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ESLint } from 'eslint'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..', '..')
const args = process.argv.slice(2)
const changedOnly = args.includes('--changed')
const maxIndex = args.indexOf('--max')
const max = maxIndex >= 0 ? Math.max(1, Math.min(500, Number(args[maxIndex + 1]) || 40)) : 40
const SOURCE = /^src\/.+\.(ts|tsx)$/
const MAX_MESSAGE = 200

const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) // NOSONAR: the developer's own git from their PATH, an argument vector and no shell
const oneLine = (text) => String(text).replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE)

function changedFiles() {
  let base = ''
  for (const ref of ['origin/main', 'main']) {
    try {
      base = git('merge-base', 'HEAD', ref).trim()
      break
    } catch {
      /* try the next one */
    }
  }
  const tracked = base ? git('diff', '--name-only', '--diff-filter=d', base, '--') : git('diff', '--name-only', '--diff-filter=d', 'HEAD', '--')
  const untracked = git('ls-files', '--others', '--exclude-standard')
  const all = new Set([...tracked.split('\n'), ...untracked.split('\n')].map((f) => f.trim()).filter((f) => SOURCE.test(f)))
  return [...all].filter((f) => existsSync(join(root, f))).sort((a, b) => a.localeCompare(b))
}

async function lint(files) {
  const eslint = new ESLint({ cwd: root, overrideConfigFile: join(here, 'eslint.config.js') })
  const results = await eslint.lintFiles(files)
  const found = []
  for (const result of results) {
    const file = relative(root, result.filePath)
    for (const m of result.messages) {
      // Disable comments may name rules this setup does not load; those messages say nothing about the code.
      if (m.ruleId && !m.ruleId.startsWith('sonarjs/')) continue
      found.push({ file, line: m.line ?? 0, rule: m.ruleId ?? 'parse-error', message: oneLine(m.message) })
    }
  }
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
}

function duplicates(onlyFiles) {
  const out = mkdtempSync(join(tmpdir(), 'forgeloop-jscpd-'))
  try {
    const bin = join(here, 'node_modules', '.bin', 'jscpd')
    try {
      execFileSync(bin, ['-k', '70', '-f', 'typescript,tsx', '-i', '**/node_modules/**', '-r', 'json', '-o', out, '--silent', 'src'], {
        cwd: root,
        stdio: 'ignore'
      })
    } catch {
      /* jscpd exits non-zero on some thresholds; the report is what counts */
    }
    const report = join(out, 'jscpd-report.json')
    if (!existsSync(report)) throw new Error('jscpd wrote no report')
    const { duplicates: clones = [] } = JSON.parse(readFileSync(report, 'utf8'))
    // jscpd names files relative to the folder it scanned.
    const name = (n) => (n.startsWith('src/') ? n : `src/${n}`)
    const list = clones.map((c) => ({
      a: `${name(c.firstFile.name)}:${c.firstFile.startLoc.line}-${c.firstFile.endLoc.line}`,
      b: `${name(c.secondFile.name)}:${c.secondFile.startLoc.line}-${c.secondFile.endLoc.line}`,
      files: [name(c.firstFile.name), name(c.secondFile.name)],
      lines: c.lines
    }))
    return onlyFiles ? list.filter((c) => c.files.some((f) => onlyFiles.has(f))) : list
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

async function main() {
  const files = changedOnly ? changedFiles() : ['src']
  if (changedOnly && files.length === 0) {
    console.log('Quality report (changed files against main): no changed source files.')
    console.log('QUALITY_LOCAL_CLEAN')
    return 0
  }
  const findings = await lint(files)
  const clones = duplicates(changedOnly ? new Set(files) : null)

  const scope = changedOnly ? `${files.length} changed source file(s)` : 'src/'
  console.log(`Quality report for ${scope}: ${findings.length} SonarJS finding(s), ${clones.length} duplicated block(s).`)
  if (findings.length) {
    const byRule = new Map()
    for (const f of findings) byRule.set(f.rule, (byRule.get(f.rule) ?? 0) + 1)
    console.log(`By rule: ${[...byRule].sort((a, b) => b[1] - a[1]).map(([r, n]) => `${r} ${n}`).join(', ')}`)
    console.log('')
    console.log('Findings (file:line rule: message):')
    for (const f of findings.slice(0, max)) console.log(`${f.file}:${f.line} ${f.rule}: ${f.message}`)
    if (findings.length > max) console.log(`... and ${findings.length - max} more.`)
  }
  if (clones.length) {
    console.log('')
    console.log('Duplicated blocks (first copy <-> second copy, lines):')
    for (const c of clones.slice(0, max)) console.log(`${c.a} <-> ${c.b} (${c.lines} lines)`)
    if (clones.length > max) console.log(`... and ${clones.length - max} more.`)
  }
  if (findings.length === 0 && clones.length === 0) {
    console.log('QUALITY_LOCAL_CLEAN')
    return 0
  }
  return 1
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`The quality report could not run: ${error instanceof Error ? error.message : String(error)}`)
    console.error('Install its tools once with: npm --prefix tools/quality install')
    process.exit(2)
  }
)
