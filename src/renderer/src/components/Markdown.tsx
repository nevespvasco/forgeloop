import { memo, useMemo, useRef, type ReactNode } from 'react'
import { CodeBlock } from '@nevespvasco/dark-ui-kit'
import { highlightLanguage } from '@/lib/codeLanguage'
import { createIncrementalParser, type Block, type Inline } from '@/lib/markdown'
import { CopyButton } from './CopyButton'

function renderInlines(inlines: readonly Inline[]): ReactNode[] {
  return inlines.map((node, i) => {
    switch (node.type) {
      case 'text':
        return node.text
      case 'code':
        return <code key={i} className="md-inline-code">{node.text}</code>
      case 'strong':
        return <strong key={i}>{renderInlines(node.children)}</strong>
      case 'em':
        return <em key={i}>{renderInlines(node.children)}</em>
      case 'link':
        // Links are inert text: nothing in model output should be able to navigate the app.
        return <span key={i} className="md-link" title={node.href}>{renderInlines(node.children)}</span>
    }
  })
}

function renderBlock(block: Block, key: number, streaming = false): ReactNode {
  switch (block.type) {
    case 'heading': {
      const Tag = `h${Math.min(block.level + 1, 6)}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      return <Tag key={key} className={`md-heading md-heading--${block.level}`}>{renderInlines(block.inlines)}</Tag>
    }
    case 'paragraph':
      return <p key={key} className="md-p">{renderInlines(block.inlines)}</p>
    case 'code': {
      // Finished code in a language the kit highlights gets the kit's block; anything still being written, or
      // in another language, keeps the plain one (no re-colouring on every chunk, nothing guessed).
      const language = !streaming && block.closed ? highlightLanguage(block.lang) : undefined
      if (language) {
        const title = block.file ? `${block.file} · ${block.lang}` : block.lang
        return <CodeBlock key={key} code={block.text} language={language} title={title} fluid />
      }
      return (
        <figure key={key} className="md-code">
          <figcaption className="md-code__header">
            <span className="md-code__file">{block.file ?? (block.lang || 'text')}</span>
            {block.file && block.lang ? <span className="md-code__lang">{block.lang}</span> : null}
            <span className="md-code__spacer" />
            <CopyButton text={block.text} label="Copy code" />
          </figcaption>
          <pre className="md-code__pre" tabIndex={0}><code>{block.text}{block.closed || !streaming ? '' : '▍'}</code></pre>
        </figure>
      )
    }
    case 'list': {
      const Tag = block.ordered ? 'ol' : 'ul'
      return (
        <Tag key={key} className="md-list" start={block.ordered ? block.start : undefined}>
          {block.items.map((item, i) => (
            <li key={i}>
              {renderInlines(item.inlines)}
              {item.children.map((child, index) => renderBlock(child, index, streaming))}
            </li>
          ))}
        </Tag>
      )
    }
    case 'quote':
      return <blockquote key={key} className="md-quote">{block.blocks.map((child, index) => renderBlock(child, index, streaming))}</blockquote>
    case 'hr':
      return <hr key={key} className="md-hr" />
    case 'table':
      return (
        <div key={key} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>{block.header.map((cell, i) => <th key={i}>{renderInlines(cell)}</th>)}</tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r}>{row.map((cell, c) => <td key={c}>{renderInlines(cell)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )
  }
}

/** A finished block keeps its object identity between frames, so memo skips it while the tail streams. */
const BlockView = memo(function BlockView({ block, streaming }: { block: Block; streaming?: boolean }) {
  return <>{renderBlock(block, 0, streaming)}</>
})

/** Renders model output as React elements; never touches innerHTML. */
/** `streaming` draws the caret on a code block that is still being written; a finished or failed output never shows one. */
export const Markdown = memo(function Markdown({ source, streaming = false }: { source: string; streaming?: boolean }) {
  const parse = useRef<ReturnType<typeof createIncrementalParser>>(undefined)
  const blocks = useMemo(() => (parse.current ??= createIncrementalParser())(source), [source])
  return <div className="md">{blocks.map((block, i) => <BlockView key={i} block={block} streaming={streaming} />)}</div>
})
