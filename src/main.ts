import { setupHelp, setupRecent } from './help'
import { installPreviewCopy } from './preview-copy'
import { applyAccent } from './accent'
import './styles.css'
import './shell.css'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import type { EditorView } from '@codemirror/view'
import {
  createEditor,
  serializeEditor,
  setEditorAppearance,
  openEditorFind,
  openEditorReplace,
  type EditorChangeHint
} from './editor'
import { applyMarkdownFormat, type MarkdownFormatAction } from './markdown-keymap'
import { collectMathErrors } from './markdown/math-errors'
import { createMathErrorsPanel } from './math-errors-panel'
import { extractOutlineHeadings } from './outline'
import { jumpEditorToLine, flashEditorLine } from './sync/jump'
import { normalizeConfig, applyAppearanceToDom, clamp } from './appearance'
import { createSettingsPanel } from './settings'
import { Preview, blobUrl, standalone, relativeImages } from './preview'
import {
  buildShell,
  el,
  showTheme,
  tabNode,
  tell,
  confirmAction,
  showMaximized,
  popups,
  promptName
} from './ui'
import { Queue, read, persist, empty, snapshot, basename, saveName, download } from './files'
import type { AppConfig, FileData, Mode } from './shared/types'
import { welcome } from './welcome'

buildShell()
const menus = popups()
const desktop = isTauri()
const native = desktop ? getCurrentWindow() : null
const error = (e: unknown) => tell(e, true)
const execute = (job: () => Promise<unknown>) => {
  void job().catch(error)
}
const prefKey = 'lightmark.preferences.v1'
function preferences() {
  try {
    // The outline is a per-window panel. Ignore the expanded state saved by older builds.
    const saved = JSON.parse(localStorage.getItem(prefKey) ?? '{}')
    return normalizeConfig({ ...saved, showOutline: false })
  } catch {
    return normalizeConfig({})
  }
}
let config = preferences()
let mode: Mode = 'split'
const tabs: Note[] = []
let active: Note
let newCount = 0
let quitting = false
let rendering = 0,
  fullRefresh = 0,
  diagnostics = 0
