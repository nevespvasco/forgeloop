import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { delimiter, isAbsolute } from 'node:path'
import { AppError } from './errors'
import { descendantsOf, processesMarked, signalEach, stopProcesses } from './process-tree'
import { searchPath } from './providers/executable'

/** Output kept from a command (the tail, because that is where test failures and errors are). */
export const COMMAND_OUTPUT_LIMIT = 200 * 1024

export interface CommandRequest {
  /** Working directory. Must be an existing directory. */
  cwd: string
  timeoutMs: number
  signal: AbortSignal
  /** Called with merged stdout+stderr as it arrives. Stops being called once ~200 KB has been streamed. */
  onData?: (text: string) => void
  /** Device target: extra environment for the child. Only `DEVICE_ENV_KEYS` and `FORGELOOP_*` names are accepted. */
  extraEnv?: Record<string, string>
  /** Device target: absolute folders put in front of PATH (the Android SDK tools). */
  extraPath?: string[]
  /** Device target: a program the shell is started through (e.g. `xvfb-run -a`). The command stays one argv element. */
  wrap?: { file: string; args: string[] }
  /**
   * Device steps: run this program with these arguments instead of `sh -c <command>`. `command` is then only the text
   * shown to the user. Nothing is parsed by a shell, so a value in `args` can never become shell syntax.
   */
  argv?: { file: string; args: string[] }
  /**
   * Nothing the command started may outlive it, even when it ended by itself (ADR-0169): what is left is stopped before this returns.
   * For runs nobody watches, where a server left behind keeps its address and fails the next run. A cancel or a timeout always does this.
   */
  reap?: boolean
}

/** The name of the mark every command's environment carries, so what it started can be found after its parents are gone (ADR-0169). */
export const COMMAND_MARK = 'FORGELOOP_COMMAND_ID'

export interface CommandResult {
  /** `null` when the process was killed by a signal (timeout, cancel). */
  exitCode: number | null
  /** Merged stdout + stderr, tail-capped; starts with a note when earlier output was dropped. */
  output: string
  timedOut: boolean
}

/**
 * Environment variables a command may inherit. Everything else (API keys, tokens, `ELECTRON_*`,
 * proxy credentials...) is dropped, so a command written by a model or imported from a file
 * cannot read secrets out of the app's environment.
 */
const ENV_ALLOW = new Set([
  'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'TZ', 'TMPDIR',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR'
])

export function commandEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const safe: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue
    if (ENV_ALLOW.has(key) || key.startsWith('LC_')) safe[key] = value
  }
  safe.PATH = searchPath(env).join(delimiter)
  safe.TERM = 'dumb'
  safe.NO_COLOR = '1'
  safe.CI = 'true'
  return safe
}

/**
 * What a device target may add to a command's environment. A fixed list, so a lease can never widen the
 * environment to anything secret; `FORGELOOP_*` names are Forgeloop's own and carry no secrets either.
 */
export const DEVICE_ENV_KEYS: ReadonlySet<string> = new Set([
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'PLAYWRIGHT_BROWSERS_PATH',
  'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'ANDROID_SERIAL', 'JAVA_HOME', 'DEVELOPER_DIR', 'SIMULATOR_UDID'
])
const MAX_EXTRA_ENV_CHARS = 4096

/** The command's environment plus the validated device extras. */
export function deviceCommandEnv(request: Pick<CommandRequest, 'extraEnv' | 'extraPath'>, base: NodeJS.ProcessEnv = commandEnv()): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base }
  for (const [key, value] of Object.entries(request.extraEnv ?? {})) {
    if (!DEVICE_ENV_KEYS.has(key) && !/^FORGELOOP_[A-Z0-9_]+$/.test(key)) throw new AppError(`A device target may not set ${key}.`, 'invalid')
    if (value.length > MAX_EXTRA_ENV_CHARS || value.includes('\0')) throw new AppError(`The value of ${key} is not valid.`, 'invalid')
    env[key] = value
  }
  const extra = request.extraPath ?? []
  for (const dir of extra) if (!isAbsolute(dir) || dir.includes(delimiter) || dir.includes('\0')) throw new AppError('A device tool folder must be an absolute path.', 'invalid')
  if (extra.length > 0) env.PATH = [...extra, env.PATH ?? ''].filter(Boolean).join(delimiter)
  return env
}

