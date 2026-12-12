import {
  createElement,
  FolderOpen,
  CircleHelp,
  Info,
  Keyboard,
  RefreshCw,
  History,
  ChevronRight,
  FilePlus2,
  Save,
  Search,
  Columns2,
  Settings2,
  BookOpen,
  CodeXml,
  PanelLeft,
  ChevronDown,
  ScanLine,
  Sigma,
  Moon,
  Sun,
  Link2,
  X,
  FilePenLine,
  FileText,
  FileDown,
  ImageDown,
  Plus,
  Bold,
  Italic,
  List,
  Braces,
  Minus,
  Square,
  Copy,
  AppWindow,
  ArrowUpRight,
  CopyX,
  Files,
  Folder,
  TextCursorInput,
  RotateCw,
  type IconNode
} from 'lucide'
import logo from './logo.svg?raw'

export const el = (id: string) => document.getElementById(id)!
export function icon(nodes: IconNode) {
  const svg = createElement(nodes)
  svg.setAttribute('aria-hidden', 'true')
  return svg.outerHTML
}
function tool(id: string, shape: IconNode, title: string, label = '') {
  return (
    '<button type="button" id="' +
    id +
    '" aria-label="' +
    title +
    '" title="' +
    title +
    '">' +
    icon(shape) +
    label +
    '</button>'
  )
}
function item(id: string, shape: IconNode, label: string, key = '') {
  return (
    '<button type="button" role="menuitem" id="' +
    id +
    '">' +
    icon(shape) +
    '<span>' +
    label +
    '</span>' +
    (key ? '<kbd>' + key + '</kbd>' : '') +
    '</button>'
  )
}
export function buildShell() {
  el('app').innerHTML =
    '<header id="titlebar" class="bar" data-tauri-drag-region="deep">' +
    '<span class="app-mark" aria-hidden="true">' +
    logo +
    '</span>' +
    '<button id="more" aria-haspopup="menu" aria-controls="menu" aria-expanded="false">' +
    icon(FolderOpen) +
    '文件' +
    icon(ChevronDown) +
    '</button>' +
    '<button id="help" aria-haspopup="menu" aria-controls="helpMenu" aria-expanded="false">' +
    icon(CircleHelp) +
    '帮助' +
    icon(ChevronDown) +
    '</button>' +
    '<div class="modes">' +
    tool('editor', CodeXml, '仅源码  Alt+1', '源码') +
    tool('split', Columns2, '左右分屏  Alt+2', '分屏') +
    tool('preview', BookOpen, '仅预览  Alt+3', '阅读') +
    '</div><div class="actions">' +
    tool('find', Search, '查找和替换  Ctrl+F') +
    tool('theme', Moon, '切换明暗主题') +
    tool('settings', Settings2, '外观设置  Ctrl+,') +
    '</div><div id="windowButtons" data-tauri-drag-region="false">' +
    tool('minimize', Minus, '最小化') +
    tool('maximize', Square, '最大化') +
    tool('windowClose', X, '关闭窗口') +
    '</div></header>' +
    '<nav hidden class="popup" id="menu" role="menu" aria-label="文件">' +
    item('new', FilePlus2, '新建', 'Ctrl+N') +
    item('open', FolderOpen, '打开…', 'Ctrl+O') +
    '<button type="button" id="recent" role="menuitem" aria-haspopup="menu" aria-controls="recentMenu" aria-expanded="false">' +
    icon(History) +
    '<span>打开最近文件</span>' +
    icon(ChevronRight) +
    '</button>' +
    '<div class="popup" role="menu" id="recentMenu" aria-label="最近文件" hidden></div>' +
    '<hr>' +
    item('save', Save, '保存', 'Ctrl+S') +
    item('saveAs', FilePenLine, '另存为…', 'Ctrl+Shift+S') +
    item('reload', RotateCw, '重新加载') +
    '<hr>' +
    item('export', FileDown, '导出 HTML…') +
    item('pdf', FileDown, '导出 PDF…', 'Ctrl+P') +
    item('png', ImageDown, '导出长图 PNG…') +
    '</nav>' +
    '<nav class="popup" id="helpMenu" role="menu" aria-label="帮助" hidden>' +
    item('shortcuts', Keyboard, '快捷键', 'F1') +
    '<hr>' +
    item('updates', RefreshCw, '检查更新…') +
    item('about', Info, '关于 LightMark') +
    '</nav>' +
    '<dialog id="helpDialog"><header><h2></h2><button type="button" aria-label="关闭" class="settings-close">×</button></header><div id="helpBody"></div></dialog>' +
    '<nav hidden class="popup" id="previewMenu" role="menu" aria-label="复制选区">' +
    item('copyUnicode', Copy, '复制', 'Ctrl+C') +
    item('copyHtml', CodeXml, '复制为 HTML') +
    item('copyMarkdown', FileText, '复制为 Markdown') +
    '</nav>' +
    '<nav hidden class="popup" id="tabMenu" role="menu" aria-label="标签操作">' +
    item('openWindow', AppWindow, '在新窗口打开') +
    item('moveWindow', ArrowUpRight, '移动到新窗口') +
    item('closeAll', CopyX, '关闭所有') +
    '<hr>' +
    item('copyPath', Files, '复制文件路径') +
    item('showDirectory', Folder, '打开所在目录') +
    '<hr>' +
    item('rename', TextCursorInput, '重命名') +
    '</nav>' +
    '<dialog id="renamePrompt"><form method="dialog"><label for="renameInput">重命名</label>' +
    '<input type="text" id="renameInput" maxlength="255" spellcheck="false" autocomplete="off" required>' +
    '<small role="alert"></small><div><button value="ok" class="primary">确认</button>' +
    '<button value="cancel" formnovalidate>取消</button></div></form></dialog>' +
    '<div id="toprow">' +
    tool('outlineToggle', PanelLeft, '切换大纲  Ctrl+Shift+O') +
    '<div id="tabs" role="tablist"></div>' +
    tool('plus', Plus, '新建标签  Ctrl+N') +
    '<div id="tabTools" role="group" aria-label="文档工具">' +
    '<div id="formatTools" role="group" aria-label="编辑格式">' +
    tool('bold', Bold, '加粗  Ctrl+B') +
    tool('italic', Italic, '斜体  Ctrl+I') +
    tool('bullet', List, '无序列表') +
    tool('math', Sigma, '行内公式  Ctrl+M') +
    tool('display', Braces, '独立公式  Ctrl+Shift+M') +
    '</div>' +
    tool('check', ScanLine, '检查公式  F8', '<span>检查公式</span>') +
    tool('sync', Link2, '同步滚动', '<span>同步滚动</span>') +
    '</div></div>' +
    '<section id="workspace"><aside id="outline" aria-label="文档大纲" aria-hidden="true" inert><div class="outline-body"><div class="rail-header">文档大纲</div><div id="headings"></div></div></aside>' +
    '<div id="panes" data-mode="split"><section id="sourcePane" aria-label="Markdown 源码"><div id="editors"></div></section>' +
    '<div id="divider" role="separator" aria-label="拖动调整分栏" title="双击恢复等宽"></div>' +
    '<section id="viewPane" aria-label="文档预览"><div id="paper"></div></section></div></section>' +
    '<div id="errors"></div><footer id="status"><span id="note"></span><div class="flex"></div>' +
    '<span id="count"></span><span id="position"></span><span id="encoding"></span></footer>' +
    '<dialog id="prompt"><form method="dialog"><h2></h2><p></p><div></div></form></dialog>'
}
export function tabNode() {
  const item = document.createElement('div')
  item.className = 'tab'
  item.innerHTML =
    '<button role="tab">' +
    '<span></span></button><button aria-label="关闭标签">' +
    icon(X) +
    '</button>'
  return item
}
export function showTheme(dark: boolean) {
  el('theme').innerHTML = icon(dark ? Sun : Moon)
}
export function tell(message: unknown, problem = false) {
  const node = el('note')
  node.textContent = String(message)
  node.title = String(message)
  node.classList.toggle('problem', problem)
}
export function confirmAction(title: string, message: string, actions: string[]): Promise<number> {
  const dialog = el('prompt') as HTMLDialogElement
  if (dialog.open) return Promise.resolve(-1)
  dialog.querySelector('h2')!.textContent = title
  dialog.querySelector('p')!.textContent = message
  const buttons = dialog.querySelector('div')!
  buttons.replaceChildren()
  for (const [index, action] of [...actions, '取消'].entries()) {
    const button = document.createElement('button')
    button.value = index === actions.length ? '-1' : String(index)
    button.textContent = action
    if (!index) button.className = 'primary'
    buttons.append(button)
  }
  dialog.returnValue = '-1'
  dialog.showModal()
  return new Promise((resolve) =>
    dialog.addEventListener('close', () => resolve(Number(dialog.returnValue)), { once: true })
  )
}