let pending: EditorChangeHint | undefined
let canPatch = true
let scrollSource: 'editor' | 'preview' | null = null
let lockUntil = 0
let scrollFrame = 0
const preview = new Preview(el('paper'), goToSource, (url) => {
  if (/^https?:\/\//i.test(url)) {
    if (desktop) execute(() => invoke('browse', { url }))
    else window.open(url, '_blank', 'noopener,noreferrer')
  } else tell('本地文件请通过“打开”或拖放载入')
})
installPreviewCopy(preview.root, menus)
const errors = createMathErrorsPanel({ onJump: goToSource })
el('errors').append(errors.el)
const settings = createSettingsPanel({ getConfig: () => config, onChange: changeConfig })
function appearance() {
  return {
    fontSize: config.editorFontSize,
    fontFamily: config.editorFontFamily,
    lineHeight: config.editorLineHeight,
    sourceColoring: config.sourceColoring,
    theme: config.theme
  }
}
function changeConfig(patch: Partial<AppConfig>) {
  config = normalizeConfig({ ...config, ...patch })
  applyAppearanceToDom(config)
  const fields = Object.keys(patch)
  if (!fields.length || fields.some((k) => k !== 'accentColor' && !k.startsWith('image'))) {
    preview.configure(config)
    el('sync').setAttribute('aria-pressed', String(config.syncScroll))
    showTheme(config.theme === 'dark')
    el('panes').style.setProperty('--split', String(config.splitRatio * 100) + '%')
    for (const tab of tabs) setEditorAppearance(tab.view, appearance())
    if (patch.liveMathCheck !== undefined) {
      clearTimeout(diagnostics)
      if (config.liveMathCheck) check()
      else errors.update([])
    }
  }
  try {
    const { showOutline: _panel, ...preferencesToSave } = config
    localStorage.setItem(prefKey, JSON.stringify(preferencesToSave))
  } catch (e) {
    error(e)
  }
}
window.addEventListener('storage', (event) => {
  if (event.key !== prefKey) return
  const saved = preferences()
  if (saved.accentColor !== config.accentColor) {
    config.accentColor = saved.accentColor
    applyAccent(config.accentColor, config.theme)
    settings.refreshAccent()
  }
  const { imageStorage, imagePathMode, imageRelativeDir, imageAbsoluteDir, imagePerDocument } = saved
  const images = { imageStorage, imagePathMode, imageRelativeDir, imageAbsoluteDir, imagePerDocument }
  if ((Object.keys(images) as (keyof typeof images)[]).some((key) => images[key] !== config[key])) {
    Object.assign(config, images)
    settings.refreshImages()
  }
})
function setMode(next: Mode) {
  mode = next
  el('panes').dataset.mode = mode
  el('formatTools').hidden = mode === 'preview'
  el('sync').hidden = mode !== 'split'
  for (const id of ['editor', 'split', 'preview'])
    el(id).setAttribute('aria-pressed', String(id === mode))
  if (active && !active.disposed && mode !== 'preview') {
    active.view.requestMeasure()
    active.view.focus()
  }
}
function goToSource(line: number) {
  if (mode === 'preview') setMode('split')
  jumpEditorToLine(active.view, line)
  flashEditorLine(active.view, line)
}
function goToPreview(line: number) {
  if (mode === 'editor') setMode('split')
  render()
  lockUntil = performance.now() + 750
  preview.jump(line)
}
function render(hint?: EditorChangeHint) {
  clearTimeout(rendering)
  pending = undefined
  if (!hint) {
    canPatch = true
    clearTimeout(fullRefresh)
  }
  preview.render(active.body(), active.file.path || active.imageOrigin || null, hint)
  outline()
}
function schedule(hint: EditorChangeHint) {
  if (!hint.isConservativeLocalEdit) canPatch = false
  if (pending)
    hint = {
      ...hint,
      fromLine: Math.min(hint.fromLine, pending.fromLine),
      toLine: Math.max(hint.toLine, pending.toLine)
    }
  pending = hint
  clearTimeout(rendering)
  clearTimeout(fullRefresh)
  rendering = window.setTimeout(() => render(canPatch ? pending : undefined), 110)
  fullRefresh = window.setTimeout(() => render(), 900)
  clearTimeout(diagnostics)
  errors.update([])
  if (config.liveMathCheck)
    diagnostics = window.setTimeout(check, active.view.state.doc.lines > 1500 ? 1500 : 650)
}
function setOutlineOpen(open: boolean) {
  const panel = el('outline')
  const button = el('outlineToggle')
  config.showOutline = open
  if (!open && panel.contains(document.activeElement)) button.focus({ preventScroll: true })
  panel.inert = !open
  panel.setAttribute('aria-hidden', String(!open))
  button.setAttribute('aria-controls', 'outline')
  button.setAttribute('aria-expanded', String(open))
  button.setAttribute('aria-pressed', String(open))
  button.title = (open ? '收起大纲' : '展开大纲') + '  Ctrl+Shift+O'
  if (open && active) outline()
}
function outline() {
  if (!config.showOutline) return
  const items = extractOutlineHeadings(active.body())
  const list = el('headings')
  list.replaceChildren()
  for (const item of items) {
    const b = document.createElement('button')
    b.dataset.line = String(item.line)
    b.innerText = item.text
    b.title = item.text
    b.style.paddingLeft = 12 + 12 * Math.min(4, item.level - 1) + 'px'
    b.onclick = () => {
      if (mode !== 'preview') goToSource(item.line)
      goToPreview(item.line)
    }
    list.append(b)
  }
  if (!items.length) list.textContent = '输入标题后在此导航'
  cursor()
}
function cursor() {
  const selection = active.view.state.selection.main
  const line = active.view.state.doc.lineAt(selection.head)
  el('position').textContent = '行 ' + line.number + '   列 ' + (selection.head - line.from + 1)
  if (!config.showOutline) return
  const nodes = Array.from(el('headings').querySelectorAll('button'))
  const current = nodes.reverse().find((b) => Number(b.dataset.line) <= line.number)
  for (const node of nodes) node.classList.toggle('current', node === current)
}
function check() {
  const found = collectMathErrors(active.body())
  errors.update(found)
  tell(found.length ? '发现 ' + found.length + ' 处公式错误' : '未发现公式错误', found.length > 0)
}
function sync(from: 'editor' | 'preview') {
  const now = performance.now()
  if (!active || !config.syncScroll || mode !== 'split' || (now < lockUntil && from !== scrollSource))
    return
  scrollSource = from
  lockUntil = now + 110
  cancelAnimationFrame(scrollFrame)
  const tab = active
  scrollFrame = requestAnimationFrame(() => {
    if (active !== tab) return
    const cm = tab.view,
      a = cm.scrollDOM,
      b = preview.host
    const source = from === 'editor' ? a : b,
      target = source === a ? b : a
    const end = source.scrollHeight - source.clientHeight
    const max = target.scrollHeight - target.clientHeight
    if (end <= 1 || max <= 1) return
    const y = source.scrollTop
    if (y <= 1 || y >= end - 1) {
      target.scrollTop = y <= 1 ? 0 : max
      return
    }
    // Interpolate between the adjacent source-mapped blocks, even for tall equations.
    const top = b.getBoundingClientRect().top
    let x0 = 0,
      y0 = 0,
      x1 = end,
      y1 = max
    for (const anchor of preview.anchors()) {
      if (anchor.startLine > cm.state.doc.lines) continue
      const py = anchor.element.getBoundingClientRect().top - top + b.scrollTop
      const ey = cm.lineBlockAt(cm.state.doc.line(anchor.startLine).from).top
      const [x, z] = from === 'editor' ? [ey, py] : [py, ey]
      if (x <= y) {
        x0 = x
        y0 = z
      } else {
        x1 = x
        y1 = z
        break
      }
    }
    target.scrollTop = clamp(y0 + ((y1 - y0) * (y - x0)) / Math.max(1, x1 - x0), 0, max)
  })
}
preview.host.onscroll = () => sync('preview')
preview.host.onwheel = () => {
  scrollSource = 'preview'
  lockUntil = 0
}