/** Resolve `cwd` to a real directory or fail with a message the user can act on. */
export async function resolveCommandCwd(cwd: string | undefined): Promise<string> {
  if (!cwd) throw new AppError('This command step needs a project folder. Choose one in Setup → Project.', 'config')
  try {
    const real = await realpath(cwd)
    if (!(await lstat(real)).isDirectory()) throw new Error('not a directory')
    return real
  } catch {
    throw new AppError(`Project folder not found or not a directory: ${cwd}`, 'not-found')
  }
}

/**
 * Run `command` with `sh -c` in its own process group. The command string is passed as a single
 * argv element and is never interpolated by us. Cancelling or timing out kills the whole group, and what the command started in a
 * group or a session of its own (a test runner's servers): found below it while it lives, and by its mark afterwards (ADR-0169).
 */
export async function runCommand(command: string, request: CommandRequest): Promise<CommandResult> {
  if (!command.trim()) throw new AppError('The command is empty.', 'invalid')
  if (command.includes('\0')) throw new AppError('The command contains a NUL byte.', 'invalid')
  const cwd = await resolveCommandCwd(request.cwd)
  if (request.signal.aborted) throw new AppError('Cancelled', 'cancelled')

  const mark = `${COMMAND_MARK}=${randomBytes(12).toString('hex')}`
  const env = { ...deviceCommandEnv(request), [COMMAND_MARK]: mark.slice(COMMAND_MARK.length + 1) }
  const wrap = request.wrap
  if (wrap && (!isAbsolute(wrap.file) || wrap.file.includes('\0') || wrap.args.some((a) => a.includes('\0')))) throw new AppError('The device wrapper is not valid.', 'invalid')
  const argv = request.argv
  if (argv && (!argv.file || argv.file.startsWith('-') || [argv.file, ...argv.args].some((a) => a.includes('\0')))) throw new AppError('The program to run is not valid.', 'invalid')
  const program: [string, string[]] = argv ? [argv.file, argv.args] : ['/bin/sh', ['-c', command]]
  const [file, args] = wrap ? [wrap.file, [...wrap.args, ...[program[0], ...program[1]]]] : program
  const child = spawn(file, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    // Own process group, so cancel/timeout also stops everything the command started.
    detached: true
  })

  let closed = false
  let spawnError: Error | undefined
  child.on('error', (e) => (spawnError = e))
  const exit = new Promise<number | null>((resolve) =>
    child.on('close', (code) => {
      closed = true
      resolve(code)
    })
  )

  const signalGroup = (signal: NodeJS.Signals) => {
    if (closed) return // never signal a pid that may have been recycled
    try {
      if (child.pid !== undefined) process.kill(-child.pid, signal)
    } catch {
      /* group already gone */
    }
  }
  let stopped = false
  const killTree = () => {
    stopped = true
    // Read before the first signal: once a parent is gone, what it started belongs to pid 1 and only the mark finds it.
    const below = child.pid !== undefined && !closed ? descendantsOf(child.pid) : []
    signalGroup('SIGTERM')
    signalEach(below, 'SIGTERM')
    setTimeout(() => {
      signalGroup('SIGKILL')
      signalEach(below, 'SIGKILL')
    }, 2000).unref()
  }
  let timedOut = false
  const onAbort = () => killTree()
  request.signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    killTree()
  }, request.timeoutMs)

  let kept = ''
  let truncated = false
  let streamed = 0
  const append = (text: string) => {
    kept += text
    if (kept.length > COMMAND_OUTPUT_LIMIT * 2) {
      kept = kept.slice(-COMMAND_OUTPUT_LIMIT)
      truncated = true
    }
    if (request.onData && streamed < COMMAND_OUTPUT_LIMIT) {
      streamed += text.length
      request.onData(text)
    }
  }
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', append)
  child.stderr.on('data', append)

  try {
    const code = await exit
    if (spawnError) throw new AppError(`Could not start the command: ${spawnError.message}`, 'config')
    if (kept.length > COMMAND_OUTPUT_LIMIT) {
      kept = kept.slice(-COMMAND_OUTPUT_LIMIT)
      truncated = true
    }
    const note = truncated ? `[… earlier output dropped; showing the last ${COMMAND_OUTPUT_LIMIT / 1024} KB]\n` : ''
    return { exitCode: code, output: note + kept, timedOut }
  } finally {
    clearTimeout(timer)
    request.signal.removeEventListener('abort', onAbort)
    if (!closed) killTree()
    // The command is gone; what it left running is not. Waited for, so the next command finds the addresses free.
    if (stopped || request.reap) await stopProcesses(processesMarked(mark))
  }
}

