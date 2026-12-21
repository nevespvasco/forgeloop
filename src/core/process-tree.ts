import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { sep } from 'node:path'

/**
 * Finding the processes a command left behind (ADR-0169). A process group is not enough: a test runner starts its servers in a group
 * or a session of their own, so a signal to the command's group never reaches them and they keep their ports after the run is gone.
 *
 * Three ways to find them, all read-only and all limited to what this user may see:
 *   - below a process, by parent links (only while the parents are alive: an orphan belongs to pid 1);
 *   - by a marker in the environment the command was started with, which every child inherits and which survives the parents;
 *   - by working folder, for what an earlier run or an earlier version of the app left in a folder the app owns.
 *
 * Nothing here ever throws: a list that cannot be read is an empty list, and the caller stops what it can.
 */

const PS = '/bin/ps'
const LSOF = '/usr/sbin/lsof'
const TOOL_TIMEOUT_MS = 3000
const TOOL_OUTPUT_LIMIT = 8 * 1024 * 1024
/** How many processes one sweep may stop. Far more than a test run starts; a bug that matched everything stops here. */
export const MAX_REAPED = 200

const isPid = (n: number): boolean => Number.isInteger(n) && n > 1

const procPids = (): number[] => {
  try {
    return readdirSync('/proc')
      .filter((name) => /^\d+$/.test(name))
      .map(Number)
      .filter(isPid)
  } catch {
    return []
  }
}

const tool = (file: string, args: string[]): string => {
  try {
    return execFileSync(file, args, { encoding: 'utf8', timeout: TOOL_TIMEOUT_MS, maxBuffer: TOOL_OUTPUT_LIMIT, stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' } })
  } catch {
    return ''
  }
}

/** `pid ppid` lines, as `ps -A -o pid=,ppid=` prints them. */
export function parseParentLines(text: string): Map<number, number> {
  const parents = new Map<number, number>()
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line)
    if (!match) continue
    const pid = Number(match[1])
    if (isPid(pid)) parents.set(pid, Number(match[2]))
  }
  return parents
}

/** The parent of every process: from `/proc` on Linux, from `ps` elsewhere. */
export function processParents(platform: NodeJS.Platform = process.platform): Map<number, number> {
  if (platform !== 'linux') return parseParentLines(tool(PS, ['-A', '-o', 'pid=,ppid=']))
  const parents = new Map<number, number>()
  for (const pid of procPids()) {
    try {
      // `pid (name) state ppid …`: the name may hold spaces and brackets, so read after the last one.
      const stat = readFileSync(`/proc/${pid}/stat`, 'latin1')
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/)[1])
      if (Number.isInteger(ppid)) parents.set(pid, ppid)
    } catch {
      /* it ended while we were reading */
    }
  }
  return parents
}

/** Every process below `root` in `parents`, nearest first. Never `root` itself, never this process. */
export function descendantsOf(root: number, parents: ReadonlyMap<number, number> = processParents()): number[] {
  const children = new Map<number, number[]>()
  for (const [pid, ppid] of parents) children.set(ppid, [...(children.get(ppid) ?? []), pid])
  const found: number[] = []
  const seen = new Set<number>([root])
  const queue = [root]
  while (queue.length > 0 && found.length < MAX_REAPED) {
    for (const pid of children.get(queue.shift() as number) ?? []) {
      if (seen.has(pid) || pid === process.pid) continue
      seen.add(pid)
      found.push(pid)
      queue.push(pid)
    }
  }
  return found
}

/** The processes whose environment holds exactly `NAME=value`. `ps -E` lines (macOS) are matched on the whole word. */
export function processesMarked(marker: string, platform: NodeJS.Platform = process.platform): number[] {
  if (!/^[A-Z0-9_]+=[A-Za-z0-9_-]{8,}$/.test(marker)) return []
  if (platform === 'linux') {
    return procPids().filter((pid) => {
      if (pid === process.pid) return false
      try {
        return readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').includes(marker)
      } catch {
        return false // another user's, or it ended
      }
    })
  }
  return markedInPsLines(tool(PS, ['-A', '-E', '-ww', '-o', 'pid=,command=']), marker)
}

