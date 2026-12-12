import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const editor = (page: Page) => page.locator('.editor-wrap:visible .cm-content')
async function fresh(page: Page) {
  await page.locator('#plus').click()
  await expect(editor(page)).toBeFocused()
}
async function complete(page: Page, s: string) {
  await page.keyboard.type(s)
  await expect(
    page.locator('.cm-tooltip-autocomplete [aria-selected=true] .cm-completionLabel')
  ).toHaveText(s)
  await page.keyboard.press('Tab')
}
test.beforeEach(async ({ page }) => {
  page.on('pageerror', (e) => {
    throw e
  })
  await page.goto('/')
  await expect(page.locator('#paper h1')).toHaveText('LightMark')
})
test('welcome, modes, appearance, outline and independent tab histories', async ({ page }) => {
  await expect(page.locator('#paper .katex')).toHaveCount(10)
  await page.screenshot({ path: 'test-results/workspace.png' })
  await page.locator('#preview').click()
  await expect(editor(page)).not.toBeVisible()
  await page.locator('#paper .math-block').first().dblclick()
  await expect(editor(page)).toBeVisible()
  await page.locator('#theme').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.locator('#settings').click()
  await expect(page.locator('.settings-panel')).toBeVisible()
  await page.keyboard.press('Escape')
  await fresh(page)
  await page.keyboard.insertText('第二个标签')
  await page.getByRole('tab').first().click()
  await expect(page.locator('#paper h1')).toHaveText('LightMark')
  await page.getByRole('tab').last().click()
  await page.keyboard.press('Control+z')
  await expect(editor(page)).toHaveText('')
})
test('fraction, inner radical, backward Tab and argument exit', async ({ page }) => {
  await fresh(page)
  await page.keyboard.press('Control+m')
  await page.keyboard.type('\\fra')
  await expect(
    page.locator('.cm-tooltip-autocomplete [aria-selected=true] .cm-completionLabel')
  ).toHaveText('\\frac')
  await page.screenshot({ path: 'test-results/formula.png' })
  await page.keyboard.press('Enter')
  await page.keyboard.type('u')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.type('v')
  await page.keyboard.press('Tab')
  await complete(page, '\\sqrt')
  await page.keyboard.type('h')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.type('+1')
  await expect(editor(page)).toHaveText('$\\frac{v}{\\sqrt{h}}+1$')
  await expect(page.locator('#paper .mfrac')).toHaveCount(1)
})
test('aligned environment, norm template, plain text and fenced code', async ({ page }) => {
  await fresh(page)
  await page.keyboard.press('Control+Shift+m')
  await complete(page, '\\aligned')
  for (const value of ['x', 'y', 'z', 'u']) {
    await page.keyboard.type(value)
    await page.keyboard.press('Tab')
  }
  await expect(page.locator('#paper .katex-display')).toHaveCount(1)
  await page.keyboard.press('F8')
  await expect(page.locator('#note')).toHaveText('未发现公式错误')
  await fresh(page)
  await page.keyboard.press('Control+m')
  await complete(page, '\\norm')
  await page.keyboard.type('u')
  await page.keyboard.press('Tab')
  await expect(editor(page)).toHaveText('$\\lVert u \\rVert$')
  await fresh(page)
  await page.keyboard.type('~~~\n$\\frac')
  await page.waitForTimeout(200)
  await expect(page.locator('.cm-tooltip-autocomplete')).toHaveCount(0)
})
test('pipe protection, diagnostics, close cancellation and drop unsafe markup', async ({ page }) => {
  await fresh(page)
  await page.keyboard.insertText(
    '| A | B | C |\n|---|---|---|\n| 1 | $P(A | B)$ | last |\n\n$\\notACommand{x}$\n\n<script>throw Error(1)</script>'
  )
  await expect(page.locator('#paper td')).toHaveCount(3)
  await expect(page.locator('#paper td').last()).toHaveText('last')
  await expect(page.locator('#paper script')).toHaveCount(0)
  await page.keyboard.press('F8')
  await expect(page.locator('.err-line')).toHaveText('L5')
  await page.locator('.err-line').click()
  await expect(page.locator('#position')).toContainText('行 5')
  await page.keyboard.press('Control+w')
  await page.locator('#prompt').getByText('取消').click()
  await expect(page.getByRole('tab')).toHaveCount(2)
  await page.keyboard.press('Control+w')
  await page.locator('#prompt').getByText('不保存').click()
  await expect(page.getByRole('tab')).toHaveCount(1)
})
test('export includes every paragraph in 6001 lines and embeds KaTeX fonts', async ({ page }) => {
  await fresh(page)
  const text = Array.from({ length: 6001 }, (_, i) => (i % 2 ? '' : 'MARK' + (i + 1))).join('\n')
  const opening = page.waitForEvent('filechooser')
  await page.locator('#more').click()
  await page.locator('#open').click()
  await (
    await opening
  ).setFiles({ name: 'long.md', mimeType: 'text/markdown', buffer: Buffer.from(text) })
  await expect(page.locator('#paper p').last()).toHaveText('MARK6001')
  await page.locator('#more').click()
  const dl = page.waitForEvent('download', { timeout: 12000 })
  await page.locator('#export').click()
  const html = await readFile(await (await dl).path(), 'utf8')
  expect(html.match(/MARK\d+/g)?.length).toBe(3001)
  expect(html).toContain('MARK6001')
  expect(html).toMatch(/data:[^;]*;base64,/)
})

