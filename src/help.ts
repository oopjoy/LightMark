import { invoke, isTauri } from '@tauri-apps/api/core'
import { FileText, Trash2, RefreshCw, ExternalLink } from 'lucide'
import { version } from '../package.json'
import { basename } from './files'
import { el, icon, tell, confirmAction, type popups } from './ui'
import logo from './logo.svg'

export function setupRecent(menus: ReturnType<typeof popups>, open: (paths: string[]) => Promise<void>) {
  const trigger = el('recent'),
    panel = el('recentMenu'),
    file = el('menu')
  let generation = 0
  let timer = 0
  function position() {
    const rect = file.getBoundingClientRect()
    panel.style.left = Math.max(6, Math.min(rect.right - 3, innerWidth - panel.offsetWidth - 6)) + 'px'
    panel.style.top =
      Math.max(
        6,
        Math.min(trigger.getBoundingClientRect().top - 5, innerHeight - panel.offsetHeight - 6)
      ) + 'px'
  }
  async function show(keyboard: boolean) {
    const id = ++generation
    panel.scrollTop = 0
    trigger.setAttribute('aria-expanded', 'true')
    panel.hidden = false
    panel.textContent = '正在读取…'
    position()
    try {
      const paths = isTauri() ? await invoke<string[]>('recent_files') : []
      if (id !== generation || panel.hidden || file.hidden) return
      panel.replaceChildren()
      if (!paths.length) {
        const empty = document.createElement('p')
        empty.textContent = '暂无最近打开的文件'
        panel.append(empty)
      } else {
        for (const path of paths) {
          const row = document.createElement('button')
          row.setAttribute('role', 'menuitem')
          row.title = path
          row.innerHTML = icon(FileText) + '<span><strong></strong><small dir="auto"></small></span>'
          row.querySelector('strong')!.textContent = basename(path)
          row.querySelector('small')!.textContent = path
          row.onclick = () => {
            void open([path]).catch((e) => tell(e, true))
          }
          panel.append(row)
        }
        const clear = document.createElement('button')
        clear.id = 'clearRecent'
        clear.setAttribute('role', 'menuitem')
        clear.innerHTML = icon(Trash2) + '清空最近文件记录'
        clear.onclick = async () => {
          if (
            (await confirmAction('清空最近文件记录？', '只清空列表，磁盘上的文档将保留。', [
              '清空记录'
            ])) !== 0
          )
            return
          try {
            await invoke('clear_recent')
            tell('最近文件记录已清空')
          } catch (e) {
            tell(e, true)
          }
        }
        panel.append(document.createElement('hr'), clear)
      }
      position()
      if (keyboard) panel.querySelector('button')?.focus()
    } catch {
      panel.textContent = '最近文件记录读取失败'
      position()
    }
  }
  trigger.onclick = (e) => {
    clearTimeout(timer)
    void show(e.detail === 0)
  }
  trigger.onpointerenter = () => {
    clearTimeout(timer)
    timer = window.setTimeout(() => {
      if (!file.hidden && panel.hidden) void show(false)
    }, 200)
  }
  trigger.onpointerleave = () => clearTimeout(timer)
  file.addEventListener('pointerover', (e) => {
    const button = (e.target as Element).closest('button')
    if (button && button !== trigger && !panel.contains(button)) menus.hideRecent()
  })
}

const shortcuts = [
  ['新建 / 打开', 'Ctrl+N / Ctrl+O'],
  ['保存 / 另存为', 'Ctrl+S / Ctrl+Shift+S'],
  ['导出 PDF', 'Ctrl+P'],
  ['查找 / 替换', 'Ctrl+F / Ctrl+H'],
  ['切换标签 / 关闭标签', 'Ctrl+Tab / Ctrl+W'],
  ['源码 / 分屏 / 阅读', 'Alt+1 / Alt+2 / Alt+3'],
  ['切换文档大纲', 'Ctrl+Shift+O'],
  ['行内公式 / 独立公式', 'Ctrl+M / Ctrl+Shift+M'],
  ['补全或下一个参数 / 上一个参数', 'Tab / Shift+Tab'],
  ['检查全文公式', 'F8'],
  ['设置 / 明暗切换', 'Ctrl+, / Ctrl+T']
]
const repoKey = 'lightmark.updates.github'
const repoName = /^[a-zA-Z0-9][\w.-]*\/[a-zA-Z0-9][\w.-]*$/
function newer(candidate: string) {
  if (!/^v?\d+\.\d+\.\d+$/.test(candidate)) return false
  const remote = candidate.replace(/^v/, '').split('.').map(Number)
  const current = version.split('.').map(Number)
  const i = remote.findIndex((n, i) => n !== current[i])
  return i >= 0 && remote[i] > current[i]
}

