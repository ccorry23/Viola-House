'use client'

import Dexie, { type EntityTable } from 'dexie'
import { db, getPages, replacePages } from '@/lib/db/dexie'
import type { Book, Page } from '@/lib/types'

/**
 * A copy of the whole library in a real folder on this computer (Chrome/Edge
 * File System Access API), so books don't depend on browser storage alone and
 * are covered by the computer's normal backups.
 *
 * Folder layout (inside the folder the author picks):
 *   books/<Title> (<id8>)/book.json   — the book and its pages; every picture
 *                                        is replaced by {"$file": "assets/…"}
 *   books/<Title> (<id8>)/assets/…    — the pictures, named by content hash so
 *                                        an unchanged picture is never rewritten
 *   books/<Title> (<id8>)/story.txt   — the story as plain text, to read anywhere
 *
 * The folder handle is kept in a tiny separate IndexedDB so the main database
 * schema doesn't change.
 */

// ---- File System Access typings (not in TS's DOM lib yet) -------------------

type PermissionMode = { mode: 'readwrite' }
interface DirHandle extends FileSystemDirectoryHandle {
  queryPermission(opts: PermissionMode): Promise<PermissionState>
  requestPermission(opts: PermissionMode): Promise<PermissionState>
  values(): AsyncIterableIterator<FileSystemDirectoryHandle | FileSystemFileHandle>
}
type PickerWindow = Window & {
  showDirectoryPicker?: (opts: { id?: string; mode?: 'readwrite'; startIn?: string }) => Promise<DirHandle>
}

export const FORMAT = 'viola-house-book'
const BOOKS_DIR = 'books'
const ASSETS_DIR = 'assets'

// ---- Settings store ----------------------------------------------------------

interface Setting {
  key: string
  value: unknown
}
class FolderSettingsDB extends Dexie {
  kv!: EntityTable<Setting, 'key'>
  constructor() {
    super('viola-folder')
    this.version(1).stores({ kv: 'key' })
  }
}
const settings = new FolderSettingsDB()

export async function getSetting<T>(key: string): Promise<T | undefined> {
  return (await settings.kv.get(key))?.value as T | undefined
}
export async function setSetting(key: string, value: unknown) {
  await settings.kv.put({ key, value })
}

// ---- Folder access -----------------------------------------------------------

export function folderSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as PickerWindow).showDirectoryPicker === 'function'
}

export type FolderState =
  | { kind: 'unsupported' }
  | { kind: 'none' }
  /** Chosen before; the browser needs a click to allow it again. */
  | { kind: 'needs-permission'; name: string }
  | { kind: 'ready'; name: string }

export async function folderState(): Promise<FolderState> {
  if (!folderSupported()) return { kind: 'unsupported' }
  const dir = await getSetting<DirHandle>('folder')
  if (!dir) return { kind: 'none' }
  const p = await dir.queryPermission({ mode: 'readwrite' }).catch(() => 'denied' as PermissionState)
  return p === 'granted' ? { kind: 'ready', name: dir.name } : { kind: 'needs-permission', name: dir.name }
}

/** Ask the author to pick (or re-pick) the folder. Must run from a click. */
export async function chooseFolder(): Promise<string | null> {
  const picker = (window as PickerWindow).showDirectoryPicker
  if (!picker) return null
  try {
    const dir = await picker({ id: 'viola-house', mode: 'readwrite', startIn: 'documents' })
    await setSetting('folder', dir)
    // A different folder starts empty: everything must be written again.
    await setSetting('savedAt', {})
    return dir.name
  } catch {
    return null // cancelled
  }
}

/** Allow the remembered folder again after a browser restart. Must run from a click. */
export async function reconnectFolder(): Promise<boolean> {
  const dir = await getSetting<DirHandle>('folder')
  if (!dir) return false
  return (await dir.requestPermission({ mode: 'readwrite' }).catch(() => 'denied')) === 'granted'
}

export async function forgetFolder() {
  await settings.kv.delete('folder')
  await settings.kv.delete('savedAt')
  await settings.kv.delete('lastBackup')
}

