import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

/**
 * How the Autopilot edition ships and updates itself (ADR-0093): its own tags, never the "latest" release, one rolling feed.
 * The files are read as text (no YAML parser is a direct dependency); the feed script is checked by bash itself.
 */
describe('the Autopilot release and update feed', () => {
  it('the installed app reads the rolling autopilot-latest release, not the assisted app’s latest release', async () => {
    const builder = await readFile('electron-builder.autopilot.yml', 'utf8')
    expect(builder).toMatch(/^appId: dev\.forgeloop\.autopilot$/m)
    expect(builder).toMatch(/provider: generic\n\s+url: https:\/\/github\.com\/nevespvasco\/forgeloop\/releases\/download\/autopilot-latest/)
    expect(builder).toMatch(/output: release-autopilot/)
  })

  it('releases only from autopilot-v tags, never marks them latest, and uploads only the files a job built', async () => {
    const workflow = await readFile('.github/workflows/release-autopilot.yml', 'utf8')
    expect(workflow).toMatch(/tags: \['autopilot-v\*'\]/)
    expect(workflow).toMatch(/^permissions: \{\}$/m)
    expect(workflow).toMatch(/make_latest: 'false'/)
    const script = workflow.slice(workflow.indexOf('Refresh the autopilot-latest feed')).split('run: |\n')[1] ?? ''
    const body = script.split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n')
    expect(body).toContain('shopt -s nullglob')
    expect(body).toContain('"${files[@]}" --clobber')
    execFileSync('bash', ['-n'], { input: body })
    // The assisted app's own release workflow never fires on these tags.
    const main = await readFile('.github/workflows/release.yml', 'utf8')
    expect(main).not.toMatch(/tags:[^\n]*autopilot/)
    expect(main).not.toMatch(/tags:[^\n]*'\*'/)
  })
})