class Note {
  readonly element = tabNode()
  readonly holder = document.createElement('div')
  readonly queue = new Queue()
  view: EditorView
  timer = 0
  busy = false
  closing = false
  disposed = false
  sourceTop = 0
  previewTop = 0
  private cachedDoc?: EditorView['state']['doc']
  private cachedBody = ''
  count: number
  constructor(
    public file: FileData,
    public name: string,
    public tour = false,
    initial = file.content,
    restoredState?: unknown,
    readonly draftId: string = crypto.randomUUID(),
    public forceSave = false,
    public imageOrigin = ''
  ) {
    this.holder.className = 'editor-wrap'
    el('editors').append(this.holder)
    this.count = initial.match(/\S/gu)?.length ?? 0
    this.view = createEditor({
      parent: this.holder,
      doc: initial,
      restoredState,
      appearance: appearance(),
      onJumpToPreview: goToPreview,
      onSelectionChange: () => {
        if (this === active) cursor()
      },
      onChange: (delta, _, hint) => {
        this.count += delta
        this.refresh()
        if (this === active) schedule(hint)
        this.backup()
      }
    })
    this.view.scrollDOM.onscroll = () => {
      if (this === active) sync('editor')
    }
    this.view.scrollDOM.onwheel = () => {
      scrollSource = 'editor'
      lockUntil = 0
    }
    this.view.contentDOM.addEventListener(
      'paste',
      (event) => {
        const png = Array.from(event.clipboardData?.files ?? []).find((f) => f.type === 'image/png')
        if (!png) {
          const text = event.clipboardData?.getData('text/plain')
          if (text && text.length > 8000) {
            event.preventDefault()
            event.stopImmediatePropagation()
            const v = this.view
            v.dispatch({
              ...v.state.replaceSelection(text.replace(/\r\n?/g, '\n')),
              userEvent: 'input.paste',
              scrollIntoView: true
            })
          }
          return
        }
        event.preventDefault()
        event.stopImmediatePropagation()
        execute(() => this.paste(png))
      },
      true
    )
    el('tabs').append(this.element)
    this.element.oncontextmenu = (event) => tabMenu(this, event)
    this.element.querySelector('button')!.onclick = () => activate(this)
    this.element.querySelectorAll('button')[1].onclick = () => execute(() => closeTab(this))
    tabs.push(this)
    this.refresh()
    if (initial !== file.content) this.backup()
  }
  body() {
    const doc = this.view.state.doc
    if (this.cachedDoc !== doc) {
      this.cachedBody = doc.toString()
      this.cachedDoc = doc
    }
    return this.cachedBody
  }
  get dirty() {
    return this.forceSave || this.body() !== this.file.content
  }
  refresh() {
    const dirty = this.dirty
    this.element.querySelector('span')!.textContent = this.name
    this.element.classList.toggle('dirty', dirty)
    this.element.title = this.file.path || this.name
    if (this !== active) return
    const title = (dirty ? '● ' : '') + this.name + ' — LightMark'
    if (document.title !== title) {
      document.title = title
      if (native) execute(() => native.setTitle(title))
    }
    el('count').textContent = this.count.toLocaleString() + ' 字符'
    el('encoding').textContent =
      'UTF-8' + (this.file.bom ? ' BOM' : '') + '   ' + (this.file.crlf ? 'CRLF' : 'LF')
    tell(dirty ? '有未保存的修改' : this.file.path || '就绪')
    cursor()
  }