async function readyFolder(): Promise<DirHandle | null> {
  const dir = await getSetting<DirHandle>('folder')
  if (!dir) return null
  const p = await dir.queryPermission({ mode: 'readwrite' }).catch(() => 'denied')
  return p === 'granted' ? dir : null
}

// ---- Helpers -----------------------------------------------------------------

async function writeFile(dir: FileSystemDirectoryHandle, name: string, data: Blob | string) {
  const fh = await dir.getFileHandle(name, { create: true })
  const w = await fh.createWritable()
  await w.write(data)
  await w.close()
}

async function hasFile(dir: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  try {
    await dir.getFileHandle(name)
    return true
  } catch {
    return false
  }
}

async function entries(dir: FileSystemDirectoryHandle) {
  const out: (FileSystemDirectoryHandle | FileSystemFileHandle)[] = []
  for await (const e of (dir as DirHandle).values()) out.push(e)
  return out
}

const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
}

async function blobName(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 32)}.${EXT[blob.type] ?? 'bin'}`
}

/** Replace every Blob (anywhere in the value) with a file reference, writing
 *  the file if it isn't in the folder yet. */
async function pack(value: unknown, assets: FileSystemDirectoryHandle, used: Set<string>): Promise<unknown> {
  if (value instanceof Blob) {
    const name = await blobName(value)
    if (!used.has(name)) {
      used.add(name)
      if (!(await hasFile(assets, name))) await writeFile(assets, name, value)
    }
    return { $file: `${ASSETS_DIR}/${name}`, type: value.type }
  }
  if (Array.isArray(value)) {
    const out = []
    for (const v of value) out.push(await pack(v, assets, used))
    return out
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = await pack(v, assets, used)
    return out
  }
  return value
}

/** The reverse of pack: turn file references back into Blobs. */
async function unpack(value: unknown, bookDir: FileSystemDirectoryHandle): Promise<unknown> {
  if (Array.isArray(value)) {
    const out = []
    for (const v of value) out.push(await unpack(v, bookDir))
    return out
  }
  if (value && typeof value === 'object') {
    const ref = value as { $file?: unknown; type?: unknown }
    if (typeof ref.$file === 'string') {
      const [folder, name] = ref.$file.split('/')
      const sub = await bookDir.getDirectoryHandle(folder)
      const file = await (await sub.getFileHandle(name)).getFile()
      return new Blob([await file.arrayBuffer()], { type: typeof ref.type === 'string' ? ref.type : file.type })
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = await unpack(v, bookDir)
    return out
  }
  return value
}

function folderNameFor(book: Book): string {
  const safe =
    (book.title || 'Untitled Book')
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60)
      .replace(/[. ]+$/, '') || 'Untitled Book'
  return `${safe} (${book.id.slice(0, 8)})`
}

function storyText(book: Book, pages: Page[]): string {
  const lines = [book.title, book.author ? `by ${book.author}` : '', '']
  for (const p of pages) lines.push(`— Page ${p.index + 1} —`, p.text.trim(), '')
  if (book.blurb?.trim()) lines.push('— Back cover —', book.blurb.trim(), '')
  return lines.join('\n')
}

/** The newest change to a book or any of its pages. */
function lastChange(book: Book, pages: Page[]): number {
  return Math.max(book.updatedAt, ...pages.map((p) => p.updatedAt ?? 0))
}

// ---- Save --------------------------------------------------------------------

async function saveOne(root: FileSystemDirectoryHandle, book: Book, pages: Page[]) {
  const booksDir = await root.getDirectoryHandle(BOOKS_DIR, { create: true })
  const name = folderNameFor(book)
  const bookDir = await booksDir.getDirectoryHandle(name, { create: true })
  const assets = await bookDir.getDirectoryHandle(ASSETS_DIR, { create: true })
  const used = new Set<string>()
  const packed = {
    format: FORMAT,
    version: 1,
    savedAt: new Date().toISOString(),
    book: await pack(book, assets, used),
    pages: await pack(pages, assets, used),
  }
  // book.json last: a half-written save never leaves a book.json pointing at
  // pictures that aren't there.
  await writeFile(bookDir, 'story.txt', storyText(book, pages))
  await writeFile(bookDir, 'book.json', JSON.stringify(packed, null, 1))
  // Pictures no longer used by this book (replaced or deleted).
  for (const e of await entries(assets)) {
    if (e.kind === 'file' && !used.has(e.name)) await assets.removeEntry(e.name).catch(() => {})
  }
  // The book was renamed: remove its folder under the old title.
  const tag = `(${book.id.slice(0, 8)})`
  for (const e of await entries(booksDir)) {
    if (e.kind === 'directory' && e.name !== name && e.name.endsWith(tag)) {
      await booksDir.removeEntry(e.name, { recursive: true }).catch(() => {})
    }
  }
}

export interface SaveResult {
  saved: number
  failed: string[]
}

/**
 * Write books to the folder. `all` rewrites every book (a full backup);
 * otherwise only books changed since their last save. Unchanged pictures are
 * skipped either way, so this is quick after the first time.
 */
export async function saveToFolder(
  opts: { all?: boolean; onProgress?: (done: number, total: number) => void } = {}
): Promise<SaveResult | null> {
  const root = await readyFolder()
  if (!root) return null
  const savedAt = (await getSetting<Record<string, number>>('savedAt')) ?? {}
  const books = await db.books.toArray()
  const todo: { book: Book; pages: Page[]; change: number }[] = []
  for (const book of books) {
    const pages = await getPages(book.id)
    const change = lastChange(book, pages)
    if (opts.all || !savedAt[book.id] || savedAt[book.id] < change) todo.push({ book, pages, change })
  }
  const result: SaveResult = { saved: 0, failed: [] }
  opts.onProgress?.(0, todo.length)
  for (const [i, t] of todo.entries()) {
    try {
      await saveOne(root, t.book, t.pages)
      savedAt[t.book.id] = t.change
      await setSetting('savedAt', savedAt)
      result.saved++
    } catch {
      result.failed.push(t.book.title || 'Untitled Book')
    }
    opts.onProgress?.(i + 1, todo.length)
  }
  if (!result.failed.length && (todo.length || opts.all)) await setSetting('lastBackup', Date.now())
  return result
}

export async function lastBackupAt(): Promise<number | undefined> {
  return getSetting<number>('lastBackup')
}

// ---- Restore -----------------------------------------------------------------

export interface RestoreResult {
  added: number
  updated: number
  skipped: number
  failed: string[]
}

/**
 * Bring books back from the folder: books missing from Viola are added, and
 * books whose folder copy is newer replace the browser copy. A browser copy
 * that's newer (or the same) is left alone.
 */
export async function restoreFromFolder(): Promise<RestoreResult | null> {
  const root = await readyFolder()
  if (!root) return null
  const result: RestoreResult = { added: 0, updated: 0, skipped: 0, failed: [] }
  let booksDir: FileSystemDirectoryHandle
  try {
    booksDir = await root.getDirectoryHandle(BOOKS_DIR)
  } catch {
    return result
  }
  const savedAt = (await getSetting<Record<string, number>>('savedAt')) ?? {}
  for (const e of await entries(booksDir)) {
    if (e.kind !== 'directory') continue
    try {
      const file = await (await e.getFileHandle('book.json')).getFile()
      const data = JSON.parse(await file.text()) as { format?: string; book?: unknown; pages?: unknown }
      if (data.format !== FORMAT || !data.book) throw new Error('not a book')
      const book = (await unpack(data.book, e)) as Book
      const pages = ((await unpack(data.pages ?? [], e)) as Page[]).map((p) => ({ ...p, bookId: book.id }))
      const change = lastChange(book, pages)
      const existing = await db.books.get(book.id)
      if (existing && lastChange(existing, await getPages(book.id)) >= change) {
        result.skipped++
        continue
      }
      await db.books.put(book)
      await replacePages(book.id, pages)
      savedAt[book.id] = change // the folder already has exactly this
      if (existing) result.updated++
      else result.added++
    } catch {
      result.failed.push(e.name)
    }
  }
  await setSetting('savedAt', savedAt)
  return result
}

/** Ask the browser not to clear Viola's storage when space runs low. */
export async function keepBrowserStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false
    return (await navigator.storage.persisted()) || (await navigator.storage.persist())
  } catch {
    return false
  }
}
