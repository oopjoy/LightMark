# LightMark

面向数学写作的本地 Markdown 编辑器。桌面端由 Tauri 2 和 Rust 实现，源码编辑用 CodeMirror 6，右侧预览用 markdown-it 和 KaTeX 0.17。直接编辑磁盘上的 UTF-8 文件。LightMark 与旧版 Light KaTeX Editor 使用不同的程序目录和设置。

## Windows 快速启动

提供 Windows 安装包（`LightMark_0.0.1_x64-setup.exe`）与便携压缩包（`LightMark-0.0.1-windows-x64.zip`）。使用便携压缩包时请先完整解压，保留同目录的 `WebView2Loader.dll`，电脑需要 Microsoft Edge WebView2 运行时。双击程序进入示例笔记，也可以把多个 Markdown 文件拖到窗口，或把文件路径作为命令行参数。当前构建未做数字签名。

![LightMark 编辑界面](docs/workspace.png)

## 外观与工具栏

新窗口默认收起左侧文档大纲。点击标签栏最左侧的大纲按钮或按 Ctrl+Shift+O 可以平滑展开和收起。按钮固定在标签左侧，切换标签时保留当前窗口的选择。系统启用减少动态效果时直接切换。

默认使用蓝灰白配色。打开“设置 → 主题 → 主题色”可以选择六个预设之一，或用取色器及六位十六进制色值自定义。选色立即生效并在下次启动时保留。切换深浅模式时自动调整显示亮度，保留原始色值。点击第一个蓝色圆点，仅将主题色切回默认蓝。

标签栏最右侧依次是加粗、斜体、无序列表、行内公式、独立公式、检查公式和同步滚动。窗口较窄时，后两项只显示图标，悬停可查看说明。同步滚动只在分屏时可用。标签较多时，在标签区域滚动鼠标滚轮可以横向切换可见范围。

[大纲展开截图](docs/outline.png) · [主题色设置截图](docs/settings.png)

## 复制预览选区

在预览区拖选需要的内容，右键可以选择三种复制方式。选区包含数学公式的一部分时，会保留完整公式，避免拆散分数与上下标。

- **复制** 或 `Ctrl+C` 复制 Unicode 纯文本，例如 Δt/γ、L²、10⁻⁶。无法用单个 Unicode 字符表示的上下标使用括号标注。无法解析的公式保留原文。
- **复制为 HTML** 将片段写为 HTML 富文本，公式使用 MathML。粘贴到纯文本编辑器时得到 HTML 源码。公式显示取决于目标应用对 MathML 的支持。
- **复制为 Markdown** 保留所选范围的加粗、链接、列表、代码、表格与 LaTeX 分隔符。排版标记会根据选区重建，若要精确保留每个原始字符，可以在源码区直接复制。

[预览右键菜单](docs/preview-menu.png) · [源码右键菜单](docs/source-menu.png)

## 输入公式

1. 按 `Ctrl+M` 插入行内公式，或按 `Ctrl+Shift+M` 插入独立公式。
2. 输入 `\fra`，用 Tab 或 Enter 确认分式。输入分子，按 Tab 切到分母。Shift+Tab 返回上一项，Esc 退出提示或模板。
3. 输入 `\pmatrix` 或 `\begin{pmatrix` 可插入配对环境，用 Tab 填写矩阵元素。输入 `\aligned` 可插入两行对齐模板。
4. 按 F8 检查全文，点击错误行回到源码。设置中可以开启实时检查。

| 输入 | 插入的内容 |
| --- | --- |
| `\norm` | 范数 |
| `\abs` | 绝对值 |
| `\inner` | 内积 |
| `\pdv` | 偏导分式 |
| `\argmin`、`\argmax` | 带下标的极值算子 |
| `\sum`、`\int`、`\lim` | 求和、定积分和极限模板 |

补全在数学环境中生效，代码片段和围栏代码块保持原文。候选表由 `npm run generate:math` 从项目内安装的 KaTeX 生成并验证，编辑器在此基础上补充常用输入模板。快捷输入展开后保存标准 LaTeX。

## 常用操作

| 按键 | 操作 |
| --- | --- |
| Ctrl+O、Ctrl+N、Ctrl+W | 打开、新建、关闭当前标签 |
| Ctrl+S、Ctrl+Shift+S | 保存、另存为 |
| Ctrl+Tab、Ctrl+Shift+Tab | 切换标签 |
| Ctrl+F、Ctrl+H | 查找、替换 |
| Alt+1、Alt+2、Alt+3 | 源码、分屏、阅读 |
| Ctrl+Shift+O | 切换大纲 |
| Ctrl+T、Ctrl+, | 明暗主题、外观设置 |
| Ctrl+P | 导出 PDF 并另存为 |

双击预览段落可以跳回对应源码行。右键源码可以跳到预览。分屏可同步滚动，拖动中间的分隔条调整比例。点击左上角“文件”或按 Alt+F 可以新建、打开、保存、另存为、重新加载、打开最近文件、导出 HTML、PDF 和长图 PNG。拖动顶部空白处移动窗口，双击可最大化或还原。

## 文件导出

- **导出 PDF** 或 **Ctrl+P** 直接打开保存对话框。内置样式为 A4 纵向、四边 18 mm 页边距、白底、16 px 正文和 1.7 倍行高，不加浏览器页眉页脚。PDF 文字可以选择和搜索。
- **导出长图 PNG** 将整个文档导出为一张图片。默认输出宽度 1920 像素。排版高度超过 24000 CSS 像素时降为 960 像素宽。超过 250000 CSS 像素时会提示改用 PDF。
- HTML、PDF 和 PNG 均使用操作时的全文，包含尚未保存的修改。切换标签或滚动不会改变已经开始导出的内容。PDF 和 PNG 在 Windows 桌面端使用独立的 WebView2 排版，字体和图片就绪后才生成文件。缺图会提示检查路径，原目标文件仅在生成成功后才替换。

