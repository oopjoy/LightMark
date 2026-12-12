import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
declare global {
  interface Window {
    exportsMade: { format: string; name: string; html: string }[]
    printCalls: number
    recentDocs: string[]
  }
}
test.beforeEach(async ({ page }) => {
  page.on('pageerror', (error) => {
    throw error
  })
  await page.addInitScript(() => {
    window.exportsMade = []
    window.recentDocs = ['D:\\笔记\\有限元.md', 'D:\\研究\\时间离散.md']
    window.printCalls = 0
    window.print = () => {
      window.printCalls++
    }
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: 'main' },
          currentWebview: { windowLabel: 'main', label: 'main' }
        },
        transformCallback: () => 1,
        async invoke(cmd: string, args: { format: string; name: string; html: string; path: string }) {
          switch (cmd) {
            case 'startup':
              return []
            case 'plugin:window|is_maximized':
              return false
            case 'recent_files':
              return [...window.recentDocs]
            case 'record_recent':
              window.recentDocs = [args.path, ...window.recentDocs.filter((x) => x !== args.path)]
              return
            case 'clear_recent':
              window.recentDocs = []
              return
            case 'read_document':
              return {
                path: args.path,
                revision: 'one',
                content: '# ' + args.path.split('\\').pop() + '\n\n公式 $u_h$。',
                recovery: null,
                bom: false,
                crlf: false
              }
            case 'export_document':
              window.exportsMade.push(args)
              return args.format === 'png' ? null : 'C:\\out\\' + args.name
            case 'check_local_update':
              return '0.1.10'
            default:
              return 1
          }
        }
      }
    })
  })
  await page.goto('/')
  await expect(page.locator('#paper h1')).toHaveText('LightMark')
})

test('file export takes current unsaved full document, has no print action, Ctrl+P exports PDF', async ({
  page
}) => {
  await page.locator('#theme').click()
  await page.locator('#editor').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('\n\n## UNSAVED_END')
  await page.locator('#more').click()
  await expect(page.locator('#menu')).not.toContainText('打印')
  await page.locator('#pdf').click()
  await expect(page.locator('#note')).toContainText('使用示例.pdf')
  await page.keyboard.press('Control+p')
  await expect.poll(() => page.evaluate(() => window.exportsMade.length)).toBe(2)
  await page.locator('#more').click()
  await page.locator('#png').click()
  await expect(page.locator('#note')).toHaveText('已取消导出')
  const formats = await page.evaluate(() =>
    window.exportsMade.map((v) => [
      v.format,
      v.name,
      v.html.includes('UNSAVED_END'),
      v.html.includes('class="katex"')
    ])
  )
  expect(formats).toEqual([
    ['pdf', '使用示例.pdf', true, true],
    ['pdf', '使用示例.pdf', true, true],
    ['png', '使用示例.png', true, true]
  ])
  expect(await page.evaluate(() => window.printCalls)).toBe(0)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('.tab.dirty')).toHaveCount(1)
})
test('recent file submenu opens, moves, deduplicates and clears paths', async ({ page }) => {
  const open = async () => {
    await page.locator('#more').click()
    await page.locator('#recent').click()
    await expect(page.locator('#recentMenu')).toBeVisible()
  }
  await open()
  const entries = page.locator('#recentMenu strong')
  await expect(entries).toHaveText(['有限元.md', '时间离散.md'])
  await page.screenshot({ path: 'test-results/recent.png' })
  await entries.last().click()
  await expect(page.getByRole('tab')).toHaveText('时间离散.md')
  await open()
  await expect(entries.first()).toHaveText('时间离散.md')
  await entries.first().click()
  await expect(page.getByRole('tab')).toHaveCount(1)
  await open()
  await page.locator('#clearRecent').click()
  await page.locator('#prompt button.primary').click()
  await open()
  await expect(page.locator('#recentMenu')).toContainText('暂无')
  await expect(page.getByRole('tab')).toHaveText('时间离散.md')
})
test('help opens next to File, shows shortcuts, version and checks local and configured releases', async ({
  page
}) => {
  const button = page.locator('#help')
  const dialog = page.locator('#helpDialog')
  await button.click()
  await expect(page.locator('#helpMenu')).toBeVisible()
  await page.screenshot({ path: 'test-results/help.png' })
  await page.locator('#about').click()
  await expect(dialog).toContainText(version)
  await page.keyboard.press('Escape')
  await page.keyboard.press('F1')
  await expect(dialog).toContainText('Ctrl+P')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Alt+h')
  await page.locator('#updates').click()
  await expect(dialog).toContainText('0.1.10')
  await expect(dialog).toContainText('未配置在线更新源')
  await page.route('https://api.github.com/repos/test/notes/releases/latest', (route) =>
    route.fulfill({ json: { tag_name: 'v0.1.11' } })
  )
  await page.locator('#helpBody summary').click()
  await page.locator('#githubSource').fill('test/notes')
  await page.locator('#checkAgain').click()
  await expect(page.locator('#onlineVersion')).toContainText('发现新版本 v0.1.11')
  await expect(page.locator('#onlineVersion button')).toHaveText('查看发布说明')
})
