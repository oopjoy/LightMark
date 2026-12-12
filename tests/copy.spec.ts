import { test, expect, type Page } from '@playwright/test'

declare global {
  interface Window {
    lmClip: Record<string, string>
  }
}

const source =
  String.raw`# 时间步与误差

这里，**惯性项给局部有效步长提供了一个上限**，使 $\Delta t/\gamma$ 保持有界。

不过两组只是接近，不是相同。

## 数值比较

独立公式和行内公式 \(L^2\) 与 $10^{-6}$。

\[
\frac{\Delta t^2}{\mu}=0.1
\]

- 网格尺度 $h$
- 梯度 $\nabla u$

| 项目 | 结果 |
| --- | --- |
| 误差 | $\lVert e_h\rVert$ |

计算方法见 [说明](https://example.org/note)。` + '\n\n```python\nx = "$a$"\n```'
test.beforeEach(async ({ page }) => {
  page.on('pageerror', (e) => {
    throw e
  })
  await page.addInitScript(() => {
    window.lmClip = {}
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async writeText(text: string) {
          window.lmClip = { 'text/plain': text }
        },
        async write(items: ClipboardItem[]) {
          const item = items[0],
            data: Record<string, string> = {}
          for (const type of item.types) data[type] = await (await item.getType(type)).text()
          window.lmClip = data
        }
      }
    })
  })
  await page.goto('/')
  await page.locator('#plus').click()
  await page.keyboard.insertText(source)
  await expect(page.locator('#paper h1')).toHaveText('时间步与误差')
})

