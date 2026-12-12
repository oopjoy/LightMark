import { test, expect, type Page } from '@playwright/test'

type PasteRequest = { path: string; data: string; directory: string; perDocument: boolean }
declare global {
  interface Window {
    imageProbe: {
      directories: string[]
      choice: string | null
      writes: PasteRequest[]
      wait: boolean
      finish?: () => void
    }
  }
}
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a7sAAAAASUVORK5CYII='
const folder = 'D:\\研究 资料\\共享截图'
const file = 'C:\\笔记\\实验 1.md'
const prefs = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('lightmark.preferences.v1')!))
const editor = (page: Page) => page.locator('.editor-wrap:visible .cm-content')
const writes = (page: Page) => page.evaluate(() => window.imageProbe.writes)
async function paste(page: Page) {
  await editor(page).evaluate((node, payload) => {
    const clip = new DataTransfer()
    const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0))
    clip.items.add(new File([bytes], 'image.png', { type: 'image/png' }))
    node.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: clip, cancelable: true, bubbles: true })
    )
  }, png)
}
test.beforeEach(async ({ page }) => {
  page.on('pageerror', (e) => {
    throw e
  })
  await page.addInitScript(
    ({ path, choice, payload }) => {
      const probe: Window['imageProbe'] = (window.imageProbe = {
        choice,
        directories: [],
        writes: [],
        wait: false
      })
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          metadata: {
            currentWindow: { label: 'main' },
            currentWebview: { windowLabel: 'main', label: 'main' }
          },
          transformCallback: () => 1,
          async invoke(cmd: string, args: PasteRequest) {
            if (cmd === 'startup') return [path]
            if (cmd === 'read_document')
              return {
                path,
                content: '',
                revision: 'one',
                crlf: false,
                bom: false,
                recovery: null,
                recoveries: []
              }
            if (cmd === 'image_directories') return [...probe.directories]
            if (cmd === 'choose_image_directory') {
              if (probe.choice) probe.directories.push(probe.choice)
              return probe.choice
            }
            if (cmd === 'paste_image') {
              probe.writes.push(args)
              if (probe.wait)
                await new Promise<void>((resolve) => {
                  probe.finish = resolve
                })
              return args.directory.startsWith('D:')
                ? 'file:///D:/Images/paste-sample.png'
                : 'images/paste-sample.png'
            }
            if (cmd === 'local_image') return 'data:image/png;base64,' + payload
            return 1
          }
        }
      })
    },
    { path: file, choice: folder, payload: png }
  )
  await page.goto('/')
  await expect(page.getByRole('tab')).toHaveText('实验 1.md')
})

test('relative screenshot folders reject escapes and survive reopening settings', async ({ page }) => {
  await page.locator('#settings').click()
  const path = page.locator('[data-key=imageRelativeDir]')
  await expect(path).toHaveValue('assets')
  await path.fill('图片 资料\\附图')
  await page.locator('[data-key=imagePerDocument]').check()
  await expect(page.locator('#imageExample')).toContainText('图片 资料/附图/笔记/')
  for (const invalid of [
    '../上级目录',
    'assets/../escape',
    'C:\\外部',
    '\\\\共享目录',
    '/root',
    'CON'
  ]) {
    await path.fill(invalid)
    await expect(page.locator('#imagePathError')).toBeVisible()
    expect((await prefs(page)).imageRelativeDir).toBe('图片 资料/附图')
  }
  await page.keyboard.press('Escape')
  await page.locator('#settings').click()
  await expect(path).toHaveValue('图片 资料/附图')
  await expect(page.locator('[data-key=imagePerDocument]')).toBeChecked()
  await page.screenshot({ path: 'test-results/image-settings.png' })
  await page.keyboard.press('Escape')
  await paste(page)
  await expect.poll(() => writes(page)).toHaveLength(1)
  expect((await writes(page))[0]).toMatchObject({
    directory: '图片 资料/附图',
    perDocument: true,
    path: file,
    data: png
  })
  await expect(editor(page)).toContainText('images/paste-sample.png')
})

test('only native-picked folders become absolute destinations, and picker cancellation preserves the previous mode', async ({
  page
}) => {
  const mode = page.locator('[data-key=imagePathMode]')
  await page.locator('#settings').click()
  await page.evaluate(() => {
    window.imageProbe.choice = null
  })
  await mode.selectOption('absolute')
  await expect(mode).toHaveValue('relative')
  await page.evaluate((dir) => {
    window.imageProbe.choice = dir
  }, folder)
  await mode.selectOption('absolute')
  await expect(page.locator('#imageAbsoluteDir')).toHaveValue(folder)
  await page.keyboard.press('Escape')
  await page.locator('#settings').click()
  await expect(mode).toHaveValue('absolute')
  await expect(page.locator('#imageAbsoluteDir')).toHaveValue(folder)
  await page.evaluate(() => {
    window.imageProbe.choice = null
  })
  await page.locator('#chooseImageDirectory').click()
  await expect(page.locator('#imageAbsoluteDir')).toHaveValue(folder)
  await page.keyboard.press('Escape')
  await paste(page)
  await expect.poll(() => writes(page)).toHaveLength(1)
  expect((await writes(page))[0].directory).toBe(folder)
  await expect(editor(page)).toContainText('file:///D:/Images/paste-sample.png')
})

test('inline mode and unnamed notes embed pasted screenshots without writing files', async ({
  page
}) => {
  await page.locator('#settings').click()
  const storage = page.locator('[data-key=imageStorage]')
  await storage.selectOption('inline')
  await expect(page.locator('#imageFileOptions')).toBeHidden()
  await page.keyboard.press('Escape')
  await paste(page)
  await expect(editor(page)).toContainText('data:image/png;base64,' + png)
  await page.locator('#settings').click()
  await expect(storage).toHaveValue('inline')
  await storage.selectOption('files')
  await page.keyboard.press('Escape')
  await page.locator('#plus').click()
  await paste(page)
  await expect(editor(page)).toContainText('data:image/png;base64,' + png)
  expect(await writes(page)).toEqual([])
})

test('a slow screenshot save does not replace intervening edits', async ({ page }) => {
  await page.evaluate(() => {
    window.imageProbe.wait = true
  })
  await paste(page)
  await expect.poll(() => writes(page)).toHaveLength(1)
  await page.keyboard.insertText('保留输入')
  await page.evaluate(() => window.imageProbe.finish!())
  await expect(page.locator('#note')).toContainText('粘贴位置已变化')
  await expect(editor(page)).toHaveText('保留输入')
})
