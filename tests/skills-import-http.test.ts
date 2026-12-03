import { describe, expect, it } from 'vitest'
import { GH_TOKEN, connect, harness, json, startServer } from './service-harness'
import { gitBlobSha } from '../src/core/skills/github-import'

const COMMIT = 'b'.repeat(40)
const FILES: Record<string, string> = {
  'security-audit/SKILL.md': '---\nname: security-audit\ndescription: Audit for vulnerabilities\n---\nRead references/threat.md.\n',
  'security-audit/references/threat.md': '# Threat model\n',
  'security-audit/scripts/validate.cjs': "throw new Error('never run')\n"
}

/** A local GitHub that serves one repository and records what it was asked. */
async function fakeRepo() {
  return startServer((req, res, _body, url) => {
    const p = url.pathname
    if (p === '/repos/o/r/commits/main') return json(res, 200, { sha: COMMIT })
    if (p === `/repos/o/r/git/trees/${COMMIT}`)
      return json(res, 200, { truncated: false, tree: Object.entries(FILES).map(([path, text]) => ({ path, type: 'blob', sha: gitBlobSha(text), size: text.length })) })
    const file = decodeURIComponent(p.replace('/repos/o/r/contents/', ''))
    if (p.startsWith('/repos/o/r/contents/') && FILES[file] !== undefined) {
      res.writeHead(200, { 'content-type': 'text/plain' })
      return res.end(FILES[file])
    }
    json(res, 404, { message: 'Not Found' })
  })
}

describe('skill import through the integration HTTP layer', () => {
  it('goes only to the configured GitHub host, with the token, pinned to the commit, and never fetches scripts', async () => {
    const gh = await fakeRepo()
    const h = await harness()
    await connect(h, { github: gh.url })

    // The only importable host is the configured one (here a loopback address, https links as written by a user).
    await expect(h.api.skills.previewImport('https://github.com/o/r/tree/main/security-audit')).rejects.toThrow(/can only be imported from 127\.0\.0\.1/)

    const result = await h.api.skills.previewImport('https://127.0.0.1/o/r/tree/main/security-audit')
    if ('choices' in result) throw new Error('expected a preview')
    const preview = result
    expect(preview).toMatchObject({ name: 'security-audit', commit: COMMIT, repo: 'o/r' })
    expect(preview.files.find((f) => f.path === 'scripts/validate.cjs')).toMatchObject({ loaded: false })
    expect(gh.requests.every((r) => r.headers.authorization === `Bearer ${GH_TOKEN}`)).toBe(true)
    expect(gh.requests.some((r) => r.path.includes('validate.cjs'))).toBe(false)
    expect(gh.requests.filter((r) => r.path.includes('/contents/')).every((r) => r.path.endsWith(`ref=${COMMIT}`))).toBe(true)
    // Nothing is stored until the preview is confirmed, and the token never reaches the preview.
    expect(JSON.stringify(preview)).not.toContain(GH_TOKEN)
    expect((await h.api.skills.list()).skills).toEqual([])

    const saved = await h.api.skills.commitImport(preview.token)
    expect(saved).toMatchObject({ source: 'imported', trusted: false, origin: { commit: COMMIT } })
  })

  it('refuses while GitHub is switched off, without any request', async () => {
    const gh = await fakeRepo()
    const h = await harness()
    await connect(h, {})
    await expect(h.api.skills.previewImport('https://github.com/o/r/tree/main/security-audit')).rejects.toThrow(/GitHub connection/)
    expect(gh.requests).toHaveLength(0)
  })

  it('reports a missing repository readably', async () => {
    const gh = await fakeRepo()
    const h = await harness()
    await connect(h, { github: gh.url })
    await expect(h.api.skills.previewImport('https://127.0.0.1/o/missing')).rejects.toThrow(/not found/i)
  })
})
