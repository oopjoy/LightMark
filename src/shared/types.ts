export interface AppConfig {
  splitRatio: number
  theme: 'light' | 'dark'
  accentColor: string
  fontSize: number
  editorFontSize: number
  previewFontSize: number
  editorFontFamily: string
  previewFontFamily: string
  editorLineHeight: number
  previewLineHeight: number
  sourceColoring: boolean
  previewMaxWidth: number
  linkFontSizes: boolean
  liveMathCheck: boolean
  syncScroll: boolean
  showOutline: boolean
  customCss: string
  imageStorage: 'files' | 'inline'
  imagePathMode: 'relative' | 'absolute'
  imageRelativeDir: string
  imageAbsoluteDir: string
  imagePerDocument: boolean
}
export type Mode = 'editor' | 'split' | 'preview'
export interface RecoveryItem {
  id: string
  content: string
  revision: string | null
  modifiedMs: number
  stale: boolean
  legacy: boolean
}
export interface FileData {
  recoveries?: RecoveryItem[]
  path: string
  content: string
  revision: string
  crlf: boolean
  bom: boolean
  recovery: string | null
}
