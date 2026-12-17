import { z } from 'zod'
import { ScoreRecordSchema, type ScoreRecord } from '@shared/domain'
import type { ScoreStorePort } from '../scoring'
import { readJson, writeJson } from './fs-util'

const FileSchema = z.array(ScoreRecordSchema)

/** `scores.json` (ADR-0147): every score in one file, changed one change at a time through the atomic writer. Machine-local, never exported. */
export class ScoreStore implements ScoreStorePort {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private readonly file: string) {}

  private async all(): Promise<ScoreRecord[]> {
    const parsed = FileSchema.safeParse((await readJson(this.file).catch(() => undefined)) ?? [])
    return parsed.success ? parsed.data : []
  }

  list(): Promise<ScoreRecord[]> {
    return this.all().then((all) => all.sort((a, b) => b.at - a.at))
  }

  update(change: (all: ScoreRecord[]) => ScoreRecord[]): Promise<void> {
    const next = this.chain.then(async () => writeJson(this.file, change(await this.all())))
    this.chain = next.catch(() => undefined)
    return next
  }
}
