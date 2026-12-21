import { spawn } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { descendantsOf, leftoversIn, markedInPsLines, namedInPsLines, parseParentLines, pidsInLsofLines, processParents, processesIn, processesMarked, signalEach, stopProcesses } from '../src/core/process-tree'
import { tempDir } from './helpers'

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const idle = (cwd: string, env: NodeJS.ProcessEnv = {}) => {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e3)'], { cwd, env: { PATH: process.env.PATH, ...env }, detached: true, stdio: 'ignore' })
  child.unref()
  return child.pid as number
}
const settle = () => new Promise((r) => setTimeout(r, 300))

describe('reading what the system prints (ADR-0169)', () => {
  it('reads parent links and walks below a process, nearest first, never above it', () => {
    const parents = parseParentLines('  10     1\n  11    10\n 12 11\n13 1\nnot a line\n 14 12 extra\n')
    expect([...parents]).toEqual([[10, 1], [11, 10], [12, 11], [13, 1]])
    expect(descendantsOf(10, parents)).toEqual([11, 12])
    expect(descendantsOf(13, parents)).toEqual([])
    // A loop in a corrupt list ends.
    expect(descendantsOf(1, new Map([[2, 3], [3, 2]]))).toEqual([])
  })

  it('finds a mark only as a word of its own', () => {
    const lines = ' 21 node server.js FORGELOOP_COMMAND_ID=abcdef0123456789 HOME=/h\n 22 sh -c echo XFORGELOOP_COMMAND_ID=abcdef0123456789\n 23 node other FORGELOOP_COMMAND_ID=abcdef0123456789zz\n'
    expect(markedInPsLines(lines, 'FORGELOOP_COMMAND_ID=abcdef0123456789')).toEqual([21])
    expect(namedInPsLines(lines, 'FORGELOOP_COMMAND_ID')).toEqual([21, 23])
  })

  it('finds working folders inside a folder, and not beside it', () => {
    const lines = 'p31\nn/data/worktrees/p1/task-a\np32\nn/data/worktrees/p1/task-a/web\np33\nn/data/worktrees/p1/task-ab\np34\nn/home/me\n'
    expect(pidsInLsofLines(lines, '/data/worktrees/p1/task-a')).toEqual([31, 32])
  })

  it('refuses a mark, a name or a folder that is not what it expects', () => {
    expect(processesMarked('HOME=/home')).toEqual([])
    expect(processesMarked('lower=abcdefgh')).toEqual([])
    expect(leftoversIn('/tmp', 'a b')).toEqual([])
    expect(processesIn('/')).toEqual([])
    expect(processesIn('relative/path')).toEqual([])
  })

  it('never signals this process, its parent or pid 1', () => {
    expect(signalEach([process.pid, process.ppid, 1, 0, -5], 'SIGTERM')).toEqual([])
  })
})

describe.skipIf(process.platform === 'win32')('finding and stopping real processes (ADR-0169)', () => {
  it('lists what is below this process', async () => {
    const pid = idle(await tempDir())
    await settle()
    expect(descendantsOf(process.pid, processParents())).toContain(pid)
    await stopProcesses([pid], 500)
    expect(alive(pid)).toBe(false)
  })

  it.skipIf(process.platform !== 'linux')('finds a process by the mark in its environment, and no other', async () => {
    const cwd = await tempDir()
    const marked = idle(cwd, { FORGELOOP_COMMAND_ID: 'testmark00000001' })
    const other = idle(cwd, { FORGELOOP_COMMAND_ID: 'testmark00000002' })
    await settle()
    expect(processesMarked('FORGELOOP_COMMAND_ID=testmark00000001')).toEqual([marked])
    await stopProcesses([marked, other], 500)
  })

  it.skipIf(process.platform !== 'linux')('takes only what a command left in a folder: marked and working there', async () => {
    const inside = await realpath(await tempDir())
    const elsewhere = await realpath(await tempDir())
    const leftover = idle(inside, { FORGELOOP_COMMAND_ID: 'testmark00000003' })
    const persons = idle(inside) // a person's own shell or editor in the worktree: no mark
    const away = idle(elsewhere, { FORGELOOP_COMMAND_ID: 'testmark00000003' })
    await settle()
    expect(processesIn(inside).sort()).toEqual([leftover, persons].sort())
    expect(leftoversIn(inside, 'FORGELOOP_COMMAND_ID')).toEqual([leftover])
    expect(await stopProcesses(leftoversIn(inside, 'FORGELOOP_COMMAND_ID'), 500)).toEqual([leftover])
    expect(alive(leftover)).toBe(false)
    expect(alive(persons)).toBe(true)
    expect(alive(away)).toBe(true)
    await stopProcesses([persons, away], 500)
  })

  it('uses SIGKILL on what ignores SIGTERM', async () => {
    const cwd = await tempDir()
    const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1e3)"], { cwd, detached: true, stdio: 'ignore' })
    child.unref()
    await settle()
    await stopProcesses([child.pid as number], 300)
    await settle()
    expect(alive(child.pid as number)).toBe(false)
  })
})
