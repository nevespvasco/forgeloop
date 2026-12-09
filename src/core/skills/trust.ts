import { z } from 'zod'
import type { SkillSource } from '@shared/skills'
import { readJson, writeJson } from '../store/fs-util'

const EntrySchema = z.object({ key: z.string(), sha256: z.string(), trustedAt: z.number() })
const FileSchema = z.array(EntrySchema)

/** `source|scope|name`. Project skills are scoped by the project's real path, so trusting one repo's skill says nothing about another's. */
export const trustKey = (source: SkillSource, scope: string, name: string): string => `${source}|${scope}|${name}`

/** Which exact content (hash) of which skill the user has trusted. Local only; never exported, never imported. */
export class SkillTrustStore {
  constructor(private readonly file: string) {}

  private async all(): Promise<z.infer<typeof FileSchema>> {
    const parsed = FileSchema.safeParse((await readJson(this.file).catch(() => undefined)) ?? [])
    return parsed.success ? parsed.data : []
  }

  async isTrusted(key: string, sha256: string): Promise<boolean> {
    return (await this.all()).some((e) => e.key === key && e.sha256 === sha256)
  }

  async trust(key: string, sha256: string): Promise<void> {
    await writeJson(this.file, [...(await this.all()).filter((e) => e.key !== key), { key, sha256, trustedAt: Date.now() }])
  }

  /** Trusts many at once with a single write. */
  async trustMany(entries: readonly { key: string; sha256: string }[]): Promise<void> {
    if (entries.length === 0) return
    const keys = new Set(entries.map((e) => e.key))
    const now = Date.now()
    await writeJson(this.file, [...(await this.all()).filter((e) => !keys.has(e.key)), ...entries.map((e) => ({ key: e.key, sha256: e.sha256, trustedAt: now }))])
  }

  async clear(key: string): Promise<void> {
    const all = await this.all()
    if (all.some((e) => e.key === key)) await writeJson(this.file, all.filter((e) => e.key !== key))
  }
}