  writeDraft(content: string | null, path = this.file.path, revision = this.file.revision) {
    if (!desktop) return Promise.resolve()
    if (path) return snapshot(path, content, revision)
    return invoke<void>('untitled_draft', {
      id: this.draftId,
      name: this.name,
      content,
      origin: this.imageOrigin || null
    })
  }
  backup() {
    if (!desktop || this.disposed) return
    if (!this.dirty) {
      clearTimeout(this.timer)
      this.timer = 0
      execute(() => this.queue.run(() => this.writeDraft(null)))
    } else if (!this.timer) {
      this.timer = window.setTimeout(() => {
        this.timer = 0
        execute(() =>
          this.queue.run(() =>
            this.disposed ? Promise.resolve() : this.writeDraft(this.dirty ? this.body() : null)
          )
        )
      }, 1800)
    }
  }
  async save(as = false) {
    if (this.busy || this.disposed) return false
    this.busy = true
    const source = this.body()
    try {
      return await this.queue.run(async () => {
        const old = this.file.path
        const otherPaths = tabs
          .filter((t) => t !== this)
          .map((t) => t.file.path)
          .filter(Boolean)
        const origin = old || this.imageOrigin
        const images = (as || !old) && origin ? relativeImages(source, origin) : []
        const result = await persist(this.file, this.name, source, as, otherPaths, images, origin)
        if (!result) return false
        this.file = { ...this.file, ...result, content: source, recovery: null }
        this.name = basename(result.path)
        this.tour = false
        this.forceSave = false
        this.refresh()
        if (this === active) render()
        await this.writeDraft(this.dirty ? this.body() : null)
        if (old.toLowerCase() !== this.file.path.toLowerCase()) await this.writeDraft(null, old)
        this.imageOrigin = ''
        return !this.dirty
      })
    } finally {
      this.busy = false
    }
  }
  async paste(png: File) {
    const { doc, selection } = this.view.state
    const path = this.file.path
    const opts = config
    const unchanged = () =>
      !this.disposed &&
      active === this &&
      this.file.path === path &&
      this.view.state.doc === doc &&
      selection.eq(this.view.state.selection)
    if (png.size > 32 * 1024 * 1024) throw Error('单张截图不能超过 32 MB。')
    const uri = await blobUrl(png)
    if (!unchanged()) return tell('粘贴位置已变化，请重新粘贴截图。', true)
    const external = desktop && path && opts.imageStorage === 'files'
    const src = external
      ? await invoke<string>('paste_image', {
          path,
          data: uri.split(',')[1],
          perDocument: opts.imagePerDocument,
          directory: opts.imagePathMode === 'absolute' ? opts.imageAbsoluteDir : opts.imageRelativeDir
        })
      : uri
    if (!unchanged()) return tell('粘贴位置已变化，未覆盖当前选区。请重新粘贴。', true)
    this.view.dispatch({
      ...this.view.state.replaceSelection('![截图](' + src + ')'),
      userEvent: 'input.paste',
      scrollIntoView: true
    })
    if (!path && opts.imageStorage === 'files')
      tell('未保存的笔记会内嵌截图。先保存笔记，后续截图将按设置写入文件。')
  }
  async canClose() {
    if (this.busy) return false
    if (!this.dirty) return true
    activate(this)
    const choice = await confirmAction('保存修改？', this.name + ' 有尚未保存的内容。', [
      '保存',
      '不保存'
    ])
    return choice === 1 || (choice === 0 && (await this.save()))
  }
  async dispose() {
    clearTimeout(this.timer)
    this.timer = 0
    const before = this.body()
    await this.queue.run(() => this.writeDraft(null))
    if (before !== this.body()) {
      this.backup()
      throw Error('关闭期间有新修改，已保留标签。')
    }
    this.destroy()
  }
  destroy() {
    this.disposed = true
    this.view.destroy()
    this.holder.remove()
    this.element.remove()
    tabs.splice(tabs.indexOf(this), 1)
  }
}

function activate(tab: Note) {
  if (active === tab) return
  if (active && !active.disposed) {
    active.previewTop = preview.host.scrollTop
    active.sourceTop = active.view.scrollDOM.scrollTop
  }
  active = tab
  for (const item of tabs) {
    item.holder.hidden = item !== active
    item.element.querySelector('button')!.setAttribute('aria-selected', String(item === active))
  }
  clearTimeout(diagnostics)
  errors.update([])
  tab.element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  tab.refresh()
  lockUntil = performance.now() + 160
  scrollSource = null
  render()
  preview.host.scrollTop = tab.previewTop
  tab.view.requestMeasure()
  tab.view.scrollDOM.scrollTop = tab.sourceTop
  if (mode !== 'preview') tab.view.focus()
  if (config.liveMathCheck) check()
}
function createNew() {
  if (mode === 'preview') setMode('split')
  let name: string
  do {
    name = '未命名-' + ++newCount + '.md'
  } while (tabs.some((t) => t.name === name))
  activate(new Note(empty(), name))
}
async function closeTab(tab: Note) {
  if (tab.closing || tab.disposed || quitting) return
  tab.closing = true
  try {
    if (!(await tab.canClose())) return
    await removeTab(tab)
  } finally {
    tab.closing = false
  }
}

interface Transfer {
  file: FileData
  name: string
  editor: { doc: string }
  scrollTop: number
  previewTop: number
  mode: Mode
  forceSave?: boolean
  imageOrigin?: string
}

