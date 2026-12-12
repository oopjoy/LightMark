import { invoke, isTauri } from '@tauri-apps/api/core'
import { DEFAULT_ACCENT, parseAccent, SWATCHES } from './accent'
import type { AppConfig } from './shared/types'
import { EDITOR_FONT_PRESETS, PREVIEW_FONT_PRESETS, matchPreset, clamp } from './appearance'

export interface SettingsController {
  refreshImages: () => void
  refreshAccent: () => void
  open: () => void
  close: () => void
  isOpen: () => boolean
  destroy: () => void
}

export function createSettingsPanel(options: {
  getConfig: () => AppConfig
  onChange: (partial: Partial<AppConfig>) => void | Promise<void>
}): SettingsController {
  const overlay = document.createElement('div')
  overlay.className = 'settings-overlay'
  overlay.hidden = true
  overlay.innerHTML = `
    <div class="settings-panel" role="dialog" aria-modal="true" aria-label="设置">
      <header class="settings-header">
        <h2>设置</h2>
        <button type="button" class="settings-close" data-action="close" title="关闭 (Esc)">×</button>
      </header>
      <div class="settings-body">
        <section class="settings-section">
          <h3>主题</h3>
          <div class="settings-row theme-choices" role="radiogroup" aria-label="明暗模式">
            <span>明暗模式</span>
            <div class="theme-toggle">
              <label class="theme-option">
                <input type="radio" name="theme" data-key="theme" value="light" />
                <span>浅色</span>
              </label>
              <label class="theme-option">
                <input type="radio" name="theme" data-key="theme" value="dark" />
                <span>深色</span>
              </label>
            </div>
          </div>
          <div class="settings-row accent-row">
            <span>主题色</span>
            <div class="accent-controls">
              <div class="swatches" role="radiogroup" aria-label="预设主题色">
                ${SWATCHES.map(
                  ([value, label]) => `
                  <label title="${label}" class="swatch">
                    <input type="radio" name="accentPreset" aria-label="${label}" value="${value}">
                    <span style="--swatch:${value}"></span>
                  </label>`
                ).join('')}
              </div>
              <div class="custom-accent">
                <input type="color" data-key="accentColor" aria-label="自定义主题色" title="选取颜色">
                <input id="accentHex" type="text" aria-label="主题色十六进制值" title="六位十六进制色值" maxlength="7" spellcheck="false" autocomplete="off">
              </div>
            </div>
          </div>
        </section>

        <section class="settings-section image-settings">
          <h3>粘贴截图</h3>
          <label class="settings-row">
            <span>图片存储方式</span>
            <select data-key="imageStorage">
              <option value="files">保存为文件</option>
              <option value="inline">Base64 内嵌</option>
            </select>
          </label>
          <div id="imageFileOptions">
            <label class="settings-row">
              <span>图片路径</span>
              <select data-key="imagePathMode">
                <option value="relative">相对目录</option>
                <option value="absolute">绝对目录</option>
              </select>
            </label>
            <label class="settings-row" id="relativeImageRow">
              <span>相对于文档所在目录</span>
              <input type="text" data-key="imageRelativeDir" placeholder="assets" spellcheck="false" autocomplete="off" aria-describedby="imagePathError"/>
            </label>
            <div class="settings-row" id="absoluteImageRow" hidden>
              <label for="imageAbsoluteDir">已授权的目录</label>
              <div class="image-picker">
                <select data-key="imageAbsoluteDir" id="imageAbsoluteDir"></select>
                <button id="chooseImageDirectory" type="button" title="选择并授权图片目录">选择…</button>
              </div>
            </div>
            <label class="settings-row checkbox">
              <input type="checkbox" data-key="imagePerDocument"/>
              <span>按文档名创建子目录</span>
            </label>
            <p id="imagePathError" role="alert" hidden></p>
            <p class="image-example" id="imageExample"></p>
          </div>
          <p class="settings-hint" id="imageStorageHint"></p>
        </section>

        <section class="settings-section">
          <h3>源码外观</h3>
          <label class="settings-row">
            <span>字体</span>
            <select data-key="editorFontPreset">
              ${EDITOR_FONT_PRESETS.map((p) => `<option value="${p.id}">${p.label}</option>`).join('')}
              <option value="custom">自定义…</option>
            </select>
          </label>
          <label class="settings-row settings-custom-font" data-for="editorFontFamily" hidden>
            <span>自定义字体</span>
            <input type="text" data-key="editorFontFamily" spellcheck="false" />
          </label>
          <label class="settings-row">
            <span>字号 <em data-val="editorFontSize"></em>px</span>
            <input type="range" min="11" max="24" step="1" data-key="editorFontSize" />
          </label>
          <label class="settings-row">
            <span>行距 <em data-val="editorLineHeight"></em></span>
            <input type="range" min="1.2" max="2.2" step="0.05" data-key="editorLineHeight" />
          </label>
          <div class="settings-row theme-choices" role="radiogroup" aria-label="源码配色">
            <span>源码配色</span>
            <div class="theme-toggle">
              <label class="theme-option">
                <input type="radio" name="sourceColoring" data-key="sourceColoring" value="on" />
                <span>默认</span>
              </label>
              <label class="theme-option">
                <input type="radio" name="sourceColoring" data-key="sourceColoring" value="off" />
                <span>关闭</span>
              </label>
            </div>
          </div>
          <p class="settings-hint">关闭源码配色后，正文和数学标记使用相同的文字颜色。</p>
        </section>

        <section class="settings-section">
          <h3>预览外观</h3>
          <label class="settings-row">
            <span>字体</span>
            <select data-key="previewFontPreset">
              ${PREVIEW_FONT_PRESETS.map((p) => `<option value="${p.id}">${p.label}</option>`).join('')}
              <option value="custom">自定义…</option>
            </select>
          </label>
          <label class="settings-row settings-custom-font" data-for="previewFontFamily" hidden>
            <span>自定义字体</span>
            <input type="text" data-key="previewFontFamily" spellcheck="false" />
          </label>
          <label class="settings-row">
            <span>字号 <em data-val="previewFontSize"></em>px</span>
            <input type="range" min="12" max="24" step="1" data-key="previewFontSize" />
          </label>
          <label class="settings-row">
            <span>行距 <em data-val="previewLineHeight"></em></span>
            <input type="range" min="1.2" max="2.4" step="0.05" data-key="previewLineHeight" />
          </label>
          <p class="settings-hint">源码和预览始终铺满各自栏位，可拖动中间分隔条调整比例。</p>
          <label class="css-label">自定义预览 CSS<textarea rows="3" data-key="customCss" placeholder=".preview-root h2 { color: #255ed7 }" spellcheck="false"></textarea></label>
        </section>

        <section class="settings-section">
          <h3>公式检查</h3>
          <label class="settings-row checkbox">
            <input type="checkbox" data-key="liveMathCheck" />
            <span>实时检查公式</span>
          </label>
          <p class="settings-hint">关闭时可从“检查公式”手动检查。大型公式文档建议关闭实时检查。</p>
        </section>

        <section class="settings-section">
          <h3>快捷键行为</h3>
          <label class="settings-row checkbox">
            <input type="checkbox" data-key="linkFontSizes" />
            <span>Ctrl+= / Ctrl+- 同时缩放源码与预览字号</span>
          </label>
          <p class="settings-hint">
            查找 <kbd>Ctrl+F</kbd> · 替换 <kbd>Ctrl+H</kbd> · 设置 <kbd>Ctrl+,</kbd> ·
            字号 <kbd>Ctrl+=</kbd> / <kbd>Ctrl+-</kbd> · 重置 <kbd>Ctrl+0</kbd>
          </p>
        </section>
      </div>
      <footer class="settings-footer">
        <button type="button" class="ghost" data-action="reset">恢复默认外观</button>
        <button type="button" class="primary" data-action="close">完成</button>
      </footer>
    </div>
  `
  document.body.appendChild(overlay)

  const panel = overlay.querySelector('.settings-panel') as HTMLElement

  function $(sel: string): HTMLElement | null {
    return overlay.querySelector(sel)
  }

  const picker = panel.querySelector<HTMLInputElement>('input[data-key="accentColor"]')!
  const hex = panel.querySelector<HTMLInputElement>('#accentHex')!
  const presets = panel.querySelectorAll<HTMLInputElement>('input[name="accentPreset"]')
  function refreshAccent() {
    const color = options.getConfig().accentColor
    picker.value = color
    for (const swatch of presets) swatch.checked = swatch.value === color
    if (document.activeElement !== hex) hex.value = color.toUpperCase()
  }
  function pickAccent(value: string) {
    const color = parseAccent(value)
    if (!color) return
    if (options.getConfig().accentColor !== color) void patch({ accentColor: color })
    refreshAccent()
  }
  for (const swatch of presets) swatch.onchange = () => pickAccent(swatch.value)
  picker.oninput = () => pickAccent(picker.value)
  picker.onchange = () => pickAccent(picker.value)
  hex.oninput = () => pickAccent(hex.value)
  hex.onblur = () => {
    hex.value = options.getConfig().accentColor.toUpperCase()
  }
  hex.onkeydown = (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      hex.blur()
    }
  }

  const storage = panel.querySelector<HTMLSelectElement>('[data-key=imageStorage]')!
  const mode = panel.querySelector<HTMLSelectElement>('[data-key=imagePathMode]')!
  const relative = panel.querySelector<HTMLInputElement>('[data-key=imageRelativeDir]')!
  const absolute = panel.querySelector<HTMLSelectElement>('[data-key=imageAbsoluteDir]')!
  const perDocument = panel.querySelector<HTMLInputElement>('[data-key=imagePerDocument]')!
  const choose = panel.querySelector<HTMLButtonElement>('#chooseImageDirectory')!
  const warning = $('#imagePathError')!
  const example = $('#imageExample')!
  const desktop = isTauri()
  let approved: string[] = []
  let generation = 0
  mode.options[1].disabled = !desktop

  function imageError(message = '') {
    warning.hidden = !message
    warning.textContent = message
    relative.setAttribute('aria-invalid', String(Boolean(message) && mode.value === 'relative'))
  }

  function showImageExample() {
    const local = mode.value === 'relative'
    const folder = local ? relative.value.trim() : absolute.value
    const sep = local || !folder.includes('\\') ? '/' : '\\'
    const path = [
      folder.replaceAll('\\', sep).replace(/[\\/]+$/, ''),
      perDocument.checked ? '笔记' : '',
      'paste-….png'
    ]
      .filter(Boolean)
      .join(sep)
    example.hidden = !folder
    example.textContent = '示例：笔记.md → ' + path
  }

  function fillImages() {
    const config = options.getConfig()
    storage.value = config.imageStorage
    mode.value = config.imagePathMode
    relative.value = config.imageRelativeDir
    perDocument.checked = config.imagePerDocument
    const inline = storage.value === 'inline'
    const local = mode.value === 'relative'
    $('#imageFileOptions')!.hidden = inline
    $('#relativeImageRow')!.hidden = !local
    $('#absoluteImageRow')!.hidden = local
    $('#imageStorageHint')!.textContent = !desktop
      ? '浏览器预览中截图会内嵌。请在桌面版中保存到本地目录。'
      : inline
        ? '新截图直接写入 Markdown，便于单文件分享，但文档体积会增加。'
        : '仅影响新粘贴的截图。未命名文档会先内嵌，首次保存后再粘贴的截图才会写入目录。'
    absolute.replaceChildren(...approved.map((dir) => new Option(dir, dir)))
    if (!approved.includes(config.imageAbsoluteDir)) absolute.prepend(new Option('请选择目录', ''))
    absolute.value = config.imageAbsoluteDir
    if (absolute.selectedIndex === -1) absolute.selectedIndex = 0
    absolute.title = absolute.value
    imageError()
    showImageExample()
  }

  function refreshImages() {
    const id = ++generation
    fillImages()
    if (!desktop || overlay.hidden) return
    void invoke<string[]>('image_directories')
      .then((dirs) => {
        if (id !== generation) return
        approved = Array.isArray(dirs) ? dirs : []
        if (mode.value === 'absolute') {
          fillImages()
          if (!absolute.value) imageError('请重新选择并授权图片目录。')
        }
      })
      .catch(() => {
        if (id === generation && mode.value === 'absolute')
          imageError('无法读取已授权目录，请重新选择。')
      })
  }

  async function setImages(changes: Partial<AppConfig>) {
    await patch(changes)
    fillImages()
  }

  async function chooseFolder() {
    if (!desktop || choose.disabled) return
    choose.disabled = true
    mode.disabled = true
    storage.disabled = true
    try {
      const folder = await invoke<string | null>('choose_image_directory')
      if (!folder) {
        fillImages()
        return
      }
      if (!approved.includes(folder)) approved.push(folder)
      await setImages({ imagePathMode: 'absolute', imageAbsoluteDir: folder })
    } catch (error) {
      fillImages()
      imageError(String(error))
    } finally {
      choose.disabled = mode.disabled = storage.disabled = false
    }
  }

  storage.onchange = () =>
    void setImages({ imageStorage: storage.value === 'inline' ? 'inline' : 'files' })
  mode.onchange = () => {
    if (mode.value === 'relative') return void setImages({ imagePathMode: 'relative' })
    const current = options.getConfig().imageAbsoluteDir
    const dir = approved.includes(current) ? current : approved[0]
    if (!dir) return void chooseFolder()
    void setImages({ imagePathMode: 'absolute', imageAbsoluteDir: dir })
  }
  choose.onclick = () => void chooseFolder()
  absolute.onchange = () => {
    if (approved.includes(absolute.value)) void setImages({ imageAbsoluteDir: absolute.value })
  }
  perDocument.onchange = () => void setImages({ imagePerDocument: perDocument.checked })
  relative.oninput = () => {
    const dir = relative.value.trim().replaceAll('\\', '/').replace(/\/+$/, '')
    const invalid =
      !dir ||
      dir.startsWith('/') ||
      /[<>:"|?*\u0000-\u001f]/.test(dir) ||
      dir
        .split('/')
        .some(
          (s) =>
            !s ||
            s === '..' ||
            (s !== '.' && /[. ]$/.test(s)) ||
            /^(con|prn|aux|nul|conin\$|conout\$|com\d|lpt\d)(\.|$)/i.test(s)
        )
    imageError(invalid ? '请输入文档内的相对目录，不能包含盘符、.. 或非法字符。当前输入未保存。' : '')
    if (invalid) {
      example.hidden = true
      return
    }
    showImageExample()
    if (dir !== options.getConfig().imageRelativeDir) void patch({ imageRelativeDir: dir })
  }
  relative.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      relative.blur()
    }
  }

  function fillFromConfig(): void {
    refreshAccent()
    const c = options.getConfig()
    overlay.querySelector<HTMLTextAreaElement>('textarea')!.value = c.customCss
    const light = overlay.querySelector<HTMLInputElement>('input[data-key="theme"][value="light"]')
    const dark = overlay.querySelector<HTMLInputElement>('input[data-key="theme"][value="dark"]')
    if (light) light.checked = c.theme === 'light'
    if (dark) dark.checked = c.theme === 'dark'
    const sourceColoringOn = overlay.querySelector<HTMLInputElement>(
      'input[data-key="sourceColoring"][value="on"]'
    )
    const sourceColoringOff = overlay.querySelector<HTMLInputElement>(
      'input[data-key="sourceColoring"][value="off"]'
    )
    if (sourceColoringOn) sourceColoringOn.checked = c.sourceColoring !== false
    if (sourceColoringOff) sourceColoringOff.checked = c.sourceColoring === false

    const edPreset = overlay.querySelector<HTMLSelectElement>('[data-key="editorFontPreset"]')
    const edId = matchPreset(EDITOR_FONT_PRESETS, c.editorFontFamily)
    if (edPreset) edPreset.value = edId
    toggleCustom('editorFontFamily', edId === 'custom')
    const edCustom = overlay.querySelector<HTMLInputElement>('[data-key="editorFontFamily"]')
    if (edCustom) edCustom.value = c.editorFontFamily

    const pvPreset = overlay.querySelector<HTMLSelectElement>('[data-key="previewFontPreset"]')
    const pvId = matchPreset(PREVIEW_FONT_PRESETS, c.previewFontFamily)
    if (pvPreset) pvPreset.value = pvId
    toggleCustom('previewFontFamily', pvId === 'custom')
    const pvCustom = overlay.querySelector<HTMLInputElement>('[data-key="previewFontFamily"]')
    if (pvCustom) pvCustom.value = c.previewFontFamily

    setRange('editorFontSize', c.editorFontSize)
    setRange('previewFontSize', c.previewFontSize)
    setRange('editorLineHeight', c.editorLineHeight)
    setRange('previewLineHeight', c.previewLineHeight)

    const link = overlay.querySelector<HTMLInputElement>('[data-key="linkFontSizes"]')
    if (link) link.checked = c.linkFontSizes !== false
    const mathCheck = overlay.querySelector<HTMLInputElement>('[data-key="liveMathCheck"]')
    if (mathCheck) mathCheck.checked = c.liveMathCheck === true

    refreshLabels()
  }

  function setRange(key: string, value: number): void {
    const el = overlay.querySelector<HTMLInputElement>(`[data-key="${key}"]`)
    if (el) el.value = String(value)
  }

  function toggleCustom(which: 'editorFontFamily' | 'previewFontFamily', show: boolean): void {
    const row = overlay.querySelector<HTMLElement>(`.settings-custom-font[data-for="${which}"]`)
    if (row) row.hidden = !show
  }

  function refreshLabels(): void {
    const c = options.getConfig()
    const set = (k: string, v: string) => {
      const el = overlay.querySelector(`[data-val="${k}"]`)
      if (el) el.textContent = v
    }
    set('editorFontSize', String(c.editorFontSize))
    set('previewFontSize', String(c.previewFontSize))
    set('editorLineHeight', c.editorLineHeight.toFixed(2))
    set('previewLineHeight', c.previewLineHeight.toFixed(2))
  }

  async function patch(partial: Partial<AppConfig>): Promise<void> {
    await options.onChange(partial)
    refreshLabels()
  }

  overlay.addEventListener('click', (event) => {
    const t = event.target as HTMLElement
    if (t === overlay) {
      close()
      return
    }
    const action = t.closest<HTMLElement>('[data-action]')?.getAttribute('data-action')
    if (action === 'close') close()
    if (action === 'reset') {
      void patch({
        theme: 'light',
        accentColor: DEFAULT_ACCENT,
        customCss: '',
        fontSize: 15,
        editorFontSize: 15,
        previewFontSize: 16,
        editorFontFamily: EDITOR_FONT_PRESETS[0].value,
        previewFontFamily: PREVIEW_FONT_PRESETS[0].value,
        editorLineHeight: 1.55,
        sourceColoring: true,
        previewLineHeight: 1.7,
        previewMaxWidth: 0,
        linkFontSizes: true
      }).then(() => fillFromConfig())
    }
  })

  panel.addEventListener('change', (event) => {
    const el = event.target as HTMLInputElement | HTMLSelectElement
    const key = el.getAttribute('data-key')
    if (!key) return

    if (key === 'customCss') {
      void patch({ customCss: el.value })
      return
    }
    if (key === 'theme') {
      const input = el as HTMLInputElement
      if (input.type === 'radio' && !input.checked) return
      void patch({ theme: input.value === 'dark' ? 'dark' : 'light' })
      return
    }
    if (key === 'sourceColoring') {
      const input = el as HTMLInputElement
      if (input.type === 'radio' && !input.checked) return
      void patch({ sourceColoring: input.value !== 'off' })
      return
    }
    if (key === 'editorFontPreset') {
      if (el.value === 'custom') {
        toggleCustom('editorFontFamily', true)
        return
      }
      toggleCustom('editorFontFamily', false)
      const preset = EDITOR_FONT_PRESETS.find((p) => p.id === el.value)
      if (preset) void patch({ editorFontFamily: preset.value })
      return
    }
    if (key === 'previewFontPreset') {
      if (el.value === 'custom') {
        toggleCustom('previewFontFamily', true)
        return
      }
      toggleCustom('previewFontFamily', false)
      const preset = PREVIEW_FONT_PRESETS.find((p) => p.id === el.value)
      if (preset) void patch({ previewFontFamily: preset.value })
      return
    }
    if (key === 'editorFontFamily') {
      void patch({ editorFontFamily: el.value })
      return
    }
    if (key === 'previewFontFamily') {
      void patch({ previewFontFamily: el.value })
      return
    }
    if (key === 'linkFontSizes') {
      void patch({ linkFontSizes: (el as HTMLInputElement).checked })
      return
    }
    if (key === 'liveMathCheck') {
      void patch({ liveMathCheck: (el as HTMLInputElement).checked })
      return
    }
  })

  panel.addEventListener('input', (event) => {
    const el = event.target as HTMLInputElement
    const key = el.getAttribute('data-key')
    if (!key) return
    if (key === 'editorFontSize') {
      const n = clamp(Number(el.value), 11, 24)
      void patch({ editorFontSize: n, fontSize: n })
    } else if (key === 'previewFontSize') {
      void patch({ previewFontSize: clamp(Number(el.value), 12, 24) })
    } else if (key === 'editorLineHeight') {
      void patch({ editorLineHeight: clamp(Number(el.value), 1.2, 2.2) })
    } else if (key === 'previewLineHeight') {
      void patch({ previewLineHeight: clamp(Number(el.value), 1.2, 2.4) })
    } else if (key === 'editorFontFamily') {
      void patch({ editorFontFamily: el.value })
    } else if (key === 'previewFontFamily') {
      void patch({ previewFontFamily: el.value })
    }
  })

  function onKey(event: KeyboardEvent): void {
    if (event.key === 'Escape' && !overlay.hidden) {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }

  function open(): void {
    fillFromConfig()
    overlay.hidden = false
    refreshImages()
    panel.querySelector('.settings-body')!.scrollTop = 0
    document.addEventListener('keydown', onKey, true)
    // focus first control
    const first = overlay.querySelector<HTMLElement>('select, input, button')
    first?.focus()
  }

  function close(): void {
    if (overlay.hidden) return
    overlay.hidden = true
    generation++
    document.removeEventListener('keydown', onKey, true)
  }

  function isOpen(): boolean {
    return !overlay.hidden
  }

  function destroy(): void {
    close()
    overlay.remove()
  }

  return { open, close, isOpen, destroy, refreshAccent, refreshImages }
}