test('matrix slots, instant Tab, and a literal double backslash', async ({ page }) => {
  await fresh(page)
  await page.keyboard.press('Control+Shift+m')
  await page.keyboard.type('\\pmatrix')
  await page.keyboard.press('Tab')
  for (const c of ['1', '2', '3', '4']) {
    await page.keyboard.type(c)
    await page.keyboard.press('Tab')
  }
  await expect(page.locator('#paper .katex-display')).toHaveCount(1)
  await expect(editor(page)).toContainText('\\begin{pmatrix}')
  await expect(editor(page)).toContainText('\\end{pmatrix}')
  await page.keyboard.press('F8')
  await expect(page.locator('#note')).toHaveText('未发现公式错误')
})
test('paste a long document and preserve footnotes and relative links on export', async ({ page }) => {
  await fresh(page)
  const data =
    Array.from({ length: 6001 }, (_, i) => (i % 2 ? '' : 'P' + (i + 1))).join('\n') +
    '\n\nNote[^1]\n\n[^1]: footnote\n\n[local](file:///D:/private/a.md)'
  await editor(page).evaluate((node, text) => {
    const clip = new DataTransfer()
    clip.setData('text/plain', text)
    node.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: clip, bubbles: true, cancelable: true })
    )
  }, data)
  await expect(page.locator('#paper .footnote-ref')).toHaveCount(1)
  const dl = page.waitForEvent('download')
  await page.locator('#more').click()
  await page.locator('#export').click()
  const html = await readFile(await (await dl).path(), 'utf8')
  expect(html.match(/P\d+<\/p>/g)?.length).toBe(3001)
  expect(html).not.toContain('D:/private')
  expect(html).toContain('class="footnote-ref"')
})

test('a completed Greek letter does not trap Tab inside a fraction', async ({ page }) => {
  await fresh(page)
  await page.keyboard.press('Control+m')
  await complete(page, '\\frac')
  await complete(page, '\\alpha')
  await page.keyboard.press('Tab')
  await page.keyboard.type('h')
  await expect(editor(page)).toHaveText('$\\frac{\\alpha}{h}$')
})
test('one thousand equations render with the final heading in the preview', async ({ page }) => {
  const source =
    Array.from({ length: 1000 }, (_, i) => '$u_{' + (i + 1) + '}=\\lVert e_h\\rVert$').join('\n\n') +
    '\n\n## END-1000'
  const open = page.waitForEvent('filechooser')
  await page.locator('#more').click()
  await page.locator('#open').click()
  await (
    await open
  ).setFiles({ name: 'formula.md', mimeType: 'text/markdown', buffer: Buffer.from(source) })
  await expect(page.locator('#paper .katex')).toHaveCount(1000, { timeout: 12000 })
  await expect(page.locator('#paper h2')).toHaveText('END-1000')
})