async function renameTab(tab: Note) {
  if (tab.busy || tab.disposed || quitting) return
  const old = tab.file.path
  const folder = old.slice(0, old.length - basename(old).length)
  const name = await promptName(tab.name, (candidate) =>
    tabs.some(
      (t) =>
        t !== tab &&
        (old
          ? t.file.path.toLowerCase() === (folder + candidate).toLowerCase()
          : !t.file.path && t.name.toLowerCase() === candidate.toLowerCase())
    )
  )
  if (!name || name === tab.name || tab.disposed || tab.busy || old !== tab.file.path) return
  if (!old) {
    tab.name = name
    tab.tour = false
    tab.refresh()
    if (tab.dirty) tab.backup()
    return
  }
  tab.busy = true
  try {
    await tab.queue.run(async () => {
      const next = await invoke<string>('rename_document', {
        path: old,
        name,
        revision: tab.file.revision
      })
      tab.file.path = next
      tab.name = basename(next)
      tab.refresh()
      // The bytes on disk have only been renamed. Keep edits dirty under the new name.
      if (tab.dirty) await tab.writeDraft(tab.body())
      if (old.toLowerCase() !== next.toLowerCase()) await snapshot(old, null)
    })
  } finally {
    tab.busy = false
  }
}

async function detach(tab: Note, move: boolean) {
  if (!native || tab.disposed || tab.busy || tab.closing || quitting) return
  tab.busy = true
  try {
    const payload: Transfer = {
      file: { ...tab.file, recovery: null },
      name: tab.name,
      editor: serializeEditor(tab.view),
      forceSave: tab.forceSave,
      imageOrigin: tab.imageOrigin,
      scrollTop: tab === active ? tab.view.scrollDOM.scrollTop : tab.sourceTop,
      previewTop: tab === active ? preview.host.scrollTop : tab.previewTop,
      mode
    }
    // Rust resolves only when the new window has mounted this exact editor state.
    await invoke('detach_note', { payload })
    if (move) {
      if (tab.body() !== payload.editor.doc) return tell('移动期间有新修改，原标签已保留。')
      await removeTab(tab)
    }
  } finally {
    tab.busy = false
  }
}
async function receiveNote() {
  try {
    const payload = await invoke<Transfer>('take_note')
    const tab = new Note(
      payload.file,
      payload.name,
      false,
      payload.editor.doc,
      payload.editor,
      undefined,
      payload.forceSave,
      payload.imageOrigin
    )
    tab.previewTop = payload.previewTop
    tab.sourceTop = payload.scrollTop
    setMode(payload.mode)
    activate(tab)
    if (tab.dirty) await tab.queue.run(() => tab.writeDraft(tab.body()))
    await invoke('note_ready', { failure: null })
    requestAnimationFrame(() => {
      if (tab !== active) return
      tab.view.scrollDOM.scrollTop = payload.scrollTop
      preview.host.scrollTop = payload.previewTop
      if (mode !== 'preview') tab.view.focus()
    })
  } catch (e) {
    await invoke('note_ready', { failure: String(e) }).catch(() => {})
    throw e
  }
}

async function copyFilePath(path: string) {
  if (!path) return
  try {
    await navigator.clipboard.writeText(path)
  } catch {
    const field = document.createElement('textarea')
    field.value = path
    field.style.position = 'fixed'
    field.style.opacity = '0'
    document.body.append(field)
    try {
      field.select()
      if (!document.execCommand('copy')) throw Error('复制失败，请检查剪贴板')
    } finally {
      field.remove()
    }
  }
  tell('已复制文件路径')
}

function tabMenu(tab: Note, event: MouseEvent) {
  event.preventDefault()
  if (quitting || tab.disposed) return
  const path = tab.file.path
  const actions: Record<string, () => unknown> = {
    openWindow: () => detach(tab, false),
    moveWindow: () => detach(tab, true),
    closeAll: () => closeAll(false),
    copyPath: () => copyFilePath(tab.file.path),
    showDirectory: () => invoke('show_directory', { path: tab.file.path }),
    rename: () => renameTab(tab)
  }
  for (const [key, fn] of Object.entries(actions)) {
    const btn = el(key) as HTMLButtonElement
    btn.disabled =
      tab.busy ||
      (!path && ['copyPath', 'showDirectory'].includes(key)) ||
      (!native && ['openWindow', 'moveWindow', 'showDirectory'].includes(key))
    btn.title =
      btn.disabled && !path && ['copyPath', 'showDirectory'].includes(key) ? '请先保存文档' : ''
    btn.onclick = () => run(fn)
  }
  const anchor = tab.element.querySelector('button')!
  const rect = anchor.getBoundingClientRect()
  const keyboard = !event.clientX && !event.clientY
  menus.show(
    el('tabMenu'),
    anchor,
    keyboard ? rect.left : event.clientX,
    tab.element.getBoundingClientRect().bottom + 2,
    keyboard
  )
}

