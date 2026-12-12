import { test, expect, type Page } from '@playwright/test'
import { DEFAULT_ACCENT, displayAccent } from '../src/accent'

const accent = (page: Page) =>
  page.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--accent').trim())
const saved = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('lightmark.preferences.v1')!).accentColor)
const openSettings = async (page: Page) => {
  await page.locator('#settings').click()
  await expect(page.locator('#accentHex')).toBeVisible()
}
test.beforeEach(async ({ page }) => {
  page.on('pageerror', (e) => {
    throw e
  })
  await page.goto('/')
  await expect(page.locator('#paper h1')).toHaveText('LightMark')
})

test('blue default, six presets, custom values, dark contrast, persistence and reset', async ({
  page
}) => {
  expect(await accent(page)).toBe(DEFAULT_ACCENT)
  await page.locator('#outlineToggle').click()
  await openSettings(page)
  const hex = page.locator('#accentHex'),
    picker = page.locator('[data-key=accentColor]')
  await expect(hex).toHaveValue(DEFAULT_ACCENT.toUpperCase())
  await expect(page.locator('.swatch')).toHaveCount(6)
  await page.screenshot({ path: 'test-results/settings.png' })
  await page.getByRole('radio', { name: '紫罗兰' }).check()
  expect(await saved(page)).toBe('#873bc8')
  expect(await accent(page)).toBe('#873bc8')
  await expect(page.locator('#split')).toHaveCSS('color', 'rgb(135, 59, 200)')
  await expect(page.locator('#headings .current')).toHaveCSS('color', 'rgb(135, 59, 200)')
  await expect(picker).toHaveValue('#873bc8')
  await hex.fill('aa1144')
  await hex.press('Enter')
  await expect(hex).toHaveValue('#AA1144')
  await expect(picker).toHaveValue('#aa1144')
  await hex.fill('not-a-hex')
  await hex.blur()
  await expect(hex).toHaveValue('#AA1144')
  await picker.evaluate((node: HTMLInputElement) => {
    node.value = '#283898'
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(await accent(page)).toBe('#283898')
  await page.keyboard.press('Escape')
  await page.locator('#theme').click()
  expect(await accent(page)).toBe(displayAccent('#283898', 'dark'))
  expect(await saved(page)).toBe('#283898')
  await page.reload()
  await openSettings(page)
  await expect(hex).toHaveValue('#283898')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.screenshot({ path: 'test-results/settings-dark.png' })
  await page.getByRole('button', { name: '恢复默认外观' }).click()
  await expect(hex).toHaveValue(DEFAULT_ACCENT.toUpperCase())
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  expect(await accent(page)).toBe(DEFAULT_ACCENT)
})

test('a custom accent updates a second window without changing its mode', async ({ page, context }) => {
  const other = await context.newPage()
  await other.goto('/')
  await other.locator('#theme').click()
  await openSettings(page)
  await page.getByRole('radio', { name: '玫红' }).check()
  await expect.poll(() => accent(other)).toBe(displayAccent('#be185d', 'dark'))
  await expect(other.locator('html')).toHaveAttribute('data-theme', 'dark')
})

test('compact layout keeps every tool on the right even with overflow tabs', async ({ page }) => {
  await expect(page.locator('.lane')).toHaveCount(0)
  await expect(page.locator('#tabTools button')).toHaveCount(7)
  await expect(page.locator('#tabTools')).not.toContainText('实时预览')
  await expect(page.locator('#tabTools')).not.toContainText('源码')
  for (const width of [1320, 780]) {
    if (width === 780) for (let n = 0; n < 13; n++) await page.locator('#plus').click()
    await page.setViewportSize({ width, height: 740 })
    const layout = await page.evaluate(() => {
      const rect = (id: string) => document.getElementById(id)!.getBoundingClientRect()
      const tools = rect('tabTools'),
        row = rect('toprow')
      return {
        clear: rect('plus').right <= tools.left + 1 && rect('tabs').right <= rect('plus').left + 1,
        right: innerWidth - tools.right,
        aligned: tools.top >= row.top && tools.bottom <= row.bottom,
        gap: Math.abs(rect('paper').top - row.bottom) + Math.abs(rect('editors').top - row.bottom),
        overflow: document.getElementById('tabs')!.scrollWidth > rect('tabs').width + 1
      }
    })
    expect(layout.clear).toBeTruthy()
    expect(layout.aligned).toBeTruthy()
    expect(layout.right).toBeLessThanOrEqual(12)
    expect(layout.gap).toBeLessThanOrEqual(1)
    expect(layout.overflow).toBe(width === 780)
    await expect(page.locator('#tabs [aria-selected=true]')).toBeInViewport({ ratio: 1 })
    for (const id of ['bold', 'italic', 'bullet', 'math', 'display', 'check', 'sync']) {
      await expect(page.locator('#' + id)).toBeInViewport({ ratio: 1 })
    }
  }
  await page.screenshot({ path: 'test-results/narrow.png' })
  await page.locator('#sync').click()
  await expect(page.locator('#sync')).toHaveAttribute('aria-pressed', 'false')
  await page.locator('#math').click()
  await page.keyboard.insertText('u_h')
  await expect(page.locator('#paper .katex')).toHaveCount(1)
  await page.locator('#check').click()
  await expect(page.locator('#note')).toHaveText('未发现公式错误')
  await page.locator('#editor').click()
  await expect(page.locator('#sync')).toBeHidden()
  await page.locator('#preview').click()
  await expect(page.locator('#formatTools')).toBeHidden()
  await page.locator('#split').click()
  await expect(page.locator('#tabTools button:visible')).toHaveCount(7)
})

test('outline starts collapsed with clean or legacy settings and toggles per window', async ({
  page
}) => {
  const outline = page.locator('#outline'),
    toggle = page.locator('#outlineToggle')
  await expect(outline).toBeHidden()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect((await page.locator('#sourcePane').boundingBox())!.x).toBe(0)
  await page.evaluate(() =>
    localStorage.setItem(
      'lightmark.preferences.v1',
      JSON.stringify({ showOutline: true, editorFontSize: 18, accentColor: '#873bc8' })
    )
  )
  await page.reload()
  await expect(page.locator('#paper h1')).toHaveText('LightMark')
  await expect(outline).toBeHidden()
  expect(await accent(page)).toBe('#873bc8')
  await expect(page.locator('.cm-editor')).toHaveCSS('font-size', '18px')
  await toggle.click()
  await expect(outline).toBeVisible()
  await expect(page.locator('#headings button').first()).toHaveText('LightMark')
  await page.keyboard.press('Control+Shift+o')
  await expect(outline).toBeHidden()
  await page.locator('#plus').click()
  await page.keyboard.insertText('# 第二份文档')
  await page.keyboard.press('Control+Shift+o')
  await expect(page.locator('#headings button')).toHaveText('第二份文档')
  await page.getByRole('tab').first().click()
  await expect(outline).toBeVisible()
  await page.reload()
  await expect(page.locator('#paper h1')).toHaveText('LightMark')
  await expect(outline).toBeHidden()
})

test('outline button is pinned before scrolling tabs and moves both panes with the drawer', async ({
  page
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const button = page.locator('#toprow > #outlineToggle:first-child')
  await expect(button).toBeVisible()
  await expect(page.locator('#titlebar #outlineToggle')).toHaveCount(0)
  const initial = (await button.boundingBox())!
  expect(initial.x + initial.width).toBeLessThanOrEqual((await page.locator('#tabs').boundingBox())!.x)
  for (const opening of [true, false]) {
    // Advance the actual CSS transition in controlled steps to test intermediate layout.
    const result = await page.evaluate(async () => {
      const panel = document.querySelector<HTMLElement>('#outline')!
      const inner = panel.querySelector<HTMLElement>('.outline-body')!
      const panes = document.querySelector<HTMLElement>('#panes')!
      function sample() {
        return {
          w: panel.getBoundingClientRect().width,
          full: inner.getBoundingClientRect().width,
          x: panes.getBoundingClientRect().left,
          opacity: Number(getComputedStyle(inner).opacity)
        }
      }
      const start = sample()
      document.querySelector<HTMLButtonElement>('#outlineToggle')!.click()
      const tracks = panel.getAnimations({ subtree: true })
      for (const track of tracks) {
        track.pause()
        track.currentTime = 65
      }
      const mid = sample()
      for (const track of tracks) track.finish()
      const end = sample()
      return { start, mid, end, inert: panel.inert }
    })
    const { start, mid, end } = result
    expect(mid.w).toBeGreaterThan(0)
    expect(mid.w).toBeLessThan(mid.full)
    expect(mid.x).toBeCloseTo(mid.w, 1)
    expect(mid.opacity).toBeGreaterThan(0)
    expect(mid.opacity).toBeLessThan(1)
    expect(start.w).toBeCloseTo(opening ? 0 : mid.full, 1)
    expect(end.w).toBeCloseTo(opening ? mid.full : 0, 1)
    expect(end.x).toBeCloseTo(end.w, 1)
    expect(result.inert).toBe(!opening)
    if (opening) await page.screenshot({ path: 'test-results/outline.png', animations: 'disabled' })
  }
  await page.setViewportSize({ width: 780, height: 540 })
  for (let n = 0; n < 10; n++) await page.locator('#plus').click()
  await expect.poll(() => page.locator('#tabs').evaluate((strip) => strip.scrollLeft)).toBeGreaterThan(0)
  expect((await button.boundingBox())!.x).toBe(initial.x)
  await button.click()
  await button.click()
  await button.click()
  await expect(page.locator('#outline')).toHaveCSS('width', '158px')
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Control+Shift+o')
  await expect(page.locator('#outline')).toBeHidden()
})
test('reduced motion opens and closes the outline immediately', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const open of [true, false]) {
    await page.locator('#outlineToggle').click()
    const result = await page
      .locator('#outline')
      .evaluate((el) => ({
        count: el.getAnimations({ subtree: true }).length,
        width: el.getBoundingClientRect().width
      }))
    expect(result.count).toBe(0)
    expect(result.width > 0).toBe(open)
  }
})
