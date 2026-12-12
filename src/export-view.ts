import { invoke } from '@tauri-apps/api/core'

// A separate, hidden local webview gives export a stable width, theme and scale,
// even if the original editor switches tabs or closes its preview.
const layout = `
@page {size:210mm 297mm; margin:18mm}
html,body {margin:0;padding:0;min-height:0;background:#fff;overflow:visible}
html {scrollbar-width:none}
body {-webkit-print-color-adjust:exact;print-color-adjust:exact}
main.preview-root {
  display:flow-root;margin:0;width:960px;max-width:none;padding:42px 50px;
  font-family:"Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif;
  font-size:16px;line-height:1.7;overflow-wrap:anywhere
}
main.preview-root>:first-child{margin-top:0}
main.preview-root>:last-child{margin-bottom:0}
main.preview-root pre {white-space:pre-wrap;overflow:visible;overflow-wrap:anywhere;word-break:break-word}
main.preview-root pre code {white-space:inherit}
main.preview-root table {display:table;overflow:visible;max-width:100%}
main.preview-root :is(.katex-display, .math-block) {overflow:visible}
main.preview-root :is(.math-block,.katex-display,figure,tr,img,blockquote,pre){break-inside:avoid}
main.preview-root :is(h1,h2,h3,h4,h5,h6){break-after:avoid}
main.preview-root :is(p,li){widows:2;orphans:2}
main.preview-root .katex-html{white-space:nowrap}
main.preview-root .katex-display .katex-html{display:inline-block;min-width:100%;width:max-content}
body.pdf main.preview-root{width:174mm;padding:0}
body.pdf .preview-root img{max-height:255mm;object-fit:contain}
@media print {body.pdf main.preview-root{width:100%}}
`

function fitWideBlocks(main: HTMLElement) {
  // clientWidth includes padding. A centered, oversized equation may also
  // overflow on the *left*, where scrollWidth cannot see the full extent.
  const innerWidth = (el: HTMLElement) => {
    const css = getComputedStyle(el)
    return el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)
  }
  for (const block of main.querySelectorAll<HTMLElement>('table,.katex-display,.math-inline')) {
    let container = block.parentElement
    while (container && container !== main && !container.clientWidth) container = container.parentElement
    const available = innerWidth(container ?? main)
    const math = block.querySelector<HTMLElement>('.katex-html')
    const width = Math.max(
      block.offsetWidth,
      block.scrollWidth,
      math?.offsetWidth ?? 0,
      math?.scrollWidth ?? 0
    )
    if (available <= 0 || width <= available) continue
    if (block.classList.contains('math-inline')) block.style.display = 'inline-block'
    block.style.zoom = String((available - 1) / width)
  }
}

export async function prepareExport() {
  try {
    const { html, format } = await invoke<{ html: string; format: 'png' | 'pdf' }>('export_page')
    const page = new DOMParser().parseFromString(html, 'text/html')
    const main = page.querySelector<HTMLElement>('main.preview-root')
    if (!main) throw Error('没有可导出的正文')
    document.title = page.title
    const css = document.createElement('style')
    css.textContent = (page.head.querySelector('style')?.textContent ?? '') + '\n' + layout
    document.head.append(css)
    document.body.className = format
    for (const image of main.querySelectorAll('img')) image.loading = 'eager'
    document.body.replaceChildren(main)
    // Force layout before querying font readiness. Hidden views need not receive animation frames.
    void main.offsetHeight
    await Promise.all(
      [...document.images].map(async (img) => {
        try {
          await img.decode()
        } catch {
          throw Error('图片加载失败，请检查图片路径或网络。')
        }
      })
    )
    await document.fonts.ready
    fitWideBlocks(main)
    await document.fonts.ready
    const height = Math.max(1, Math.ceil(main.getBoundingClientRect().height))
    await invoke('export_ready', { height, ratio: devicePixelRatio, failure: null })
  } catch (error) {
    await invoke('export_ready', { height: 0, ratio: 1, failure: String(error) }).catch(() => {})
  }
}