async function removeTab(tab: Note) {
  const index = tabs.indexOf(tab)
  await tab.dispose()
  if (!tabs.length) createNew()
  else if (active === tab) activate(tabs[Math.min(index, tabs.length - 1)])
}
async function closeAll(exit: boolean) {
  if (quitting || tabs.some((t) => t.busy || t.closing) || document.querySelector('dialog[open]')) return
  quitting = true
  try {
    // Resolve every save/discard prompt first. Cancel leaves the tab set intact.
    const versions = new Map<Note, string>()
    for (const t of [...tabs]) {
      if (!(await t.canClose())) return
      versions.set(t, t.body())
    }
    const changed = () => tabs.some((t) => t.busy || t.body() !== versions.get(t))
    if (changed()) return
    for (const t of tabs) {
      clearTimeout(t.timer)
      t.timer = 0
      await t.queue.run(() => t.writeDraft(null))
    }
    if (changed()) {
      tabs.forEach((t) => t.backup())
      return
    }
    if (exit && native) {
      await native.destroy()
      return
    }
    for (const t of [...tabs]) t.destroy()
    createNew()
  } catch (e) {
    tabs.forEach((t) => t.backup())
    throw e
  } finally {
    quitting = false
  }
}

function wireTitlebar() {
  el('more').onclick = (event) => menus.toggleFile(event.detail === 0)
  el('help').onclick = (event) => menus.toggleHelp(event.detail === 0)
  if (!native) {
    el('windowButtons').hidden = true
    return
  }
  const update = () => execute(async () => showMaximized(await native.isMaximized()))
  el('minimize').onclick = () => execute(() => native.minimize())
  el('maximize').onclick = () =>
    execute(async () => {
      await native.toggleMaximize()
      update()
    })
  el('windowClose').onclick = () => execute(() => native.close())
  update()
  execute(() => native.onResized(update))
}

async function rememberPath(path: string) {
  if (path && desktop)
    await invoke('record_recent', { path }).catch(() => tell('无法保存最近文件记录', true))
}

function displayTime(ms: number) {
  return new Date(ms).toLocaleString('zh-CN', { hour12: false })
}

// A recovered document with a stale disk version is always an independent
// unsaved copy. Only a draft based on the current disk bytes may bind to the path.
async function openWithRecovery(file: FileData) {
  const choices = file.recoveries ?? []
  const name = basename(file.path)
  const stored = { ...file, recoveries: [], recovery: null }
  let primary: Note | undefined
  if (!choices.length && file.recovery !== null) {
    // Compatible with legacy backends that only return one unversioned draft.
    const answer = await confirmAction('发现恢复快照', name + ' 有旧版未保存的内容。', [
      '恢复副本',
      '放弃草稿'
    ])
    if (answer < 0) {
      activate(new Note(stored, name))
      return
    }
    if (answer === 0) {
      const copy = new Note(empty(), name, false, file.recovery, undefined, undefined, true, file.path)
      activate(copy)
      await copy.queue.run(() => copy.writeDraft(copy.body()))
    }
    if (answer === 1) activate(new Note(stored, name))
    return
  }
  for (const [i, draft] of choices.entries()) {
    const separate = !!primary || draft.stale || draft.legacy || draft.revision !== file.revision
    const reason = draft.legacy
      ? '旧版快照没有磁盘版本信息。'
      : draft.stale || draft.revision !== file.revision
        ? '磁盘版本已更改。'
        : ''
    const answer = await confirmAction(
      '恢复未保存的修改',
      name +
        ' · ' +
        (i + 1) +
        ' / ' +
        choices.length +
        ' · ' +
        displayTime(draft.modifiedMs) +
        '\n' +
        reason +
        (separate ? '将作为独立副本打开，原文件不变。' : '恢复后仍需手动保存。') +
        '\n\n' +
        draft.content.slice(0, 110),
      [separate ? '恢复副本' : '恢复', '放弃此草稿']
    )
    if (answer < 0) continue
    const resolve = (restore: boolean) =>
      invoke('resolve_recovery', { path: file.path, id: draft.id, restore })
    if (answer === 1) {
      await resolve(false)
      continue
    }
    if (separate) {
      const copy = new Note(
        empty(),
        '恢复-' + (i + 1) + '-' + name,
        false,
        draft.content,
        undefined,
        undefined,
        true,
        file.path
      )
      activate(copy)
      await copy.queue.run(() => copy.writeDraft(copy.body()))
      await resolve(false)
    } else {
      await resolve(true)
      primary = new Note(stored, name, false, draft.content)
      activate(primary)
    }
  }
  if (!primary) primary = new Note(stored, name)
  activate(primary)
}

async function recoverUntitled() {
  const drafts = await invoke<{ id: string; name: string; modifiedMs: number }[]>('pending_untitled')
  if (!Array.isArray(drafts)) return
  for (const draft of drafts) {
    const choice = await confirmAction(
      '发现未保存的草稿',
      draft.name + ' · ' + displayTime(draft.modifiedMs) + '\n恢复后可以选择保存位置。',
      ['恢复', '放弃此草稿']
    )
    if (choice < 0) continue
    try {
      const saved = await invoke<{ name: string; id: string; content: string; origin?: string } | null>(
        'resolve_untitled',
        { id: draft.id, restore: choice === 0 }
      )
      if (saved)
        activate(
          new Note(
            empty(),
            saved.name,
            false,
            saved.content,
            undefined,
            saved.id,
            true,
            saved.origin ?? ''
          )
        )
    } catch (e) {
      error(e)
    }
  }
}

