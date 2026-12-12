import { test, expect, type Page } from '@playwright/test'

type Log = { cmd: string; args: Record<string, unknown> }
declare global {
  interface Window {
    draftCalls: Log[]
  }
}
async function mount(page: Page, scene: 'multiple' | 'untitled' | 'blank' | 'assets') {
  await page.addInitScript((which) => {
    const path = 'C:\\notes\\试验.md'
    window.draftCalls = []
    const old = {
      id: 'previous',
      content: '旧稿',
      revision: 'older',
      modifiedMs: 1000,
      legacy: false,
      stale: true
    }
    const main = { ...old, id: 'a', content: '窗口一', revision: 'valid', stale: false }
    const branches = [main, { ...main, id: 'b', content: '窗口二' }, old]
    const draft = {
      id: 'dd7aa21c-00be-47ae-ae6e-e959fc322ceb',
      name: '草稿.md',
      content: '从未保存的正文',
      modifiedMs: 4000
    }
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: 'main' },
          currentWebview: { label: 'main', windowLabel: 'main' }
        },
        transformCallback: () => 1,
        async invoke(cmd: string, args: Record<string, unknown>) {
          window.draftCalls.push({ cmd, args })
          if (cmd === 'startup') return ['multiple', 'assets'].includes(which) ? [path] : []
          if (cmd === 'pending_untitled') return which === 'untitled' ? [draft] : []
          if (cmd === 'resolve_untitled') return args.restore ? draft : null
          if (cmd === 'read_document')
            return {
              path,
              content:
                which === 'assets'
                  ? '![A](assets/a.png)\n\n![B][b]\n\n[b]: <figs/图 2.png>\n\n<img src="three.png">\n\n~~~md\n![sample](skip.png)\n~~~\n\n![D](file:///C:/outside/d.png)'
                  : '磁盘上的正文',
              crlf: false,
              bom: false,
              revision: 'valid',
              recovery: null,
              recoveries: branches.slice(0, which === 'multiple' ? 3 : 0)
            }
          if (cmd === 'save_document') return { path: 'C:\\other\\new.md', revision: 'new' }
          if (cmd === 'local_image') return 'data:image/png;base64,'
          if (cmd === 'plugin:window|is_maximized') return false
          return 1
        }
      }
    })
  }, scene)
  await page.goto('/')
}
const calls = (page: Page, cmd: string) =>
  page.evaluate((cmd) => window.draftCalls.filter((c) => c.cmd === cmd), cmd)
const editor = (page: Page) => page.locator('.editor-wrap:visible .cm-content')
test('different window drafts and stale disk edits can be recovered without overwriting each other', async ({
  page
}) => {
  await mount(page, 'multiple')
  const dialog = page.locator('#prompt')
  for (const expected of ['窗口一', '窗口二', '旧稿']) {
    await expect(dialog).toContainText(expected)
    if (expected === '旧稿') await expect(dialog).toContainText('磁盘版本已更改')
    await dialog.locator('button.primary').click()
  }
  await expect(page.locator('.tab.dirty')).toHaveCount(3)
  await expect(editor(page)).toContainText('窗口一')
  await page.getByRole('tab').nth(1).click()
  await expect(editor(page)).toContainText('窗口二')
  await page.getByRole('tab').last().click()
  await expect(editor(page)).toContainText('旧稿')
  expect((await calls(page, 'resolve_recovery')).map((x) => [x.args.id, x.args.restore])).toEqual([
    ['a', true],
    ['b', false],
    ['previous', false]
  ])
  expect((await calls(page, 'save_document')).length).toBe(0)
  await page.keyboard.press('Control+s')
  await expect.poll(async () => (await calls(page, 'save_document')).length).toBe(1)
  expect((await calls(page, 'save_document'))[0].args.path).toBeNull()
  await expect(page.locator('.tab.dirty')).toHaveCount(2)
})
test('cancel a recovery decision leaves that slot for another launch', async ({ page }) => {
  await mount(page, 'multiple')
  const dialog = page.locator('#prompt')
  for (const name of ['窗口一', '窗口二', '旧稿']) {
    await expect(dialog).toContainText(name)
    await dialog.getByText('取消').click()
  }
  await expect(editor(page)).toContainText('磁盘上的正文')
  expect(await calls(page, 'resolve_recovery')).toEqual([])
})
test('recover an unnamed note then save clears only its own slot', async ({ page }) => {
  await mount(page, 'untitled')
  await page.locator('#prompt button.primary').click()
  await expect(editor(page)).toHaveText('从未保存的正文')
  await expect(page.locator('.tab.dirty')).toHaveCount(1)
  await page.keyboard.press('Control+s')
  await expect(page.getByRole('tab')).toHaveText('new.md')
  await expect.poll(async () => (await calls(page, 'untitled_draft')).at(-1)?.args.content).toBeNull()
  expect((await calls(page, 'untitled_draft')).at(-1)?.args.id).toBe(
    'dd7aa21c-00be-47ae-ae6e-e959fc322ceb'
  )
})
test('unnamed documents receive separate recovery records without normal session restore', async ({
  page
}) => {
  await mount(page, 'blank')
  for (const t of ['第一个', '第二个']) {
    await page.locator('#plus').click()
    await page.keyboard.insertText(t)
  }
  await expect.poll(async () => (await calls(page, 'untitled_draft')).length).toBe(2)
  const records = await calls(page, 'untitled_draft')
  expect(new Set(records.map((d) => d.args.id)).size).toBe(2)
  expect(records.map((d) => d.args.content)).toEqual(['第一个', '第二个'])
  await page.keyboard.press('Control+r')
  await page.keyboard.press('F5')
  await expect(editor(page)).toHaveText('第二个')
  await expect(page.getByRole('tab')).toHaveCount(3)
})
test('save as sends only actual relative image references and preserves Markdown', async ({ page }) => {
  await mount(page, 'assets')
  await expect(page.getByRole('tab')).toHaveText('试验.md')
  await page.locator('#more').click()
  await page.locator('#saveAs').click()
  await expect.poll(async () => (await calls(page, 'save_document')).length).toBe(1)
  const args = (await calls(page, 'save_document'))[0].args
  expect(args.images).toEqual([
    'file:///C:/notes/assets/a.png',
    'file:///C:/notes/figs/%E5%9B%BE%202.png',
    'file:///C:/notes/three.png'
  ])
  expect(args.content).toContain('![sample](skip.png)')
})
