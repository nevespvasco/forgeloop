#!/usr/bin/env node
// Prints the GitHub release notes for a version: a Downloads section (Linux files, then a macOS table)
// followed by that version's section of CHANGELOG.md.
//   node scripts/release-notes.mjs 0.4.0 > notes.md
// The file names mirror `artifactName` in electron-builder.yml.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const version = (process.argv[2] ?? '').replace(/^v/, '')
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('usage: release-notes.mjs <version>   e.g. 0.4.0')
  process.exit(1)
}

const repo = process.env.GITHUB_REPOSITORY ?? 'nevespvasco/forgeloop'
const base = `https://github.com/${repo}/releases/download/v${version}`
const file = (suffix) => `Forgeloop-${version}-${suffix}`
const link = (label, suffix) => `[${label}](${base}/${file(suffix)})`

const changelog = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'CHANGELOG.md'), 'utf8')
const lines = changelog.split('\n')
const start = lines.findIndex((l) => l.startsWith(`## [${version}]`))
if (start < 0) {
  console.error(`CHANGELOG.md has no section for ${version}`)
  process.exit(1)
}
let end = lines.findIndex((l, i) => i > start && l.startsWith('## ['))
if (end < 0) end = lines.length
const body = lines
  .slice(start + 1, end)
  .join('\n')
  .trim()
  // Keep the notes' own headings below the "Changes" heading.
  .replace(/^### /gm, '#### ')
  // Relative links (ADRs, docs) would break on the release page: point them at the tagged files.
  .replace(/\]\((docs\/[^)]+)\)/g, `](https://github.com/${repo}/blob/v${version}/$1)`)

const out = `## Downloads

### Linux

| Format | File |
|---|---|
| AppImage (any distribution) | ${link(file('linux-x86_64.AppImage'), 'linux-x86_64.AppImage')} |
| Debian / Ubuntu package | ${link(file('linux-amd64.deb'), 'linux-amd64.deb')} |

### macOS

| Mac | Disk image | Zip |
|---|---|---|
| Apple silicon (M1 and later) | ${link('.dmg', 'mac-arm64.dmg')} | ${link('.zip', 'mac-arm64.zip')} |
| Intel | ${link('.dmg', 'mac-x64.dmg')} | ${link('.zip', 'mac-x64.zip')} |

## Changes

${body}
`
process.stdout.write(out)
