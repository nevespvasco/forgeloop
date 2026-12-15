/**
 * Extract "proposed file" artifacts from model output.
 *
 * A fenced code block is an artifact when it names its target file in one of these ways:
 *   ```ts file=src/a.ts          (also path=, title=, filename=)
 *   ```ts src/a.ts               (bare path token with a directory or extension)
 *   first line comment:  // file: src/a.ts   # file: a.py   <!-- file: a.html -->   /* file: a.css *\/
 * Blocks without a target are ordinary code samples and are ignored.
 */
import { scanFences, type FenceBlock } from './fences'
import { isSafeRelativePath, languageFromPath, normalizeRelativePath } from './paths'

/** What to tell a model so its proposed files are picked up as artifacts (and what a read-only CLI is told instead of editing). */
export const FILE_PROPOSAL_RULE =
  'When you propose file contents, put each file in its own fenced code block whose info string names the path, for example ```ts file=src/example.ts, and include the complete new file content. If the file itself contains fenced code blocks, open its block with a longer fence than any inside it (for example ````md file=docs/x.md).'

/** The name under which a fix step reads files that were proposed but not written: `{{steps.file-notes.output}}` (ADR-0114). Not a step. */
export const FILE_NOTES_ID = 'file-notes'

export interface ExtractedArtifact {
  file: string
  language: string
  content: string
  /** Set when the answer ended before the block's closing fence: the file is probably cut short and must not be applied. */
  incomplete?: 'unclosed'
}

const MARKER_LINE =
  /^\s*(?:\/\/|#|--|<!--|\/\*)\s*(?:file|path|filename)\s*[:=]\s*(\S+?)\s*(?:-->|\*\/)?\s*$/i

function pathFromInfo(info: string): { file?: string; language: string } {
  const tokens = info.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []
  let language = ''
  let file: string | undefined
  for (const raw of tokens) {
    const token = raw.replace(/^["']|["']$/g, '')
    const keyed = /^(?:file|path|filename|title)=(.+)$/i.exec(raw)
    if (keyed) {
      file = (keyed[1] as string).replace(/^["']|["']$/g, '')
    } else if (!language && /^[\w+#-]+$/.test(token) && !token.includes('.')) {
      language = token
    } else if (!file && /[./]/.test(token) && !token.includes('=')) {
      file = token
    }
  }
  return { file, language }
}

/** The file a fenced block proposes, its language and its content lines, or undefined for an ordinary code sample. */
function blockTarget(block: FenceBlock): { file: string; language: string; body: string[] } | undefined {
  const body = block.body === '' ? [] : block.body.split('\n')
  const parsed = pathFromInfo(block.info)
  let file = parsed.file
  if (!file && body.length > 0) {
    const marker = MARKER_LINE.exec(body[0] as string)
    if (marker) {
      file = marker[1]
      body.shift()
    }
  }
  if (!file) return undefined
  const normalized = normalizeRelativePath(file)
  if (!isSafeRelativePath(normalized)) return undefined
  return { file: normalized, language: parsed.language || languageFromPath(normalized), body }
}

export function extractArtifacts(markdown: string): ExtractedArtifact[] {
  const result: ExtractedArtifact[] = []
  for (const block of scanFences(markdown)) {
    const target = blockTarget(block)
    if (!target) continue
    result.push({
      file: target.file,
      language: target.language,
      content: target.body.join('\n') + '\n',
      ...(block.closed ? {} : { incomplete: 'unclosed' as const })
    })
  }
  // Last block wins when the same file is proposed twice.
  const byFile = new Map<string, ExtractedArtifact>()
  for (const artifact of result) byFile.set(artifact.file, artifact)
  return [...byFile.values()]
}

/**
 * The text with every proposed file taken out: each such block becomes one line naming the file. Ordinary code samples stay.
 * Uses the same reading of fences as `extractArtifacts`, so what counts as a file here is exactly what is applied.
 */
export function stripArtifacts(markdown: string): string {
  const blocks = scanFences(markdown).filter((block) => blockTarget(block) !== undefined)
  if (blocks.length === 0) return markdown
  const lines = markdown.split('\n')
  const out: string[] = []
  let next = 0
  for (const block of blocks) {
    out.push(...lines.slice(next, block.start))
    out.push(`[proposed file: ${(blockTarget(block) as { file: string }).file}]`)
    next = block.end + 1
  }
  out.push(...lines.slice(next))
  return out.join('\n')
}