async function select(page: Page, sel: string) {
  const target = page.locator('#paper ' + sel).first()
  await target.evaluate((el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await target.click({ button: 'right' })
  await expect(page.locator('#previewMenu'), 'context menu for ' + sel).toBeVisible()
}
async function copy(page: Page, selector: string) {
  await page.evaluate(() => {
    window.lmClip = {}
  })
  await page.locator('#' + selector).click()
  await expect.poll(() => page.evaluate(() => window.lmClip['text/plain'])).toBeTruthy()
  return page.evaluate(() => window.lmClip)
}
test('drag from the middle of bold to a different paragraph, copying the exact span in all formats', async ({
  page
}) => {
  const p = page.locator('#paper p').first()
  const positions = await p.evaluate((el) => {
    const start = el.querySelector('strong')!.firstChild!
    const end = el.nextElementSibling!.firstChild!
    const point = (n: Node, index: number) => {
      const r = document.createRange()
      r.setStart(n, index)
      r.collapse(true)
      const box = r.getBoundingClientRect()
      return { x: box.left + 1, y: box.top + box.height / 2 }
    }
    return { a: point(start, 4), b: point(end, 10) }
  })
  await page.mouse.move(positions.a.x, positions.a.y)
  await page.mouse.down()
  await page.mouse.move(positions.b.x, positions.b.y, { steps: 12 })
  await page.mouse.up()
  const menu = page.locator('#previewMenu')
  const right = async () => {
    await page.mouse.click(positions.a.x + 35, positions.a.y, { button: 'right' })
    await expect(menu).toBeVisible()
    await expect(menu.locator('button span')).toHaveText(['复制', '复制为 HTML', '复制为 Markdown'])
  }
  const end = '不过两组只是接近，不是相同。'.slice(0, 10)
  const unicode = '局部有效步长提供了一个上限，使 Δt/γ 保持有界。\n\n' + end
  await right()
  await page.screenshot({ path: 'test-results/preview-menu.png' })
  expect((await copy(page, 'copyUnicode'))['text/plain']).toBe(unicode)
  await right()
  expect((await copy(page, 'copyMarkdown'))['text/plain']).toBe(
    '**局部有效步长提供了一个上限**，使 $\\Delta t/\\gamma$ 保持有界。\n\n' + end
  )
  await right()
  const clip = await copy(page, 'copyHtml')
  expect(clip['text/plain']).toBe(clip['text/html'])
  expect(clip['text/html']).toContain('<strong>局部有效步长提供了一个上限</strong>')
  expect(clip['text/html']).toContain('<math')
  expect(clip['text/html']).not.toMatch(/katex|data-source|data-lm|惯性项给|不是相同|<annotation/)
  const ctrlC = await p.evaluate((el) => {
    const data = new DataTransfer()
    el.dispatchEvent(
      new ClipboardEvent('copy', {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
        composed: true
      })
    )
    return data.getData('text/plain')
  })
  expect(ctrlC).toBe(unicode)
})
test('selection keeps original math delimiters and readable Unicode for scripts and fractions', async ({
  page
}) => {
  for (const [sel, plain, md] of [
    ['.math-block', 'Δt²/μ=0.1', '\\[\n\\frac{\\Delta t^2}{\\mu}=0.1\n\\]'],
    [
      'p:has-text("独立公式")',
      '独立公式和行内公式 L² 与 10⁻⁶。',
      '独立公式和行内公式 \\(L^2\\) 与 $10^{-6}$。'
    ],
    ['ul', '• 网格尺度 h\n• 梯度 ∇u', '- 网格尺度 $h$\n- 梯度 $\\nabla u$'],
    [
      'table',
      '项目\t结果\n误差\t∥eₕ∥',
      '| 项目 | 结果 |\n| --- | --- |\n| 误差 | $\\lVert e_h\\rVert$ |'
    ],
    ['pre', 'x = "$a$"', '\x60\x60\x60python\nx = "$a$"\n\x60\x60\x60'],
    ['p:has-text("计算方法")', '计算方法见 说明。', '计算方法见 [说明](https://example.org/note)。']
  ]) {
    await select(page, sel)
    expect((await copy(page, 'copyUnicode'))['text/plain']).toBe(plain)
    await select(page, sel)
    expect((await copy(page, 'copyMarkdown'))['text/plain']).toBe(md)
  }
})
test('preview empty selection does not show copy options, source menu remains left aligned and navigates', async ({
  page
}) => {
  await page.locator('#paper h1').click({ button: 'right' })
  await expect(page.locator('#previewMenu')).toBeHidden()
  const line = page.locator('.editor-wrap:visible .cm-line').filter({ hasText: '数值比较' }).first()
  await line.click({ button: 'right', position: { x: 50, y: 8 } })
  const items = page.locator('.editor-context-menu button')
  await expect(items).toHaveText(['跳转到预览', '剪切', '复制', '粘贴'])
  const offsets = await items.evaluateAll((buttons) =>
    buttons.map((button) => {
      const text = document.createRange()
      text.selectNodeContents(button)
      return text.getBoundingClientRect().left - button.getBoundingClientRect().left
    })
  )
  expect(Math.max(...offsets) - Math.min(...offsets)).toBeLessThan(1)
  expect(Math.max(...offsets)).toBeLessThan(16)
  await page.screenshot({ path: 'test-results/source-menu.png' })
  await items.first().click()
  await expect(page.locator('#paper h2.sync-flash')).toHaveText('数值比较')
})

test('a selection inside a single mark does not include surrounding prose', async ({ page }) => {
  const mark = page.locator('#paper strong').first()
  await mark.evaluate((el) => {
    const range = document.createRange()
    range.setStart(el.firstChild!, 4)
    range.setEnd(el.firstChild!, 8)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await mark.click({ button: 'right' })
  await expect(page.locator('#previewMenu')).toBeVisible()
  expect((await copy(page, 'copyMarkdown'))['text/plain']).toBe('**局部有效**')
  await mark.click({ button: 'right' })
  await page.keyboard.press('Escape')
  await expect(page.locator('#previewMenu')).toBeHidden()
})

test('preserve math pipes, aligned table and multi-line formulas with inline code', async ({ page }) => {
  const src = '| 名称 | 数值 |\n| :--- | ---: |\n| 模 | $|x|$ |\n| 范数 | $\\|v\\|$ |'
  const block = '$$\n\\begin{aligned}\nx&=\\sqrt{a+b}\\\\\ny&=\\frac{a+b}{c+d}\n\\end{aligned}\n$$'
  const text = '公式 $\\gamma$，示例 \x60$x$\x60，结束。'
  await page.locator('#plus').click()
  await page.keyboard.insertText(src + '\n\n' + block + '\n\n' + text)
  await expect(page.locator('#paper td').first()).toHaveText('模')
  await select(page, 'table')
  expect((await copy(page, 'copyMarkdown'))['text/plain']).toBe(src)
  await select(page, '.math-block')
  expect((await copy(page, 'copyMarkdown'))['text/plain']).toBe(block)
  await select(page, '.math-block')
  expect((await copy(page, 'copyUnicode'))['text/plain']).toBe('x=√(a+b)\ny=(a+b)/(c+d)')
  await select(page, 'p')
  expect((await copy(page, 'copyUnicode'))['text/plain']).toBe('公式 γ，示例 $x$，结束。')
  await select(page, 'p')
  expect((await copy(page, 'copyMarkdown'))['text/plain']).toBe(text)
})

test('preview and chrome cancel the WebView menu but native fields allow text editing', async ({
  page
}) => {
  const cancelled = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((node) => {
        const event = new MouseEvent('contextmenu', {
          bubbles: true,
          composed: true,
          cancelable: true,
          button: 2
        })
        return !node.dispatchEvent(event) && event.defaultPrevented
      })
  expect(await cancelled('#paper h1')).toBe(true)
  expect(await cancelled('#paper')).toBe(true)
  expect(await cancelled('#toprow')).toBe(true)
  await expect(page.locator('#previewMenu')).toBeHidden()
  await page.locator('#settings').click()
  expect(await cancelled('#accentHex')).toBe(false)
  expect(await cancelled('textarea[data-key=customCss]')).toBe(false)
})

async function sourceMenu(page: Page, action: 'cut' | 'paste' | 'copy') {
  const line = page.locator('.editor-wrap:visible .cm-line').first()
  await page.keyboard.press('Control+a')
  await line.click({ button: 'right', position: { x: 20, y: 8 } })
  await page.locator('.editor-context-menu [data-action="' + action + '"]').click()
}

test('source clipboard denial and empty clipboard preserve selected content', async ({ page }) => {
  await page.evaluate(() => {
    Object.assign(navigator.clipboard, {
      writeText: async () => {
        throw new Error('denied')
      },
      readText: async () => ''
    })
  })
  await sourceMenu(page, 'cut')
  await expect(page.locator('#note')).toContainText('未剪切')
  await sourceMenu(page, 'paste')
  await expect(page.locator('#note')).toContainText('没有文本')
  await expect(page.locator('.editor-wrap:visible .cm-content')).toContainText('时间步与误差')
})

test('source cut cannot delete a different selection after a delayed clipboard response', async ({
  page
}) => {
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (text) => {
      window.lmClip['text/plain'] = text
      await new Promise<void>((resolve) =>
        window.addEventListener('allow-write', () => resolve(), { once: true })
      )
    }
  })
  await sourceMenu(page, 'cut')
  await expect.poll(() => page.evaluate(() => window.lmClip['text/plain'])).toBe(source)
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('继续编辑')
  await page.evaluate(() => window.dispatchEvent(new Event('allow-write')))
  await expect(page.locator('#note')).toContainText('未删除原文')
  const doc = page.locator('.editor-wrap:visible .cm-content')
  await expect(doc).toContainText('时间步与误差')
  await expect(doc).toContainText('继续编辑')
})

test('successful source cut and CRLF paste preserve undo and line offsets', async ({ page }) => {
  await sourceMenu(page, 'cut')
  const doc = page.locator('.editor-wrap:visible .cm-content')
  await expect(doc).toHaveText('')
  expect(await page.evaluate(() => window.lmClip['text/plain'])).toBe(source)
  await page.keyboard.press('Control+z')
  await expect(doc).toContainText('时间步与误差')
  await page.evaluate(() => {
    navigator.clipboard.readText = async () => 'line1\r\nline2'
  })
  await sourceMenu(page, 'paste')
  await expect(doc.locator('.cm-line')).toHaveText(['line1', 'line2'])
  await page.keyboard.press('Control+z')
  await expect(doc).toContainText('时间步与误差')
})

test('a late local image from another document cannot overwrite the active preview', async ({
  page
}) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: 'main' },
          currentWebview: { windowLabel: 'main', label: 'main' }
        },
        transformCallback: () => 1,
        async invoke(command: string, args: { path: string }) {
          if (command === 'startup') return ['C:\\notes\\one.md', 'C:\\notes\\two.md']
          if (command === 'read_document')
            return {
              path: args.path,
              revision: '1',
              content: '![icon](icon.png)',
              bom: false,
              crlf: false,
              recovery: null
            }
          if (command === 'local_image') {
            const first = args.path.endsWith('one.md')
            if (first)
              await new Promise<void>((resolve) =>
                window.addEventListener('resolve-one', () => resolve(), { once: true })
              )
            return (
              'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"><title>' +
              (first ? 'one' : 'two') +
              '</title></svg>'
            )
          }
          return 1
        }
      }
    })
  })
  await page.reload()
  const image = page.locator('#paper img')
  await expect(image).toHaveAttribute('src', /two/)
  await page.evaluate(async () => {
    window.dispatchEvent(new Event('resolve-one'))
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
  await expect(image).toHaveAttribute('src', /two/)
})
