import { lastFencedBlock } from './verification'

/**
 * What the planning step hands on besides its prose (ADR-0159): the end-to-end specs that cover the screens a change touches, and the
 * choices it made for the person. The plan is model text, so it is hostile: a spec is a safe relative path or nothing, every line is capped
 * and stripped of control characters, and nothing in it is ever a command or a template.
 */

export const BUILD_PLAN_BLOCK = 'build-plan'
const MAX_SPECS = 20
const MAX_DECISIONS = 5
const MAX_ROUTES = 5
const SAFE_ROUTE = /^\/(?:[\w@+.~-]+(?:\/[\w@+.~-]+)*)?\/?$/
const MAX_CHARS = 300
const SAFE_SPEC = /^(?![-.])(?:[\w@+-]+\/)*[\w@+.-]+\.[cm]?[jt]sx?$/

export interface BuildPlan {
  e2eSpecs: string[]
  decisions: string[]
  /** Pages of the running app the change touches, to capture (ADR-0168): relative paths only. */
  routes: string[]
}

/** A path on the app itself: starts with one slash, plain segments, no `..`, no query, no fragment, no host. */
export const isSafeRoute = (route: string): boolean => route.length <= 100 && SAFE_ROUTE.test(route) && !route.split('/').some((s) => s === '..' || s === '.')

const clean = (text: string): string => text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS)

/** A safe relative path to a spec file: no `..`, no leading dash or dot in any segment, no absolute path, no spaces. */
export const isSafeSpecPath = (path: string): boolean => path.length <= 200 && SAFE_SPEC.test(path) && path.split('/').every((segment) => segment !== '..' && !segment.startsWith('-') && !segment.startsWith('.'))

export function parseBuildPlan(output: string): BuildPlan {
  const empty: BuildPlan = { e2eSpecs: [], decisions: [], routes: [] }
  const block = lastFencedBlock(output, BUILD_PLAN_BLOCK)
  if (block === undefined) return empty
  let parsed: unknown
  try {
    parsed = JSON.parse(block)
  } catch {
    return empty
  }
  if (!parsed || typeof parsed !== 'object') return empty
  const body = parsed as { e2eSpecs?: unknown; decisions?: unknown; routes?: unknown }
  const specs = Array.isArray(body.e2eSpecs) ? body.e2eSpecs.slice(0, MAX_SPECS * 2).filter((x): x is string => typeof x === 'string' && isSafeSpecPath(x)) : []
  const decisions = Array.isArray(body.decisions) ? body.decisions.slice(0, MAX_DECISIONS).filter((x): x is string => typeof x === 'string').map(clean).filter(Boolean) : []
  const routes = Array.isArray(body.routes) ? body.routes.slice(0, MAX_ROUTES * 2).filter((x): x is string => typeof x === 'string' && isSafeRoute(x)) : []
  return { e2eSpecs: [...new Set(specs)].slice(0, MAX_SPECS), decisions, routes: [...new Set(routes)].slice(0, MAX_ROUTES) }
}
