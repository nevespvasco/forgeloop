/**
 * Extract "proposed file" artifacts from model output.
 *
 * A fenced code block is an artifact when it names its target file in one of these ways:
 *   ```ts file=src/a.ts          (also path=, title=, filename=)
 *   ```ts src/a.ts               (bare path token with a directory or extension)
 *   first line comment:  // file: src/a.ts   # file: a.py   <!-- file: a.html -->   /* file: a.css *\/
 * Blocks without a target are ordinary code samples and are ignored.
 */
import { isSafeRelativePath, languageFromPath, normalizeRelativePath } from './paths'

/** What to tell a model so its proposed files are picked up as artifacts (and what a read-only CLI is told instead of editing). */
export const FILE_PROPOSAL_RULE =
  'When you propose file contents, put each file in its own fenced code block whose info string names the path, for example ```ts file=src/example.ts, and include the complete new file content.'

export interface ExtractedArtifact {
  file: string
  language: string
  content: string
}

const FENCE_OPEN = /^(\s*)(`{3,}|~{3,})\s*([^\n]*)$/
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

export function extractArtifacts(markdown: string): ExtractedArtifact[] {
  const lines = markdown.split('\n')
  const result: ExtractedArtifact[] = []
  let i = 0
  while (i < lines.length) {
    const open = FENCE_OPEN.exec(lines[i] as string)
    if (!open) {
      i++
      continue
    }
    const fence = open[2] as string
    const info = (open[3] as string).trim()
    const body: string[] = []
    i++
    while (i < lines.length) {
      const line = lines[i] as string
      const trimmed = line.trim()
      if (trimmed.startsWith(fence[0] as string) && /^(`+|~+)$/.test(trimmed) && trimmed.length >= fence.length) break
      body.push(line)
      i++
    }
    i++ // skip closing fence

    const parsed = pathFromInfo(info)
    let file = parsed.file
    if (!file && body.length > 0) {
      const marker = MARKER_LINE.exec(body[0] as string)
      if (marker) {
        file = marker[1]
        body.shift()
      }
    }
    if (!file) continue
    const normalized = normalizeRelativePath(file)
    if (!isSafeRelativePath(normalized)) continue
    result.push({
      file: normalized,
      language: parsed.language || languageFromPath(normalized),
      content: body.join('\n') + '\n'
    })
  }
  // Last block wins when the same file is proposed twice.
  const byFile = new Map<string, ExtractedArtifact>()
  for (const artifact of result) byFile.set(artifact.file, artifact)
  return [...byFile.values()]
}