async function openPaths(paths: string[]) {
  for (const path of paths) {
    try {
      const duplicate = tabs.find((tab) => tab.file.path.toLowerCase() === path.toLowerCase())
      if (duplicate) {
        activate(duplicate)
        await rememberPath(duplicate.file.path)
        continue
      }
      const file = await read(path)
      await openWithRecovery(file)
      const tour = tabs.find((t) => t.tour && !t.dirty && !t.busy && !t.closing)
      if (tour && tour !== active) await tour.dispose()
      await rememberPath(file.path)
    } catch (e) {
      error(e)
    }
  }
}
async function openFiles() {
  if (desktop) return openPaths(await invoke<string[]>('pick_files'))
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  input.accept = '.md,.markdown,.mkd,.mdown'
  input.onchange = () =>
    execute(async () => {
      for (const file of Array.from(input.files ?? [])) {
        activate(new Note(empty((await file.text()).replace(/\r\n?/g, '\n')), file.name))
      }
    })
  input.click()
}
async function reload() {
  const tab = active
  if (!tab.file.path || tab.busy) return tell('请先打开已保存的文件')
  if (
    (await confirmAction(
      '重新加载',
      tab.dirty ? '未保存的本地修改将被磁盘版本替换。' : '从磁盘重新读取 ' + tab.name + '？',
      ['重新加载']
    )) !== 0
  )
    return
  const before = tab.body()
  const file = await read(tab.file.path)
  if (before !== tab.body() || tab.disposed || tab.busy) return
  file.recovery = null
  file.recoveries = []
  const index = tabs.indexOf(tab)
  const anchor = tab.element.nextElementSibling
  await tab.dispose()
  const next = new Note(file, basename(file.path))
  if (anchor && anchor.parentElement === el('tabs')) {
    el('tabs').insertBefore(next.element, anchor)
    tabs.splice(tabs.indexOf(next), 1)
    tabs.splice(Math.min(index, tabs.length), 0, next)
  }
  activate(next)
}

let exporting = false
async function exportFile(format: 'html' | 'pdf' | 'png') {
  if (exporting) return tell('正在导出，请稍候。')
  if (!desktop && format !== 'html') return tell('请在 LightMark 桌面版中导出 PDF 或 PNG。', true)
  const tab = active
  const name = saveName(tab.name).replace(/\.html$/, '.' + format)
  exporting = true
  try {
    tell('正在生成 ' + format.toUpperCase() + '…')
    const content = await standalone(
      tab.body(),
      tab.file.path || tab.imageOrigin || null,
      tab.name,
      config,
      format !== 'html'
    )
    if (!desktop) {
      download(name, content, 'text/html;charset=utf-8')
      return
    }
    const path =
      format === 'html'
        ? await invoke<string | null>('export_html', { name, content })
        : await invoke<string | null>('export_document', { name, html: content, format })
    tell(path ? '已导出 ' + path : '已取消导出')
  } finally {
    exporting = false
  }
}
function format(action: MarkdownFormatAction) {
  if (mode === 'preview') setMode('split')
  const v = active.view
  v.focus()
  if (action === 'display-math' || action === 'inline-math') {
    const { from, to } = v.state.selection.main
    const selected = v.state.sliceDoc(from, to)
    const block = action === 'display-math'
    const left = block ? (v.state.doc.lineAt(from).from === from ? '' : '\n\n') + '$$\n' : '$'
    const right = block ? '\n$$' + (v.state.doc.lineAt(to).to === to ? '' : '\n\n') : '$'
    v.dispatch({
      changes: { from, to, insert: left + selected + right },
      selection: { anchor: from + left.length + selected.length + (selected ? right.length : 0) },
      scrollIntoView: true,
      userEvent: 'input.format'
    })
  } else applyMarkdownFormat(v, action)
}
function find(replace: boolean) {
  if (mode === 'preview') setMode('split')
  if (replace) openEditorReplace(active.view)
  else openEditorFind(active.view)
}
function size(delta: number) {
  changeConfig({
    editorFontSize: delta ? config.editorFontSize + delta : 15,
    previewFontSize: config.linkFontSizes
      ? delta
        ? config.previewFontSize + delta
        : 16
      : config.previewFontSize
  })
}
const actions: Record<string, () => unknown> = {
  new: createNew,
  plus: createNew,
  open: openFiles,
  save: () => active.save(),
  saveAs: () => active.save(true),
  reload,
  export: () => exportFile('html'),
  pdf: () => exportFile('pdf'),
  png: () => exportFile('png'),
  find: () => find(false),
  theme: () => changeConfig({ theme: config.theme === 'light' ? 'dark' : 'light' }),
  settings: () => settings.open(),
  check,
  editor: () => setMode('editor'),
  split: () => setMode('split'),
  preview: () => setMode('preview'),
  sync: () => changeConfig({ syncScroll: !config.syncScroll }),
  outlineToggle: () => setOutlineOpen(!config.showOutline),
  bold: () => format('bold'),
  italic: () => format('italic'),
  bullet: () => format('bullet-list'),
  math: () => format('inline-math'),
  display: () => format('display-math')
}
function run(fn: () => unknown) {
  execute(async () => {
    await fn()
  })
}
for (const [id, fn] of Object.entries(actions)) el(id).onclick = () => run(fn)
wireTitlebar()
const showHelp = setupHelp()
setupRecent(menus, openPaths)
// Keep the CodeMirror selection intact when using the formatting buttons.
el('formatTools').addEventListener('mousedown', (e) => e.preventDefault())
new ResizeObserver(() => {
  active?.element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}).observe(el('tabs'))
