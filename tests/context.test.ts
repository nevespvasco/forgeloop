import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeArtifact } from '../src/core/artifacts'
import { buildProjectContext, globToRegExp, listTree, searchProjectFiles } from '../src/core/context/project-context'
import { BUILTIN_CONTEXT_IGNORE } from '../src/shared/context-defaults'
import { compileIgnore } from '../src/shared/context-ignore'
import { tempDir } from './helpers'

const config = { include: [] as string[], exclude: [] as string[], maxBytes: 20_000, includeTree: true }

async function project() {
  const root = await tempDir()
  await mkdir(join(root, 'src/deep'), { recursive: true })
  await mkdir(join(root, 'node_modules/pkg'), { recursive: true })
  await writeFile(join(root, 'src/a.ts'), 'export const a = 1\n')
  await writeFile(join(root, 'src/deep/b.ts'), 'export const b = 2\n')
  await writeFile(join(root, 'README.md'), '# hi\n')
  await writeFile(join(root, 'node_modules/pkg/index.js'), 'ignored')
  await writeFile(join(root, 'logo.png'), Buffer.from([0x89, 0x50, 0, 1, 2]))
  return root
}

describe('globToRegExp', () => {
  it('supports *, ** and ?', () => {
    expect(globToRegExp('src/**/*.ts').test('src/deep/b.ts')).toBe(true)
    expect(globToRegExp('src/**/*.ts').test('src/a.ts')).toBe(true)
    expect(globToRegExp('src/*.ts').test('src/deep/b.ts')).toBe(false)
    expect(globToRegExp('a?.ts').test('ab.ts')).toBe(true)
  })
})

describe('buildProjectContext', () => {
  it('renders a tree plus included files and skips vendor/binary files', async () => {
    const root = await project()
    const ctx = await buildProjectContext(root, { ...config, include: ['src'] })
    expect(ctx.files).toEqual(['src/a.ts', 'src/deep/b.ts'])
    expect(ctx.text).toContain('### File: src/a.ts')
    expect(ctx.text).toContain('export const b = 2')
    expect(ctx.text).not.toContain('node_modules')
    expect(ctx.text).not.toContain('logo.png')
  })

  it('supports globs and exclude patterns', async () => {
    const root = await project()
    const ctx = await buildProjectContext(root, { ...config, include: ['**/*.ts'], exclude: ['src/deep'] })
    expect(ctx.files).toEqual(['src/a.ts'])
  })

  it('respects the byte budget and flags truncation', async () => {
    const root = await project()
    await writeFile(join(root, 'src/big.ts'), 'x'.repeat(50_000))
    const ctx = await buildProjectContext(root, { ...config, include: ['src/big.ts', 'src/a.ts'], maxBytes: 2_000 })
    expect(ctx.truncated).toBe(true)
    expect(ctx.bytes).toBeLessThanOrEqual(2_100)
  })

  it('does not follow symlinks out of the project', async () => {
    const root = await project()
    const outside = await tempDir()
    await writeFile(join(outside, 'secret.txt'), 'TOP SECRET')
    await symlink(outside, join(root, 'link'))
    await symlink(join(outside, 'secret.txt'), join(root, 'src/leak.ts'))
    const ctx = await buildProjectContext(root, { ...config, include: ['link', 'src'] })
    expect(ctx.text).not.toContain('TOP SECRET')
  })

  it('fails clearly for a missing folder', async () => {
    await expect(buildProjectContext('/definitely/not/here', config)).rejects.toThrow(/not found/)
  })
})

async function withSecrets() {
  const root = await project()
  await mkdir(join(root, 'vendor'), { recursive: true })
  await mkdir(join(root, 'config'), { recursive: true })
  await writeFile(join(root, 'vendor/lib.js'), 'vendored')
  await writeFile(join(root, 'package-lock.json'), '{}')
  await writeFile(join(root, '.env'), 'TOKEN=abc')
  await writeFile(join(root, '.env.local'), 'TOKEN=def')
  await writeFile(join(root, '.env.example'), 'TOKEN=')
  await writeFile(join(root, 'config/.env'), 'TOKEN=ghi')
  await writeFile(join(root, 'server.pem'), 'KEY')
  await writeFile(join(root, 'id_rsa'), 'KEY')
  await writeFile(join(root, '.npmrc'), '//registry:_authToken=x')
  return root
}

