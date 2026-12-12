import { displayAccent } from './accent'
import { invoke, isTauri } from '@tauri-apps/api/core'
import morphdom from 'morphdom'
import 'katex/dist/katex.min.css'
import katexCss from 'katex/dist/katex.min.css?inline'
import codeCss from 'highlight.js/styles/github.css?inline'
import previewCss from './preview-styles.css?inline'
import { renderMarkdown, buildPreviewRenderPlan, type PreviewRenderChunk } from './markdown/render'
import { findSourceLineFromTarget, jumpPreviewToLine, collectPreviewAnchors } from './sync/jump'
import type { EditorChangeHint } from './editor'
import type { AppConfig } from './shared/types'

const styles =
  katexCss +
  '\n' +
  codeCss +
  '\n' +
  previewCss +
  '\n' +
  '.preview-root {line-break:auto;overflow-wrap:anywhere} .preview-root pre {white-space:pre} .preview-root img {max-width:100%} .preview-root .katex-display {padding: .4em 0} .preview-root .preview-chunk {display:contents} .preview-root .katex {font-size:1.12em} .preview-root .hljs{background:var(--code-bg);color:var(--text)}'
export const dirname = (path: string | null) => path?.replace(/[^\\/]*$/, '') || null

export function blobUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

// morphdom can reuse an <img> while an earlier tab's file read is still in flight.
const imageOwners = new WeakMap<HTMLImageElement, symbol>()
async function images(root: HTMLElement, path: string | null) {
  const owner = Symbol()
  const files = new Map<string, Promise<string>>()
  const jobs = Array.from(root.querySelectorAll('img')).map(async (img) => {
    imageOwners.set(img, owner)
    const url = img.getAttribute('src') ?? ''
    if (!url.startsWith('file:')) return
    img.removeAttribute('src')
    if (!path || !isTauri()) return
    let request = files.get(url)
    if (!request) {
      request = invoke<string>('local_image', { path, url })
      files.set(url, request)
    }
    try {
      const data = await request
      if (imageOwners.get(img) === owner) img.src = data
    } catch (e) {
      if (imageOwners.get(img) !== owner) return
      img.title = String(e)
      img.alt = img.alt || '无法读取图片'
      throw e
    }
  })
  return (await Promise.allSettled(jobs)).filter((x) => x.status === 'rejected').length
}

export class Preview {
  root = document.createElement('article')
  style = document.createElement('style')
  private chunks: PreviewRenderChunk[] = []
  private path: string | null = null
  private mayPatch = false
  private currentImages: Promise<number> = Promise.resolve(0)
  constructor(
    public host: HTMLElement,
    onLine: (n: number) => void,
    onLink: (url: string) => void
  ) {
    const dom = host.attachShadow({ mode: 'open' })
    this.root.className = 'preview-root'
    this.root.id = 'preview-root'
    dom.append(this.style, this.root)
    this.root.addEventListener('dblclick', (event) => {
      const line = findSourceLineFromTarget(event.target, this.root)
      if (line) onLine(line)
    })
    const intercept = (event: MouseEvent) => {
      const link = (event.target as Element).closest('a[href]')
      if (!link) return
      event.preventDefault()
      const ref = link.getAttribute('href')!
      if (ref.startsWith('#')) {
        try {
          dom.getElementById(decodeURIComponent(ref.slice(1)))?.scrollIntoView()
        } catch {}
      } else onLink(ref)
    }
    this.root.addEventListener('click', intercept)
    this.root.addEventListener('auxclick', intercept)
  }
  configure(config: AppConfig) {
    this.style.textContent = styles + '\n' + config.customCss
  }
  jump(line: number) {
    jumpPreviewToLine(this.root, line)
  }
  anchors() {
    return collectPreviewAnchors(this.root)
  }
  settled() {
    return this.currentImages
  }

