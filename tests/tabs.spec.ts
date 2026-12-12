import { test, expect, type Page } from '@playwright/test'

type RequestLog = { cmd: string; args: Record<string, unknown> }
declare global {
  interface Window {
    tabLog: RequestLog[]
    ack?: (success: boolean) => void
    copied?: string
  }
}
const first = 'D:\\临时测试\\求解器对比.md'
const second = 'D:\\临时测试\\有限元笔记.md'
const tabs = (page: Page) => page.getByRole('tab')
const editor = (page: Page) => page.locator('.editor-wrap:visible .cm-content')
const popup = (page: Page) => page.locator('#tabMenu')
async function setup(page: Page, payload?: unknown) {
  await page.addInitScript(
    ({ paths, transfer, note }) => {
      window.tabLog = []
      const label = transfer ? 'note-0' : 'main'
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (s: string) => {
            window.copied = s
          }
        }
      })
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label }, currentWebview: { windowLabel: label, label } },
          transformCallback: () => 1,
          async invoke(cmd: string, args: Record<string, unknown>) {
            window.tabLog.push({ cmd, args })
            if (cmd === 'startup') return paths
            if (cmd === 'read_document')
              return {
                path: args.path,
                revision: 'abc',
                content: args.path === paths[0] ? '# 求解器对比\n\n$u_h$' : note,
                crlf: false,
                bom: false,
                recovery: null
              }
            if (cmd === 'rename_document') return 'D:\\临时测试\\' + args.name
            if (cmd === 'plugin:window|is_maximized') return false
            if (cmd === 'take_note') return transfer
            if (cmd === 'detach_note')
              return new Promise((resolve, reject) => {
                window.ack = (success) => (success ? resolve(true) : reject('窗口未就绪'))
              })
            return 1
          }
        }
      })
    },
    {
      paths: [first, second],
      transfer: payload ?? null,
      note: '# 有限元误差分析\n\n## 泊松方程的弱形式\n\n设 $V_h \\subset H_0^1(\\Omega)$。求 $u_h \\in V_h$，使得对任意 $v_h \\in V_h$ 均有\n\n$$\n(\\nabla u_h, \\nabla v_h) = (f,v_h).\n$$\n\n## 误差估计\n\n记 $e_h=u-u_h$，在解足够光滑时，线性有限元满足\n\n$$\n\\begin{aligned}\n\\lVert e_h \\rVert_{L^2} &\\le C h^2,\\\\\n\\lVert \\nabla e_h \\rVert_{L^2} &\\le C h.\n\\end{aligned}\n$$\n\n## 网格加密示例\n\n| 网格尺寸 | $L^2$ 误差 | 收敛阶 |\n| --- | ---: | ---: |\n| $1/16$ | $3.20\\times10^{-3}$ | — |\n| $1/32$ | $8.00\\times10^{-4}$ | 2.00 |\n| $1/64$ | $2.00\\times10^{-4}$ | 2.00 |'
    }
  )
  await page.goto('/')
  await expect(tabs(page)).toHaveCount(payload ? 1 : 2)
}
const requests = (page: Page, cmd: string) =>
  page.evaluate((cmd) => window.tabLog.filter((r) => r.cmd === cmd), cmd)