describe('ignore defaults', () => {
  it('skips lockfiles, vendored folders and credential files, and keeps .env.example', async () => {
    const root = await withSecrets()
    const ctx = await buildProjectContext(root, { ...config, include: ['**'] })
    expect([...ctx.files].sort()).toEqual(['.env.example', 'README.md', 'src/a.ts', 'src/deep/b.ts'])
    expect(ctx.sensitive).toBeUndefined()
    expect(ctx.text).not.toContain('TOKEN=abc')
  })

  it('a factory can switch a default off, and the context reports what looks like a secret', async () => {
    const root = await withSecrets()
    const ctx = await buildProjectContext(root, { ...config, include: ['**'], disabledDefaults: ['.env', 'vendor/'] })
    expect(ctx.files).toContain('.env')
    expect(ctx.files).toContain('vendor/lib.js')
    expect(ctx.files).not.toContain('.env.local')
    expect(ctx.sensitive).toEqual(['.env', 'config/.env'])
    const tree = await listTree(root, 2, { disabledDefaults: ['vendor/'] })
    expect(tree.children?.find((c) => c.name === 'vendor')?.ignoredBy).toBeUndefined()
  })

  it('uses the app-wide list instead of the built-in one, and negation keeps an entry', async () => {
    const root = await withSecrets()
    const ctx = await buildProjectContext(root, { ...config, include: ['**'] }, ['*.pem', '!server.pem'])
    // Only the custom list applies: the lockfile, vendor/ and the .env files are no longer ignored.
    expect(ctx.files).toContain('vendor/lib.js')
    expect(ctx.files).toContain('package-lock.json')
    expect(ctx.files).toContain('.env')
    expect(ctx.files).toContain('server.pem')
    expect(new Set(ctx.sensitive)).toEqual(new Set(['.env', '.env.local', '.npmrc', 'config/.env', 'id_rsa', 'server.pem']))
  })

  it("a factory's own exclude cannot re-enable a default with !", async () => {
    const root = await withSecrets()
    const ctx = await buildProjectContext(root, { ...config, include: ['**'], exclude: ['!.env'] })
    expect(ctx.files).not.toContain('.env')
  })

  it('a trailing slash only matches folders', () => {
    const ignored = compileIgnore(['build/', 'logs'])
    expect(ignored('build', 'build', true)).toBe('build/')
    expect(ignored('build', 'build', false)).toBeUndefined()
    expect(ignored('a/logs', 'logs', false)).toBe('logs')
  })

  it('every built-in default is honoured', async () => {
    const root = await tempDir()
    for (const pattern of BUILTIN_CONTEXT_IGNORE) {
      if (pattern.startsWith('!') || pattern.includes('*')) continue
      const isDir = pattern.endsWith('/')
      const name = pattern.replace(/\/$/, '')
      if (isDir) {
        await mkdir(join(root, name), { recursive: true })
        await writeFile(join(root, name, 'x.txt'), 'hidden')
      } else await writeFile(join(root, name), 'hidden')
    }
    await writeFile(join(root, 'keep.txt'), 'kept')
    const ctx = await buildProjectContext(root, { ...config, include: ['**'], includeTree: false })
    expect(ctx.files).toEqual(['keep.txt'])
  })
})

describe('listTree', () => {
  it('lists directories first and marks ignored folders without opening them', async () => {
    const root = await project()
    const tree = await listTree(root, 2)
    expect(tree.children?.map((c) => c.name)).toEqual(['node_modules', 'src', 'logo.png', 'README.md'])
    const modules = tree.children?.find((c) => c.name === 'node_modules')
    expect(modules).toMatchObject({ ignoredBy: 'node_modules/', children: [] })
    expect(tree.children?.find((c) => c.name === 'src')?.ignoredBy).toBeUndefined()
  })

  it("marks what the factory's own rules ignore, and drops a mark when the default is switched off", async () => {
    const root = await withSecrets()
    const names = (nodes: { name: string; ignoredBy?: string }[] | undefined) => Object.fromEntries((nodes ?? []).map((n) => [n.name, n.ignoredBy]))
    const base = names((await listTree(root, 2)).children)
    expect(base['vendor']).toBe('vendor/')
    expect(base['.env']).toBe('.env')
    expect(base['.env.example']).toBeUndefined()
    expect(base['package-lock.json']).toBe('package-lock.json')
    const scoped = names((await listTree(root, 2, { exclude: ['src'], disabledDefaults: ['vendor/'] })).children)
    expect(scoped['vendor']).toBeUndefined()
    expect(scoped['src']).toBe('src')
  })

  it('refuses a malformed scope', async () => {
    const root = await project()
    await expect(listTree(root, 2, { exclude: [42] })).rejects.toThrow(/Invalid request/)
  })
})