export function showMaximized(maximized: boolean) {
  const button = el('maximize')
  const next = maximized ? '还原' : '最大化'
  button.setAttribute('aria-label', next)
  button.title = next
  button.innerHTML = icon(maximized ? Copy : Square)
}

export function promptName(current: string, inUse: (name: string) => boolean): Promise<string | null> {
  const dialog = el('renamePrompt') as HTMLDialogElement
  if (dialog.open) return Promise.resolve(null)
  const field = el('renameInput') as HTMLInputElement
  const warning = dialog.querySelector('small')!
  const ext = current.match(/\.[^.]+$/)?.[0] ?? '.md'
  dialog.returnValue = 'cancel'
  warning.textContent = ''
  field.value = current
  dialog.querySelector('form')!.onsubmit = (e) => {
    if ((e.submitter as HTMLButtonElement)?.value === 'cancel') return
    let name = field.value.trim()
    const invalid =
      /[\\/:*?"<>|]/.test(name) ||
      !name ||
      name.endsWith('.') ||
      (name.startsWith('.') && !name.slice(1).includes('.'))
    if (!/\.(?:md|markdown|mdown|mkd|mkdn|mdwn|mdtxt|mdtext)$/i.test(name)) name += ext
    if (invalid || inUse(name)) {
      e.preventDefault()
      warning.textContent = invalid
        ? '请输入有效的文件名，不要包含目录。'
        : '同一目录已有打开的同名文件。'
      field.focus()
    } else field.value = name
  }
  dialog.showModal()
  field.focus()
  field.setSelectionRange(0, Math.max(1, current.length - ext.length))
  return new Promise((resolve) =>
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok' ? field.value : null), {
      once: true
    })
  )
}