test('single title bar, file actions, controls, navigation and viewport bounds', async ({ page }) => {
  await setup(page)
  await expect(page.locator('.brand')).toHaveCount(0)
  await expect(page.locator('#titlebar')).toHaveAttribute('data-tauri-drag-region', 'deep')
  expect((await page.locator('#toprow').boundingBox())!.y).toBeLessThanOrEqual(38)
  await expect(page.locator('#new')).toBeHidden()
  await page.locator('#more').click()
  await expect(page.locator('#menu > button')).toHaveCount(9)
  for (const id of ['new', 'open', 'recent', 'save', 'saveAs', 'reload', 'export', 'pdf', 'png'])
    await expect(page.locator('#menu #' + id)).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: 'test-results/file-menu.png' })
  await page.keyboard.press('Escape')
  await expect(page.locator('#menu')).toBeHidden()
  await page.keyboard.press('Alt+f')
  await expect(page.locator('#new')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.locator('#open')).toBeFocused()
  await page.keyboard.press('Escape')
  for (const [id, command] of [
    ['minimize', 'minimize'],
    ['maximize', 'toggle_maximize'],
    ['windowClose', 'close']
  ]) {
    await page.locator('#' + id).click()
    expect((await requests(page, 'plugin:window|' + command)).length).toBe(1)
  }
  await page.setViewportSize({ width: 780, height: 520 })
  const modes = (await page.locator('.modes').boundingBox())!
  expect(modes.x).toBeGreaterThan((await page.locator('#help').boundingBox())!.x + 32)
  expect(modes.x + modes.width).toBeLessThan((await page.locator('.actions').boundingBox())!.x)
  await page.locator('#more').click()
  await page.locator('#new').click()
  await expect(tabs(page)).toHaveCount(3)
  await tabs(page).last().click({ button: 'right' })
  await expect(page.locator('#copyPath')).toBeDisabled()
  await expect(page.locator('#showDirectory')).toBeDisabled()
  await page.locator('#rename').click()
  await page.locator('#renameInput').fill('试写')
  await page.keyboard.press('Enter')
  await expect(tabs(page).last()).toHaveText('试写.md')
})
test('the six actions target the right-clicked tab without activating the wrong document', async ({
  page
}) => {
  await setup(page)
  const menu = popup(page)
  await tabs(page).first().click({ button: 'right' })
  await expect(menu.locator('button')).toHaveText([
    '在新窗口打开',
    '移动到新窗口',
    '关闭所有',
    '复制文件路径',
    '打开所在目录',
    '重命名'
  ])
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: 'test-results/tab-menu.png' })
  await page.locator('#copyPath').click()
  expect(await page.evaluate(() => window.copied)).toBe(first)
  await expect(tabs(page).last()).toHaveAttribute('aria-selected', 'true')
  await tabs(page).first().click({ button: 'right' })
  await page.locator('#showDirectory').click()
  expect((await requests(page, 'show_directory'))[0].args.path).toBe(first)
  await tabs(page).first().click({ button: 'right' })
  await page.locator('#rename').click()
  await page.locator('#renameInput').fill('../test.md')
  await page.keyboard.press('Enter')
  await expect(page.locator('#renamePrompt')).toBeVisible()
  await page.locator('#renameInput').fill('第一份修改')
  await page.keyboard.press('Enter')
  await expect(tabs(page).first()).toHaveText('第一份修改.md')
  expect((await requests(page, 'rename_document'))[0].args).toEqual({
    path: first,
    name: '第一份修改.md',
    revision: 'abc'
  })
  await expect(tabs(page).last()).toHaveAttribute('aria-selected', 'true')
  await tabs(page).first().click({ button: 'right' })
  await page.locator('#paper').click({ position: { x: 12, y: 12 } })
  await expect(menu).toBeHidden()
})
test('cancel close all preserves every tab, discard all leaves a blank document', async ({ page }) => {
  await setup(page)
  for (const i of [1, 0]) {
    await tabs(page).nth(i).click()
    await page.keyboard.insertText('编辑' + i)
  }
  await tabs(page).last().click({ button: 'right' })
  await page.locator('#closeAll').click()
  await page.locator('#prompt').getByText('不保存').click()
  await page.locator('#prompt').getByText('取消').click()
  await expect(tabs(page)).toHaveCount(2)
  await expect(page.locator('.tab.dirty')).toHaveCount(2)
  await tabs(page).first().click({ button: 'right' })
  await page.locator('#closeAll').click()
  for (const i of [1, 2]) await page.locator('#prompt').getByText('不保存').click()
  await expect(tabs(page)).toHaveCount(1)
  await expect(editor(page)).toHaveText('')
})
test('copy and move wait for acknowledgement, preserving unsaved text, undo and selection', async ({
  page,
  context
}) => {
  await setup(page)
  await editor(page).click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('未保存')
  await tabs(page).last().click({ button: 'right' })
  await page.locator('#openWindow').click()
  await expect.poll(async () => (await requests(page, 'detach_note')).length).toBe(1)
  await page.evaluate(() => window.ack!(true))
  await expect(tabs(page)).toHaveCount(2)
  await tabs(page).last().click({ button: 'right' })
  await page.locator('#moveWindow').click()
  await expect.poll(async () => (await requests(page, 'detach_note')).length).toBe(2)
  await page.evaluate(() => window.ack!(false))
  await expect(page.locator('#note')).toHaveText('窗口未就绪')
  await expect(tabs(page)).toHaveCount(2)
  await tabs(page).last().click({ button: 'right' })
  await page.locator('#moveWindow').click()
  await expect.poll(async () => (await requests(page, 'detach_note')).length).toBe(3)
  const payload = (await requests(page, 'detach_note'))[2].args.payload
  const other = await context.newPage()
  await setup(other, payload)
  await expect(editor(other)).toContainText('未保存')
  await expect(other.locator('.tab.dirty')).toHaveCount(1)
  await expect.poll(async () => (await requests(other, 'note_ready')).length).toBe(1)
  await expect(tabs(page)).toHaveCount(2)
  await page.evaluate(() => window.ack!(true))
  await expect(tabs(page)).toHaveCount(1)
  await expect(tabs(page)).toHaveText('求解器对比.md')
  await other.keyboard.press('Control+z')
  await expect(editor(other)).not.toContainText('未保存')
  await expect(other.locator('.tab.dirty')).toHaveCount(0)
})
test('edits made while a window is loading never disappear from the original', async ({ page }) => {
  await setup(page)
  await tabs(page).first().click()
  await tabs(page).first().click({ button: 'right' })
  await page.locator('#moveWindow').click()
  await expect.poll(async () => (await requests(page, 'detach_note')).length).toBe(1)
  await editor(page).click()
  await page.keyboard.insertText('正在修改')
  await page.evaluate(() => window.ack!(true))
  await expect(page.locator('#note')).toHaveText('移动期间有新修改，原标签已保留。')
  await expect(tabs(page)).toHaveCount(2)
  await expect(editor(page)).toContainText('正在修改')
})
