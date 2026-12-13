import { z } from 'zod'
import { FailureRecordSchema, type FailureRecord } from '@shared/domain'
import type { FailureStorePort } from '../failures'
import { readJson, writeJson } from './fs-util'

const FileSchema = z.array(FailureRecordSchema)

/** `failures.json`: the whole ledger in one file, changed one change at a time through the atomic writer. Machine-local, never exported. */
export class FailureStore implements FailureStorePort {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private readonly file: string) {}

  private async all(): Promise<FailureRecord[]> {
    const parsed = FileSchema.safeParse((await readJson(this.file).catch(() => undefined)) ?? [])
    return parsed.success ? parsed.data : []
  }

  list(): Promise<FailureRecord[]> {
    return this.all().then((all) => all.sort((a, b) => b.at - a.at))
  }

  update(change: (all: FailureRecord[]) => FailureRecord[]): Promise<void> {
    const next = this.chain.then(async () => writeJson(this.file, change(await this.all())))
    this.chain = next.catch(() => undefined)
    return next
  }
}
