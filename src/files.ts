import { invoke, isTauri } from '@tauri-apps/api/core'
import type { FileData } from './shared/types'

export const basename = (s: string) => s.split(/[\\/]/).pop() || '未命名.md'
export function saveName(name: string) {
  return name.replace(/\.(md|markdown|mdown|mkd|mkdn|mdwn|mdtxt|mdtext)$/i, '') + '.html'
}
export type Receipt = Pick<FileData, 'path' | 'revision'>
export function download(name: string, body: string, mime: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([body], { type: mime }))
  a.download = basename(name)
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}
export function read(path: string) {
  return invoke<FileData>('read_document', { path })
}
export async function persist(
  file: FileData,
  name: string,
  source: string,
  saveAs: boolean,
  otherPaths: string[] = [],
  images: string[] = [],
  origin = file.path
) {
  if (!isTauri()) {
    download(name, source, 'text/markdown;charset=utf-8')
    return null
  }
  return invoke<Receipt | null>('save_document', {
    path: saveAs ? null : file.path || null,
    origin: origin || null,
    otherPaths,
    images,
    name,
    content: source,
    revision: file.revision,
    bom: file.bom,
    crlf: file.crlf
  })
}

// All writes for a document, including discards and snapshot cleanup, share one queue.
export class Queue {
  private tail: Promise<unknown> = Promise.resolve()
  run<T>(job: () => Promise<T>): Promise<T> {
    const task = this.tail.then(job)
    this.tail = task.catch(() => {})
    return task
  }
}

export function snapshot(path: string, content: string | null, revision?: string) {
  return path && isTauri()
    ? invoke<void>('recovery', { path, content, revision: revision || null })
    : Promise.resolve()
}
export function empty(content = ''): FileData {
  return { path: '', content, revision: '', crlf: false, bom: false, recovery: null }
}
