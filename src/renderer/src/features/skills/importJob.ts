import type { SkillImportChoice, SkillImportChoices, SkillImportPreview } from '@shared/skills'
import { api } from '../../api'
import { errorMessage } from '../../lib/errors'
import { navigate } from '../../lib/router'
import { confirm } from '../../state/confirm'
import { hotSingleton, hotStore } from '../../state/hot'
import { toast, useToasts } from '../../state/toasts'
import { saveChoice, saveChoices, summarizeOutcomes } from './importChoices'

export type RowState = { status: 'saving' | 'saved' | 'failed' | 'skipped'; error?: string }

/**
 * The skill import, kept outside the Skills screen so it survives leaving it: the link, the list found, each row's state and a
 * running "Save all" with its progress and Stop. Coming back shows where it is.
 */
interface ImportJobState {
  url: string
  finding: boolean
  error?: string
  choices?: SkillImportChoices
  rows: Record<string, RowState>
  batch?: { done: number; total: number }
  /** How many Skills screens are showing this job. Questions that need a person wait while there are none. */
  attached: number
  /** Bumped whenever something was saved, so a showing screen reloads its listing. */
  savedVersion: number
  /** Set by the finished toast's "Review pack": the repository the screen should open for review. */
  reviewRepo?: string
  setUrl(url: string): void
  setRow(path: string, state: RowState | undefined): void
  attach(): () => void
  /** Looks the link up. Returns a single skill's preview to show; a list is kept in the job. */
  find(target: string): Promise<SkillImportPreview | undefined>
  saveOne(choice: SkillImportChoice): Promise<void>
  saveAll(): Promise<void>
  stop(): void
  clearReview(): void
}

const control = hotSingleton(import.meta.hot, 'skills.importJob.control', () => ({ stop: undefined as AbortController | undefined, waiting: [] as (() => void)[] }))

const replaceAsk = (p: { name: string; replaces?: { commit: string } }) =>
  confirm({
    title: `Replace “${p.name}”?`,
    message: `An imported skill named “${p.name}” already exists (commit ${p.replaces?.commit.slice(0, 7) ?? ''}). Saving replaces it and resets its trust.`,
    confirmLabel: 'Replace',
    danger: true
  })

export const useImportJob = hotStore<ImportJobState>(import.meta.hot, 'skills.importJob', (set, get) => {
  /** A question for a person is asked when a Skills screen is showing; until then the import waits. */
  const whenAttached = async (): Promise<void> => {
    if (get().attached > 0) return
    await new Promise<void>((resolve) => control.waiting.push(resolve))
  }
  const setRow = (path: string, state: RowState | undefined): void =>
    set((s) => {
      const rows = { ...s.rows }
      if (state) rows[path] = state
      else delete rows[path]
      return { rows }
    })
  const saved = (): void => set((s) => ({ savedVersion: s.savedVersion + 1 }))

  return {
    url: '',
    finding: false,
    rows: {},
    attached: 0,
    savedVersion: 0,
    setUrl: (url) => set({ url }),
    setRow,
    attach: () => {
      set((s) => ({ attached: s.attached + 1 }))
      for (const resume of control.waiting.splice(0)) resume()
      return () => set((s) => ({ attached: Math.max(0, s.attached - 1) }))
    },
    find: async (target) => {
      set({ finding: true, error: undefined, choices: undefined, rows: {} })
      try {
        const result = await api.skills.previewImport(target)
        if ('choices' in result) {
          set({ choices: result })
          return undefined
        }
        return result
      } catch (e) {
        set({ error: errorMessage(e) })
        return undefined
      } finally {
        set({ finding: false })
      }
    },
    saveOne: async (choice) => {
      setRow(choice.path, { status: 'saving' })
      const outcome = await saveChoice(api.skills, choice, { confirmReplace: replaceAsk })
      if (outcome.status === 'saved') {
        setRow(choice.path, { status: 'saved' })
        toast.success('Skill imported', `${outcome.name} · review it, then trust it to use it`)
        saved()
      } else if (outcome.status === 'skipped') setRow(choice.path, undefined)
      else setRow(choice.path, { status: 'failed', error: outcome.error })
    },
    saveAll: async () => {
      const { choices, rows } = get()
      if (!choices || get().batch) return
      const done = new Set(Object.entries(rows).filter(([, r]) => r.status === 'saved').map(([path]) => path))
      const count = choices.choices.length - done.size
      if (count === 0) return
      const ok = await confirm({
        title: `Save ${count} skill${count === 1 ? '' : 's'}?`,
        message: `From ${choices.repo} at commit ${choices.commit.slice(0, 7)}. They are saved untrusted: review and trust each one before a step can use it. An imported skill with the same name is replaced and loses its trust.`,
        confirmLabel: `Save ${count}`
      })
      if (!ok) return
      const stop = new AbortController()
      control.stop = stop
      set({ batch: { done: 0, total: count } })
      // One toast follows the work on every screen, then is replaced by the result.
      const progress = useToasts.getState().push({ kind: 'loading', title: `Importing ${count} skill${count === 1 ? '' : 's'}…`, message: choices.repo })
      const outcomes = await saveChoices(api.skills, choices.choices, {
        signal: stop.signal,
        skip: done,
        confirmReplace: async (p) => {
          await whenAttached()
          return replaceAsk(p)
        },
        onProgress: (path, outcome, finished, total) => {
          set({ batch: { done: finished, total } })
          useToasts.getState().update(progress, { title: `Importing skills… ${finished} of ${total}`, message: choices.repo })
          if (outcome === 'saving') setRow(path, { status: 'saving' })
          else setRow(path, outcome.status === 'saved' ? { status: 'saved' } : outcome.status === 'failed' ? { status: 'failed', error: outcome.error } : undefined)
        }
      })
      control.stop = undefined
      set({ batch: undefined })
      useToasts.getState().dismiss(progress)
      const summary = summarizeOutcomes(outcomes.values())
      const failed = [...outcomes.values()].some((o) => o.status === 'failed')
      const reviewPack = {
        label: 'Review pack',
        run: () => {
          set({ reviewRepo: choices.repo })
          navigate({ page: 'settings', section: 'skills' })
        }
      }
      if (failed) useToasts.getState().push({ kind: 'warning', title: stop.signal.aborted ? 'Stopped' : 'Some skills could not be imported', message: summary, action: reviewPack })
      else useToasts.getState().push({ kind: 'success', title: stop.signal.aborted ? 'Stopped' : 'Skills imported', message: `${summary} · review each one, then trust it to use it`, durationMs: 9000, action: reviewPack })
      if (outcomes.size > 0) saved()
    },
    stop: () => control.stop?.abort(),
    clearReview: () => set({ reviewRepo: undefined })
  }
})