el('tabs').addEventListener(
  'wheel',
  (e) => {
    const strip = el('tabs')
    if (
      !e.ctrlKey &&
      !e.shiftKey &&
      Math.abs(e.deltaY) > Math.abs(e.deltaX) &&
      strip.scrollWidth > strip.clientWidth
    ) {
      e.preventDefault()
      strip.scrollLeft += e.deltaY
    }
  },
  { passive: false }
)
window.addEventListener(
  'keydown',
  (e) => {
    if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r')) {
      e.preventDefault()
      return
    }
    if (e.isComposing || settings.isOpen() || document.querySelector('dialog[open]')) return
    if (e.key === 'F1') {
      e.preventDefault()
      menus.dismiss()
      showHelp('shortcuts')
      return
    }
    if (e.altKey && e.key.toLowerCase() === 'h') {
      e.preventDefault()
      menus.toggleHelp(true)
      return
    }
    if (e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      menus.toggleFile(true)
      return
    }
    const ctrl = e.ctrlKey || e.metaKey
    const keys: Record<string, () => unknown> = {
      n: createNew,
      o: openFiles,
      s: actions.save,
      '+s': actions.saveAs,
      p: actions.pdf,
      f: actions.find,
      h: () => find(true),
      w: () => closeTab(active),
      m: actions.math,
      '+m': actions.display,
      ',': actions.settings,
      '+o': actions.outlineToggle,
      '=': () => size(1),
      '++': () => size(1),
      '-': () => size(-1),
      '0': () => size(0),
      t: actions.theme,
      tab: () => activate(tabs[(tabs.indexOf(active) + 1) % tabs.length]),
      '+tab': () => activate(tabs[(tabs.indexOf(active) + tabs.length - 1) % tabs.length])
    }
    const fn =
      ctrl && !e.altKey
        ? keys[(e.shiftKey ? '+' : '') + e.key.toLowerCase()]
        : e.key === 'F8' && !ctrl && !e.altKey && !e.shiftKey
          ? check
          : e.altKey && !ctrl && !e.shiftKey
            ? [actions.editor, actions.split, actions.preview][Number(e.key) - 1]
            : undefined
    if (fn) {
      e.preventDefault()
      e.stopPropagation()
      run(fn)
    }
  },
  true
)
const divider = el('divider')
divider.onpointerdown = (e) => divider.setPointerCapture(e.pointerId)
divider.onpointermove = (e) => {
  if (!divider.hasPointerCapture(e.pointerId)) return
  const box = el('panes').getBoundingClientRect()
  config.splitRatio = clamp((e.clientX - box.left) / box.width, 0.2, 0.8)
  el('panes').style.setProperty('--split', config.splitRatio * 100 + '%')
}
divider.onlostpointercapture = () => changeConfig({ splitRatio: config.splitRatio })
divider.ondblclick = () => changeConfig({ splitRatio: 0.5 })
async function boot() {
  setOutlineOpen(config.showOutline)
  changeConfig({})
  setMode('split')
  if (native) {
    await native.onCloseRequested((event) => {
      event.preventDefault()
      execute(() => closeAll(true))
    })
    await getCurrentWebview().onDragDropEvent((e) => {
      if (e.payload.type === 'drop') {
        const paths = e.payload.paths
        execute(() => openPaths(paths))
      }
    })
    if (native.label.startsWith('note-')) await receiveNote()
    else {
      const paths = await invoke<string[]>('startup')
      if (paths.length) await openPaths(paths)
      await recoverUntitled().catch(error)
    }
    window.addEventListener('focus', () => {
      const tab = active
      if (tab?.file.path && !tab.busy)
        execute(async () => {
          const f = await read(tab.file.path)
          if (active === tab && !tab.busy && f.revision !== tab.file.revision)
            tell('磁盘版本已更改。可从“文件 → 重新加载”刷新，或另存为。', true)
        })
    })
  }
  if (!tabs.length) activate(new Note(empty(welcome), '使用示例.md', true))
}
boot().catch((e) => {
  if (!tabs.length) createNew()
  error(e)
})