  render(source: string, path: string | null, hint?: EditorChangeHint) {
    const container = document.createElement('div')
    const chunk =
      this.mayPatch &&
      hint?.isConservativeLocalEdit &&
      this.path === path &&
      this.chunks.find((c) => c.startLine <= hint.fromLine && c.endLine >= hint.toLine)
    let target = this.root
    if (chunk) {
      const wrapper = this.root.querySelector<HTMLElement>('[data-chunk="' + chunk.id + '"]')
      if (wrapper) {
        const part = source
          .split('\n')
          .slice(chunk.startLine - 1, chunk.endLine)
          .join('\n')
        container.innerHTML = renderMarkdown(part, dirname(path), chunk.startLine - 1, 'absolute', true)
        target = wrapper
      }
    }
    if (target === this.root) {
      container.innerHTML = renderMarkdown(source, dirname(path), 0, 'absolute', true)
      const plan = buildPreviewRenderPlan(source)
      this.path = path
      this.chunks = plan.chunks
      this.mayPatch =
        !plan.hasTopLevelHtmlBlock &&
        !source.includes('[^') &&
        !/(?:^|\n)\s*\[[^\]]+\]:|<img\b|!\[/.test(source)
      if (this.mayPatch && this.chunks.length) {
        const wrappers = this.chunks.map((c) => {
          const el = document.createElement('div')
          el.dataset.chunk = c.id
          el.className = 'preview-chunk'
          return el
        })
        let i = 0
        for (const n of Array.from(container.childNodes)) {
          const num = n instanceof HTMLElement ? Number(n.dataset.sourceLine) : 0
          while (i + 1 < wrappers.length && num >= this.chunks[i + 1].startLine) i++
          wrappers[i].append(n)
        }
        container.replaceChildren(...wrappers)
      }
    }
    morphdom(target, container, { childrenOnly: true, onBeforeElUpdated: (a, b) => !a.isEqualNode(b) })
    this.currentImages = images(target, path)
  }
}

// Always export the entire source, independent of scroll position or the incremental preview.
export async function standalone(
  source: string,
  path: string | null,
  title: string,
  config: AppConfig,
  fixed = false
) {
  const doc = document.implementation.createHTMLDocument(title)
  const main = doc.createElement('main')
  main.className = 'preview-root'
  main.innerHTML = renderMarkdown(source, dirname(path))
  // Keep relative Markdown links portable. Never expand a local link into a private
  // workstation path in the HTML sent to someone else.
  for (const anchor of main.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href')!
    if (!href.startsWith('file:')) continue
    const folder = dirname(path)?.replaceAll('\\', '/')
    const parts = folder
      ?.split('/')
      .map((p, i) => (i === 0 && p.endsWith(':') ? p : encodeURIComponent(p)))
    const base = parts ? 'file://' + (folder?.startsWith('/') ? '' : '/') + parts.join('/') : ''
    if (base && href.startsWith(base)) anchor.setAttribute('href', href.slice(base.length))
    else anchor.removeAttribute('href')
  }
  const failures = await images(main, path)
  if (failures) throw new Error('有 ' + failures + ' 张本地图片未能读取，请检查文档内的图片路径。')
  const sheet = doc.createElement('style')
  let css = styles
  const urls = new Set([...css.matchAll(/url\(["']?([^"')]+\.woff2)["']?\)/g)].map((m) => m[1]))
  await Promise.all(
    Array.from(urls, async (url) => {
      const res = await fetch(new URL(url, document.baseURI))
      if (!res.ok) throw Error('无法读取数学字体')
      const font = await blobUrl(await res.blob())
      css = css.replaceAll(url, font)
    })
  )
  sheet.textContent = (
    css +
    '\n:root{--accent:' +
    displayAccent(fixed ? '#255ed7' : config.accentColor, 'light') +
    '}\n.preview-root {max-width:960px;margin:auto;font-size:' +
    (fixed ? 16 : config.previewFontSize) +
    'px;line-height:' +
    (fixed ? 1.7 : config.previewLineHeight) +
    '}\n' +
    (fixed ? '' : config.customCss)
  ).replace(/<\/style/gi, '<\\/style')
  const charset = doc.createElement('meta')
  charset.setAttribute('charset', 'utf-8')
  doc.head.prepend(charset)
  doc.head.append(sheet)
  doc.body.append(main)
  return '<!doctype html>\n' + doc.documentElement.outerHTML
}

// Reuse the preview grammar for reference-style and HTML images. Do not scan
// code blocks for apparent links or copy unrelated files from an assets folder.
export function relativeImages(source: string, origin: string): string[] {
  if (!source.includes('![') && !/<img\b/i.test(source)) return []
  const tree = document.createElement('template')
  tree.innerHTML = renderMarkdown(source, dirname(origin), 0, 'absolute', true)
  const urls = new Set<string>()
  for (const img of tree.content.querySelectorAll<HTMLImageElement>('img[data-lm-url]')) {
    const original = img.dataset.lmUrl!.trim()
    const url = img.getAttribute('src')
    if (original && !/^(?:[a-z][\w+.-]*:|[\\/]|#)/i.test(original) && url?.startsWith('file:'))
      urls.add(url)
  }
  return Array.from(urls)
}
