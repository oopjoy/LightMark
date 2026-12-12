import { formulaContent, unicodeMath } from './markdown/math-unicode'
import { el, tell, type popups } from './ui'

type Format = 'unicode' | 'html' | 'markdown'
const formulaSelector = '.math-inline[data-lm-math], .math-block[data-lm-math]'

function selectedRange(root: HTMLElement): Range | null {
  const shadow = root.getRootNode() as ShadowRoot & { getSelection?: () => Selection | null }
  const selection = shadow.getSelection?.() ?? window.getSelection()
  if (!selection || !selection.rangeCount) return null
  let range = selection.getRangeAt(0).cloneRange()
  // Newer browsers can retarget getRangeAt to the host outside the shadow tree.
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    const [part] = selection.getComposedRanges?.({ shadowRoots: [shadow] }) ?? []
    if (!part || !root.contains(part.startContainer) || !root.contains(part.endContainer)) return null
    range = document.createRange()
    range.setStart(part.startContainer, part.startOffset)
    range.setEnd(part.endContainer, part.endOffset)
  }
  if (range.collapsed) return null
  return range
}
function element(node: Node) {
  return node instanceof Element ? node : node.parentElement
}

// cloneContents clips text at the two exact endpoints, but omits their common
// ancestors. Restore inline marks (including partial bold text), lists and tables.
export function clipRange(root: HTMLElement, selection: Range): HTMLElement {
  const range = selection.cloneRange()
  const first = element(range.startContainer)?.closest(formulaSelector)
  const last = element(range.endContainer)?.closest(formulaSelector)
  if (first) range.setStartBefore(first)
  if (last) range.setEndAfter(last)
  const common = range.commonAncestorContainer
  let fragment: Node = range.cloneContents()
  for (let e = element(common); e && e !== root; e = e.parentElement) {
    if (e.matches('th,td')) break
    if (e.classList.contains('preview-chunk')) continue
    const parent = e.cloneNode(false)
    parent.appendChild(fragment)
    fragment = parent
  }
  const container = document.createElement('div')
  container.append(fragment)
  for (const wrapper of container.querySelectorAll('.preview-chunk'))
    wrapper.replaceWith(...wrapper.childNodes)
  // A range ending at the start of the following paragraph can leave an empty tag.
  for (const tag of [...container.querySelectorAll('p,h1,h2,h3,h4,h5,h6,strong,em,a,li')].reverse()) {
    if (!tag.textContent && !tag.querySelector('img,br,input,' + formulaSelector)) tag.remove()
  }
  return container
}