// The menus share dismissal, keyboard navigation and viewport bounds.
export function popups() {
  let current: HTMLElement | null = null
  let invoker: HTMLElement | null = null
  function hideRecent() {
    el('recentMenu').hidden = true
    el('recent').setAttribute('aria-expanded', 'false')
  }
  function dismiss(restore = false) {
    if (!current) return
    current.hidden = true
    current = null
    el('more').setAttribute('aria-expanded', 'false')
    el('help').setAttribute('aria-expanded', 'false')
    hideRecent()
    invoker?.closest('.tab')?.classList.remove('context-target')
    if (restore) invoker?.focus()
    invoker = null
  }
  function show(menu: HTMLElement, anchor: HTMLElement, x: number, y: number, keys = false) {
    dismiss()
    current = menu
    invoker = anchor
    anchor.closest('.tab')?.classList.add('context-target')
    if (menu.id === 'menu' || menu.id === 'helpMenu') anchor.setAttribute('aria-expanded', 'true')
    menu.hidden = false
    const { width, height } = menu.getBoundingClientRect()
    menu.style.left = Math.max(5, Math.min(x, window.innerWidth - width - 6)) + 'px'
    menu.style.top = Math.max(5, Math.min(y, window.innerHeight - height - 6)) + 'px'
    if (keys) menu.querySelector<HTMLButtonElement>('button:enabled')?.focus()
  }
  function outside(e: Event) {
    if (
      current &&
      !e.composedPath().includes(current) &&
      !e.composedPath().includes(el('more')) &&
      !e.composedPath().includes(el('help'))
    )
      dismiss()
  }
  document.addEventListener('pointerdown', outside, true)
  window.addEventListener('blur', () => dismiss())
  window.addEventListener('resize', () => dismiss())
  el('tabs').addEventListener('scroll', () => dismiss())
  document.addEventListener(
    'click',
    (e) => {
      if (!current) return
      const action = (e.target as HTMLElement).closest('button')
      if (action === el('recent')) return
      if (action && current.contains(action)) dismiss()
      else outside(e)
    },
    true
  )
  window.addEventListener(
    'keydown',
    (e) => {
      if (!current) return
      if (e.key === 'ArrowRight' && document.activeElement === el('recent')) {
        e.preventDefault()
        e.stopImmediatePropagation()
        el('recent').click()
        return
      }
      if (!el('recentMenu').hidden && ['Escape', 'ArrowLeft'].includes(e.key)) {
        e.preventDefault()
        e.stopImmediatePropagation()
        hideRecent()
        el('recent').focus()
        return
      }
      if (e.key === 'Escape' || e.key === 'Tab') {
        e.stopImmediatePropagation()
        if (e.key === 'Escape') e.preventDefault()
        dismiss(true)
        return
      }
      const scope = el('recentMenu').hidden ? current : el('recentMenu')
      const items = Array.from(scope.querySelectorAll<HTMLButtonElement>(':scope > button:enabled'))
      if (!items.length) return
      const index = items.indexOf(document.activeElement as HTMLButtonElement)
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        e.stopImmediatePropagation()
        e.preventDefault()
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : e.key === 'ArrowDown'
                ? (index + 1) % items.length
                : index <= 0
                  ? items.length - 1
                  : index - 1
        items[next].focus()
      } else if (e.ctrlKey || e.altKey || e.metaKey) dismiss()
    },
    true
  )
  return {
    show,
    dismiss,
    hideRecent,
    toggleHelp(keys: boolean) {
      if (current === el('helpMenu')) return dismiss(true)
      const btn = el('help'),
        box = btn.getBoundingClientRect()
      show(el('helpMenu'), btn, box.left, box.bottom + 4, keys)
    },
    toggleFile(keys: boolean) {
      if (current === el('menu')) return dismiss(true)
      const button = el('more'),
        rect = button.getBoundingClientRect()
      show(el('menu'), button, rect.left, rect.bottom + 4, keys)
    }
  }
}
