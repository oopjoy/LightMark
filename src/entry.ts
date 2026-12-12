import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'

if (isTauri() && getCurrentWindow().label.startsWith('export-')) {
  void import('./export-view').then(({ prepareExport }) => prepareExport())
} else {
  void import('./main')
}