const tick = String.fromCharCode(96)
function codeFence(text: string, min: number) {
  const longest = text.match(/\x60+/g)?.reduce((best, s) => Math.max(best, s.length), 0) ?? 0
  return tick.repeat(Math.max(min, longest + 1))
}
function mark(text: string, token: string) {
  const core = text.trim()
  if (!core) return text
  return text.replace(core, () => token + core + token)
}
function markdownText(text: string) {
  return text.replace(/([\\\x60*[\]$])/g, '\\$1')
}
function asText(root: HTMLElement, md: boolean) {
  function children(node: Element) {
    return Array.from(node.childNodes, visit).join('')
  }
  function visit(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent || ''
      if (
        !text.trim() &&
        text.includes('\n') &&
        node.parentElement?.matches('div,ul,ol,blockquote,section')
      )
        return ''
      if (!md) return text
      const value = markdownText(text)
      return node.parentElement?.closest('td,th') ? value.replaceAll('|', '\\|') : value
    }
    if (!(node instanceof Element)) return ''
    const tag = node.localName
    if (node.matches(formulaSelector)) {
      const raw = node.getAttribute('data-lm-math')!
      const display = node.classList.contains('math-block')
      const math = md ? null : formulaContent(raw, display)
      const text = math ? unicodeMath(math) : raw
      return display ? text + '\n\n' : text
    }
    if (tag === 'pre') {
      const text = node.textContent ?? ''
      if (!md) return text.replace(/\n$/, '') + '\n\n'
      const fence = codeFence(text, 3)
      const lang = node.querySelector('code')?.className.match(/\blanguage-([\w+.-]+)/)?.[1] ?? ''
      return fence + lang + '\n' + text + (text.endsWith('\n') ? '' : '\n') + fence + '\n\n'
    }
    if (tag === 'code') {
      const text = node.textContent || ''
      const fence = codeFence(text, 1)
      const pad = text.startsWith(tick) || text.endsWith(tick) ? ' ' : ''
      return md ? fence + pad + text + pad + fence : text
    }
    if (tag === 'table') {
      const rows = Array.from(node.querySelectorAll('tr'), (row) =>
        Array.from(row.cells, (cell) =>
          children(cell)
            .trim()
            .replace(/\n/g, md ? '<br>' : ' ')
        )
      )
      if (!rows.length) return ''
      if (!md) return rows.map((row) => row.join('\t')).join('\n') + '\n\n'
      const cols = Math.max(...rows.map((r) => r.length))
      // A selection starting in the body must not silently turn the first value into a heading.
      if (!node.querySelector('th')) rows.unshift(Array(cols).fill(''))
      const headers = Array.from(node.querySelectorAll('th'))
      const align: Record<string, string> = { left: ':---', center: ':---:', right: '---:' }
      rows.splice(
        1,
        0,
        Array.from({ length: cols }, (_, i) => align[headers[i]?.style.textAlign] ?? '---')
      )
      // Only escape pipes in ordinary cell text. Escaping a pipe inside TeX
      // could silently convert an absolute value to a norm.
      return rows.map((row) => '| ' + row.join(' | ') + ' |').join('\n') + '\n\n'
    }
    if (tag === 'img') {
      const alt = node.getAttribute('alt') ?? ''
      const url = node.getAttribute('data-lm-url') ?? node.getAttribute('src')
      return md && url ? '![' + alt + '](' + url + ')' : alt
    }
    if (tag === 'ol' || tag === 'ul') {
      const start = Number(node.getAttribute('start') ?? 1)
      return (
        Array.from(node.children, (li, i) => {
          const prefix = tag === 'ol' ? start + i + '. ' : md ? '- ' : '• '
          return (
            prefix +
            children(li)
              .trimEnd()
              .replace(/\n/g, '\n' + ' '.repeat(prefix.length))
          )
        }).join('\n') + '\n\n'
      )
    }
    const body = children(node)
    switch (tag) {
      case 'strong':
      case 'b':
        return md ? mark(body, '**') : body
      case 'em':
      case 'i':
        return md ? mark(body, '*') : body
      case 'del':
      case 's':
        return md ? mark(body, '~~') : body
      case 'a': {
        const href = node.getAttribute('data-lm-url') ?? node.getAttribute('href')
        return md && href ? '[' + body + '](' + href + ')' : body
      }
      case 'p':
      case 'div':
        return body + '\n\n'
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        return (md ? '#'.repeat(Number(tag[1])) + ' ' : '') + body + '\n\n'
      case 'blockquote':
        return (md ? body.trimEnd().replace(/^/gm, '> ') : body.trimEnd()) + '\n\n'
      case 'input':
        return node.getAttribute('type') === 'checkbox'
          ? node.hasAttribute('checked')
            ? '[x] '
            : '[ ] '
          : ''
      case 'hr':
        return md ? '---\n\n' : '\n\n'
      case 'br':
        return md ? '  \n' : '\n'
      default:
        return body
    }
  }
  return children(root).replace(/^\n+|\n+$/g, '')
}

