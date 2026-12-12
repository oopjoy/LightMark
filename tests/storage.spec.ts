import { test, expect } from '@playwright/test'

// Exercise the real tab/dirty/close flow while controlling when storage acknowledges a write.
type Probe = {
  writes: string[]
  snapshots: (string | null)[]
  release?: () => void
}
declare global {
  interface Window {
    probe: Probe
  }
}
test('edits during slow save remain dirty, recoverable, then clean on the next save', async ({
  page
}) => {
  await page.addInitScript(() => {
    const probe: Probe = (window.probe = { writes: [], snapshots: [] })
    const path = 'C:\\notes\\example.md'
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: 'main' },
          currentWebview: { label: 'main', windowLabel: 'main' }
        },
        transformCallback: () => 1,
        async invoke(command: string, args: { content: string | null }) {
          if (command === 'startup') return [path]
          if (command === 'read_document')
            return { path, content: '', revision: '1', bom: false, crlf: false, recovery: null }
          if (command === 'recovery') {
            probe.snapshots.push(args.content)
            return
          }
          if (command === 'save_document') {
            probe.writes.push(args.content!)
            if (probe.writes.length === 1)
              await new Promise<void>((resolve) => {
                probe.release = resolve
              })
            return { path, revision: String(probe.writes.length + 1) }
          }
          return 1
        }
      }
    })
  })
  await page.goto('/')
  await expect(page.getByRole('tab')).toHaveText('example.md')
  await page.keyboard.insertText('first')
  await page.keyboard.press('Control+s')
  await expect.poll(() => page.evaluate(() => window.probe.writes)).toEqual(['first'])
  await page.keyboard.insertText(' + later')
  await page.evaluate(() => window.probe.release!())
  await expect.poll(() => page.evaluate(() => window.probe.snapshots)).toContain('first + later')
  await expect(page.locator('.tab')).toHaveClass(/dirty/)
  await page.keyboard.press('Control+s')
  await expect.poll(() => page.evaluate(() => window.probe.writes)).toEqual(['first', 'first + later'])
  await expect(page.locator('.tab')).not.toHaveClass(/dirty/)
  await expect.poll(() => page.evaluate(() => window.probe.snapshots.at(-1))).toBeNull()
})