/** A program that keeps running after `startProcess` returns (a dev server). */
export interface StartedProcess {
  readonly pid: number | undefined
  /** True until the process has closed. */
  readonly running: boolean
  /** The tail of what it printed (stdout and stderr merged), capped at `COMMAND_OUTPUT_LIMIT`. */
  output(): string
  /** Settles when it closes. `code` is `null` when a signal ended it; `error` is set when it could not start. Never rejects. */
  readonly exited: Promise<{ code: number | null; error?: string }>
  /** Ends it and everything it started: SIGTERM to the group, SIGKILL two seconds later. Resolves once it has closed. */
  stop(): Promise<void>
}

export interface StartRequest {
  cwd: string
  /** Called with new output as it arrives (not capped; the caller keeps only what it needs). */
  onData?: (text: string) => void
}

/**
 * Starts a long-running program, in its own process group, as an argument vector (no shell). Unlike `runCommand`, nothing
 * ends it but the caller: `stop()`, which the owner must call. Its environment is the same allow-list a command gets, minus
 * `CI` (a dev server is not a CI job) and with `BROWSER=none`, so it does not open a browser by itself.
 */
export async function startProcess(argv: { file: string; args: string[] }, request: StartRequest): Promise<StartedProcess> {
  if (!argv.file || argv.file.startsWith('-') || [argv.file, ...argv.args].some((a) => a.includes('\0'))) throw new AppError('The program to run is not valid.', 'invalid')
  const cwd = await resolveCommandCwd(request.cwd)
  const env = commandEnv()
  delete env.CI
  env.BROWSER = 'none'
  const child = spawn(argv.file, argv.args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })

  let closed = false
  let spawnError: string | undefined
  let kept = ''
  child.on('error', (e) => (spawnError = e.message))
  const exited = new Promise<{ code: number | null; error?: string }>((resolve) => {
    child.on('close', (code) => {
      closed = true
      resolve(spawnError ? { code, error: spawnError } : { code })
    })
    // A program that cannot start never emits `close` in some Node versions: `error` is then the only signal.
    child.on('error', (e) => {
      if (closed) return
      closed = true
      resolve({ code: null, error: e.message })
    })
  })

  const signalGroup = (signal: NodeJS.Signals) => {
    if (closed) return // never signal a pid that may have been recycled
    try {
      if (child.pid !== undefined) process.kill(-child.pid, signal)
    } catch {
      /* group already gone */
    }
  }
  const append = (text: string) => {
    kept += text
    if (kept.length > COMMAND_OUTPUT_LIMIT * 2) kept = kept.slice(-COMMAND_OUTPUT_LIMIT)
    request.onData?.(text)
  }
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', append)
  child.stderr.on('data', append)

  return {
    pid: child.pid,
    get running() {
      return !closed
    },
    output: () => (kept.length > COMMAND_OUTPUT_LIMIT ? kept.slice(-COMMAND_OUTPUT_LIMIT) : kept),
    exited,
    async stop() {
      if (closed) return
      signalGroup('SIGTERM')
      const force = setTimeout(() => signalGroup('SIGKILL'), 2000)
      force.unref()
      await exited
      clearTimeout(force)
    }
  }
}