// A compact portable fragment, without editor coordinates or KaTeX's stacked HTML boxes.
function asHtml(fragment: HTMLElement) {
  for (const box of fragment.querySelectorAll(formulaSelector)) {
    const raw = box.getAttribute('data-lm-math')!
    const math = formulaContent(raw, box.classList.contains('math-block'))
    box.replaceWith(math ?? document.createTextNode(raw))
  }
  for (const node of fragment.querySelectorAll('*')) {
    const href = node.getAttribute('href')
    if (href?.startsWith('file:')) {
      const relative = node.getAttribute('data-lm-url')
      if (relative && !/^(?:[a-z][\w+.-]*:|[\\/])/i.test(relative)) node.setAttribute('href', relative)
      else node.removeAttribute('href')
    }
    if (node.getAttribute('src')?.startsWith('file:')) node.removeAttribute('src')
    for (const attr of node.getAttributeNames()) {
      if (attr.startsWith('data-') || attr === 'contenteditable') node.removeAttribute(attr)
    }
    node.classList.remove('sync-flash')
    if (node.classList.length === 0) node.removeAttribute('class')
  }
  return fragment.innerHTML.trim()
}

export function serializeClip(fragment: HTMLElement, format: Format): string {
  return format === 'html'
    ? asHtml(fragment.cloneNode(true) as HTMLElement)
    : asText(fragment, format === 'markdown')
}

async function writeClipboard(text: string, html: boolean) {
  if (!text) throw Error('请先选中要复制的内容。')
  try {
    if (html) {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([text], { type: 'text/html' })
        })
      ])
    } else await navigator.clipboard.writeText(text)
    return
  } catch {
    // For WebView2 environments that do not expose the asynchronous clipboard API.
    let copied = false
    const handler = (event: ClipboardEvent) => {
      if (!event.clipboardData) return
      event.preventDefault()
      event.stopImmediatePropagation()
      event.clipboardData.setData('text/plain', text)
      if (html) event.clipboardData.setData('text/html', text)
      copied = true
    }
    document.addEventListener('copy', handler, true)
    try {
      if (!document.execCommand('copy') || !copied) throw Error('无法写入剪贴板，请重试。')
    } finally {
      document.removeEventListener('copy', handler, true)
    }
  }
}

export function installPreviewCopy(root: HTMLElement, menus: ReturnType<typeof popups>) {
  // Suppress WebView2's navigation, reload and print menu on the app surface.
  // Use the bubbling phase so CodeMirror and tab menus keep their own handlers.
  document.addEventListener('contextmenu', (event) => {
    if (event.defaultPrevented) return
    if (event.target instanceof Element && event.target.closest('input, textarea, select')) return
    event.preventDefault()
  })
  const menu = el('previewMenu')
  const formats = [
    ['copyUnicode', 'unicode', 'Unicode'],
    ['copyHtml', 'html', 'HTML'],
    ['copyMarkdown', 'markdown', 'Markdown']
  ] as const
  menu.addEventListener('mousedown', (e) => e.preventDefault())
  // WebView2 normally clears an existing selection on a right click in the
  // empty part of a short line. Keep the original range until the menu opens.
  root.addEventListener('mousedown', (event) => {
    if (event.button === 2 && selectedRange(root)) event.preventDefault()
  })
  root.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    const range = selectedRange(root)
    if (!range) return
    const clip = clipRange(root, range)
    const rect = range.getBoundingClientRect()
    const keyboard = !event.clientX && !event.clientY
    for (const [id, format, label] of formats) {
      el(id).onclick = () => {
        const copy = async () => {
          const payload = serializeClip(clip, format)
          await writeClipboard(payload, format === 'html')
          tell('已复制为 ' + label)
        }
        void copy().catch((e) => tell(e, true))
      }
    }
    menus.show(
      menu,
      root,
      keyboard ? rect.left : event.clientX,
      keyboard ? rect.bottom : event.clientY,
      keyboard
    )
  })
  document.addEventListener('copy', (event) => {
    if (event.defaultPrevented || !event.clipboardData) return
    if ((event.target as Element)?.closest?.('textarea,input,.cm-editor')) return
    const range = selectedRange(root)
    if (!range) return
    const text = serializeClip(clipRange(root, range), 'unicode')
    if (!text) return
    event.preventDefault()
    event.clipboardData.setData('text/plain', text)
  })
}