## 最近文件与帮助

- **文件 → 打开最近文件** 列出最近 15 个成功打开或保存的 Markdown 文件，重命名后更新路径。记录保存在 `%APPDATA%\io.opjoy.lightmark\recent.json`。清空记录不会删除文档。
- **帮助** 可以查看快捷键、检查更新和查看版本、授权信息。按 F1 直接打开快捷键列表。
- **检查更新** 核对当前程序目录和上级 release 目录中的 `LightMark-版本-windows-x64.zip` 文件名。此版本未预设线上仓库。可在“在线更新源”中填写可信的 GitHub 公开仓库（所有者/仓库名），再点“保存并检查”。只在手动检查时请求[最新正式发布版本](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)，不传输笔记、文件列表或本地路径，不自动下载安装。清空仓库并保存可关闭在线检查。

[文件菜单](docs/file-menu.png) · [最近文件列表](docs/recent.png) · [帮助菜单](docs/help.png)

## 标签与窗口

右键单击需要操作的标签，无需先切换到该文档。

- **在新窗口打开** 保留原标签，新窗口显示当前内容，之后两边独立编辑。若一边先保存，另一边再次保存时会检查磁盘版本。
- **移动到新窗口** 交接未保存的内容、光标、撤销历史和滚动位置。新窗口加载成功才移除原标签，交接期间继续编辑会保留原标签。
- **关闭所有** 只处理当前窗口。会逐个询问是否保存，取消时保留原来的标签。全部关闭后留下一个空白文档。关闭单个标签可点击标签上的 × 或按 Ctrl+W。
- **复制文件路径** 和 **打开所在目录** 在文档首次保存后可用。
- **重命名** 在原目录改名，保留未保存的编辑，不覆盖同名文件。未保存过的标签只修改建议文件名。

[文件菜单截图](docs/file-menu.png) · [标签右键菜单截图](docs/tab-menu.png)

## 文件与恢复

- 已有路径的文档每次写入前比对磁盘版本。出现冲突时先另存为，或确认放弃本地修改后重新加载。写入以同目录临时文件完成，保留 UTF-8 BOM 与 LF / CRLF。
- 未保存的修改约每 1.8 秒写入一次恢复快照，保存在 `%APPDATA%\io.opjoy.lightmark\recovery`。未命名草稿会在下次启动时提示恢复。已命名文档重新打开时，可分别处理各个窗口留下的草稿。磁盘版本不一致时，草稿只恢复为独立副本。
- 在“设置 → 粘贴截图”中，可选择保存为文件或内嵌 Base64。默认使用文档旁的 `assets` 相对目录，也可指定子目录、按文档名建子目录，或通过文件夹选择器授权本机绝对目录。设置只影响新粘贴的 PNG，单张上限 32 MB。未命名文档的截图直接内嵌。
- 跨目录另存为时，文档目录内实际引用的相对路径图片会按相同目录结构复制。同名且内容不同会停止，避免覆盖。绝对路径图片不随文档移动。
- HTML 从完整源码生成，嵌入本地图片和 KaTeX 字体，远程图片仍依赖网络。自定义 CSS 只作用于预览和 HTML。
- 示例位于 [samples/product-tour.md](samples/product-tour.md)。首次打开的内置示例可以直接修改，另存为自己的文件。

## 开发与验证

前端需要 Node.js 22.12+ 或兼容版本。桌面端需要 Rust 与平台原生编译工具。参见 [Tauri 环境说明](https://v2.tauri.app/start/prerequisites/)。本机使用独立 Rust 工具链和已有的 MinGW，脚本会识别 `%LOCALAPPDATA%\LightMarkBuild`，只在当前进程中配置构建环境。

```powershell
.\scripts\windows.ps1 dev
.\scripts\windows.ps1 test
.\scripts\windows.ps1 build
```

也可以用标准环境执行 `npm ci`、`npm run desktop` 和 `npm run bundle`。前端独立调试运行 `npm run dev`，浏览器中保存使用下载方式。原生文件读写和恢复只在桌面版生效。UI 测试使用本机 Edge 和 127.0.0.1 的临时 Vite 测试服务。

推送 `v*` 标签（需与 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 版本号一致）时，GitHub Actions（[release.yml](.github/workflows/release.yml)）会自动运行单元测试、编译打包 Windows NSIS 安装包与便携压缩包，并发布对应 GitHub Release。

## 代码结构

- `src-tauri/src/export.rs`、`src-tauri/src/export_windows.rs` 与 `src/export-view.ts` 负责 PDF 和 PNG 导出。
- `src-tauri/src/recent.rs` 与 `src/help.ts` 负责最近文件、检查更新和帮助页面。
- `src-tauri/src/main.rs` 负责桌面命令、文件对话框、启动参数和拖放。
- `src-tauri/src/storage.rs` 负责文件版本、原子替换、快照和图片。
- `src-tauri/src/transfer.rs` 负责新建窗口、传递编辑器状态和接收确认。
- `src/main.ts` 管理多标签、文档生命周期、滚动和快捷键。
- `src/math-complete.ts` 管理数学上下文、命令排序、嵌套模板与占位符。
- `src/markdown/` 与 `src/preview.ts` 负责公式、表格、代码块、分段更新和完整文档导出。

沿用原 Light KaTeX Editor 的 MIT 授权编辑组件和数学解析代码，保留原项目版权声明。