/** `pid command…` lines, as `ps -E` prints them: the pids of those with a word of the environment that `matches`. */
const pidsOfPsLines = (text: string, matches: (word: string) => boolean): number[] => {
  const found: number[] = []
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s(.*)$/.exec(line)
    if (!match) continue
    const pid = Number(match[1])
    if (isPid(pid) && pid !== process.pid && (match[2] as string).split(/\s+/).some(matches)) found.push(pid)
  }
  return found
}

/** The pids of the lines that carry the marker as a word of its own. */
export const markedInPsLines = (text: string, marker: string): number[] => pidsOfPsLines(text, (word) => word === marker)

/** The pids of the lines with a word that starts with `NAME=`. */
export const namedInPsLines = (text: string, name: string): number[] => pidsOfPsLines(text, (word) => word.startsWith(`${name}=`))

const inside = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`)

/** `p<pid>` and `n<path>` lines, as `lsof -a -d cwd -Fpn` prints them: the pids whose working folder is inside `folder`. */
export function pidsInLsofLines(text: string, folder: string): number[] {
  const found: number[] = []
  let pid: number | undefined
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && pid !== undefined && isPid(pid) && pid !== process.pid && inside(line.slice(1), folder)) found.push(pid)
  }
  return found
}

/**
 * The processes whose working folder is `folder` or below it. `folder` must be an absolute real path the caller owns: this is asked
 * only about the app's own worktrees, never about a project folder a person works in.
 */
export function processesIn(folder: string, platform: NodeJS.Platform = process.platform): number[] {
  if (!folder.startsWith(sep) || folder === sep || folder.includes('\0')) return []
  if (platform !== 'linux') return pidsInLsofLines(tool(LSOF, ['-a', '-d', 'cwd', '-Fpn']), folder)
  return procPids().filter((pid) => {
    if (pid === process.pid) return false
    try {
      // A folder that was removed under a process reads as `<path> (deleted)`.
      return inside(readlinkSync(`/proc/${pid}/cwd`).replace(/ \(deleted\)$/, ''), folder)
    } catch {
      return false
    }
  })
}

const NAME = /^[A-Z][A-Z0-9_]{2,63}$/

/**
 * What a command of the app left running in `folder`: the processes that work there or below and carry a variable called `name` in
 * their environment, whatever its value. Both must hold, so a person's own shell, editor or server in that folder is never matched.
 */
export function leftoversIn(folder: string, name: string, platform: NodeJS.Platform = process.platform): number[] {
  if (!NAME.test(name)) return []
  const there = processesIn(folder, platform)
  if (there.length === 0) return []
  if (platform === 'linux') {
    return there.filter((pid) => {
      try {
        return readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').some((entry) => entry.startsWith(`${name}=`))
      } catch {
        return false
      }
    })
  }
  const carrying = new Set(namedInPsLines(tool(PS, ['-A', '-E', '-ww', '-o', 'pid=,command=']), name))
  return there.filter((pid) => carrying.has(pid))
}

/** Sends `signal` to each pid. A process that is already gone, or not ours, is skipped. Returns those the signal reached. */
export function signalEach(pids: readonly number[], signal: NodeJS.Signals): number[] {
  const reached: number[] = []
  for (const pid of [...new Set(pids)].slice(0, MAX_REAPED)) {
    if (!isPid(pid) || pid === process.pid || pid === process.ppid) continue
    try {
      process.kill(pid, signal)
      reached.push(pid)
    } catch {
      /* gone, or not ours */
    }
  }
  return reached
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Ends these processes: SIGTERM, then SIGKILL for those still there after `graceMs`. Resolves with the pids it asked to stop, once
 * none is left or the grace is over.
 */
export async function stopProcesses(pids: readonly number[], graceMs = 2000): Promise<number[]> {
  const asked = signalEach(pids, 'SIGTERM')
  if (asked.length === 0) return []
  const until = Date.now() + graceMs
  while (Date.now() < until && asked.some(alive)) await new Promise((resolve) => setTimeout(resolve, 50))
  signalEach(asked.filter(alive), 'SIGKILL')
  return asked
}