function updates(body: HTMLElement) {
  body.innerHTML =
    '<p class="version">LightMark ' +
    version +
    '</p><p id="localVersion" role="status"></p><p id="onlineVersion" role="status"></p>' +
    '<details><summary>在线更新源</summary><label for="githubSource">GitHub 公开仓库</label>' +
    '<div class="updateSource"><input id="githubSource" placeholder="所有者/仓库名" spellcheck="false" autocomplete="off"><button id="checkAgain">' +
    icon(RefreshCw) +
    '保存并检查</button></div>' +
    '<small>只在手动检查时查询该仓库的正式发布版本。清空输入并保存可关闭在线检查。</small></details>'
  const local = el('localVersion'),
    remote = el('onlineVersion'),
    source = el('githubSource') as HTMLInputElement
  const check = el('checkAgain') as HTMLButtonElement
  source.value = localStorage.getItem(repoKey) ?? import.meta.env.VITE_LIGHTMARK_GITHUB_REPOSITORY ?? ''
  async function update() {
    const repo = source.value.trim()
    if (repo && !repoName.test(repo)) {
      remote.textContent = '请输入有效的“所有者/仓库名”。'
      return
    }
    check.disabled = true
    local.textContent = '正在检查本地发布包…'
    remote.textContent = repo ? '正在查询 GitHub Releases…' : '未配置在线更新源，当前只检查本地发布包。'
    try {
      const next = isTauri() ? await invoke<string | null>('check_local_update') : null
      local.textContent = !isTauri()
        ? '本地版本检查仅在桌面版可用。'
        : next
          ? '本地发布目录中发现新版本 ' + next + '。请核对发布包后手动更新。'
          : '本地发布目录中未发现更高版本。'
    } catch {
      local.textContent = '无法读取本地发布目录。'
    }
    try {
      if (!repo) return
      const res = await fetch('https://api.github.com/repos/' + repo + '/releases/latest', {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
      })
      if (res.status === 404) {
        remote.textContent = '未找到公开仓库或正式发布版本。'
        return
      }
      if (!res.ok) throw Error()
      const tag = (await res.json()).tag_name
      if (typeof tag !== 'string' || !/^v?\d+\.\d+\.\d+$/.test(tag)) {
        remote.textContent = '发布版本号无法识别。'
        return
      }
      remote.textContent = newer(tag)
        ? '发现新版本 ' + tag + '。'
        : '已核对 ' + repo + '，未发现更新版本。'
      if (newer(tag)) {
        const button = document.createElement('button')
        button.innerHTML = icon(ExternalLink) + '查看发布说明'
        button.onclick = () => {
          const url = 'https://github.com/' + repo + '/releases/latest'
          if (isTauri()) void invoke('browse', { url }).catch((e) => tell(e, true))
          else window.open(url, '_blank', 'noopener,noreferrer')
        }
        remote.append(button)
      }
    } catch {
      remote.textContent = '在线检查失败，请检查网络或稍后重试。'
    } finally {
      check.disabled = false
    }
  }
  check.onclick = () => {
    const name = source.value.trim()
    if (!name || repoName.test(name)) localStorage.setItem(repoKey, name)
    void update()
  }
  void update()
}

const helpPages = { shortcuts: '快捷键', updates: '检查更新', about: '关于 LightMark' }
export function setupHelp() {
  const dialog = el('helpDialog') as HTMLDialogElement
  const body = el('helpBody')
  const show = (key: keyof typeof helpPages) => {
    dialog.querySelector('h2')!.textContent = helpPages[key]
    if (key === 'updates') updates(body)
    if (key === 'shortcuts')
      body.innerHTML =
        '<dl>' +
        shortcuts
          .map(([action, keys]) => '<dt>' + action + '</dt><dd><kbd>' + keys + '</kbd></dd>')
          .join('') +
        '</dl>'
    if (key === 'about')
      body.innerHTML =
        '<div class="aboutName"><img src="' +
        logo +
        '" width="44" height="44" alt=""><div><strong>LightMark</strong><small>版本 ' +
        version +
        '</small></div></div>' +
        '<p>用于数学笔记与科研写作的本地 Markdown 编辑器。</p>' +
        '<p>双击预览可定位源码。输入公式时，用 Tab 补全命令和切换参数。文件菜单可导出 HTML、A4 PDF 和长图 PNG。</p>' +
        '<small>Tauri 2 · Rust · CodeMirror 6 · KaTeX</small><small>© 2026 opjoy · MIT License</small>'
    if (!dialog.open) dialog.showModal()
    body.scrollTop = 0
  }
  for (const key of Object.keys(helpPages) as (keyof typeof helpPages)[])
    el(key).onclick = () => show(key)
  dialog.querySelector('button')!.onclick = () => dialog.close()
  dialog.onclick = (e) => {
    if (
      e.target === dialog &&
      (e.clientX < dialog.getBoundingClientRect().left ||
        e.clientX > dialog.getBoundingClientRect().right ||
        e.clientY < dialog.getBoundingClientRect().top ||
        e.clientY > dialog.getBoundingClientRect().bottom)
    )
      dialog.close()
  }
  return show
}