describe('searchProjectFiles', () => {
  it('matches a plain query on the path, case-insensitively, names first', async () => {
    const root = await project()
    const { matches, truncated } = await searchProjectFiles(root, 'DEEP')
    expect(truncated).toBe(false)
    expect(matches.map((m) => m.path)).toEqual(['src/deep', 'src/deep/b.ts'])
    expect(matches[0]).toMatchObject({ type: 'dir' })
    expect(matches[1]).toMatchObject({ type: 'file', size: 19 })
  })

  it('treats * and ? as a glob that also matches the bare name', async () => {
    const root = await project()
    expect((await searchProjectFiles(root, '*.ts')).matches.map((m) => m.path)).toEqual(['src/a.ts', 'src/deep/b.ts'])
    expect((await searchProjectFiles(root, 'src/**/*.ts')).matches.map((m) => m.path)).toEqual(['src/a.ts', 'src/deep/b.ts'])
    expect((await searchProjectFiles(root, 'a?.ts')).matches).toEqual([])
  })

  it('searches under the same ignore rules as the context', async () => {
    const root = await withSecrets()
    expect((await searchProjectFiles(root, 'env')).matches).toEqual([{ path: '.env.example', type: 'file', size: 6 }])
    expect((await searchProjectFiles(root, 'lib')).matches.map((m) => m.path)).toEqual([])
    expect((await searchProjectFiles(root, 'lib', { disabledDefaults: ['vendor/'] })).matches.map((m) => m.path)).toEqual(['vendor/lib.js'])
    expect((await searchProjectFiles(root, 'a', { exclude: ['src'] })).matches.map((m) => m.path)).not.toContain('src/a.ts')
    expect((await searchProjectFiles(root, '.env', undefined, ['*.pem'])).matches.map((m) => m.path)).toContain('.env')
  })

  it('returns nothing for an empty query, caps the list, and refuses bad input', async () => {
    const root = await project()
    expect(await searchProjectFiles(root, '   ')).toEqual({ matches: [], truncated: false })
    for (let i = 0; i < 6; i++) await writeFile(join(root, `n${i}.txt`), 'x')
    const capped = await searchProjectFiles(root, 'n', {}, undefined, 4)
    expect(capped.matches).toHaveLength(4)
    expect(capped.truncated).toBe(true)
    await expect(searchProjectFiles(root, 42)).rejects.toThrow(/Invalid search/)
    await expect(searchProjectFiles(root, 'x'.repeat(201))).rejects.toThrow(/Invalid search/)
    await expect(searchProjectFiles('/definitely/not/here', 'a')).rejects.toThrow(/not found/)
  })

  it('never follows a symlink out of the project', async () => {
    const root = await project()
    const outside = await tempDir()
    await writeFile(join(outside, 'secret.txt'), 'x')
    await symlink(outside, join(root, 'link'))
    expect((await searchProjectFiles(root, 'secret')).matches).toEqual([])
  })
})

describe('writeArtifact', () => {
  it('creates and overwrites files inside the project', async () => {
    const root = await project()
    expect(await writeArtifact(root, { file: 'new/dir/x.ts', content: '1' })).toMatchObject({ created: true })
    expect(await writeArtifact(root, { file: 'new/dir/x.ts', content: '2' })).toMatchObject({ created: false })
    expect(await readFile(join(root, 'new/dir/x.ts'), 'utf8')).toBe('2')
  })

  it('refuses traversal, absolute paths and symlink escapes', async () => {
    const root = await project()
    const outside = await tempDir()
    await symlink(outside, join(root, 'escape'))
    await expect(writeArtifact(root, { file: '../x.ts', content: '' })).rejects.toThrow(/unsafe/)
    await expect(writeArtifact(root, { file: '/tmp/x.ts', content: '' })).rejects.toThrow(/unsafe/)
    await expect(writeArtifact(root, { file: 'escape/x.ts', content: 'no' })).rejects.toThrow(/outside/)
    await expect(writeArtifact(undefined, { file: 'a.ts', content: '' })).rejects.toThrow(/project folder/)
  })
})
