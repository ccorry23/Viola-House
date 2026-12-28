'use client'

import { db, getPages, replacePages, setBookCoverWithHistory, setPageImageWithHistory } from '@/lib/db/dexie'
import { getSetting, setSetting } from '@/lib/folder/library'
import { DEFAULT_TRIM } from '@/lib/kdp/constants'
import { sameCharacter } from '@/lib/objects/flow'
import { pagesFromBreaks } from '@/lib/pages/split'
import { newBook, type Book, type CastMember, type ListingCopy, type Page } from '@/lib/types'
import type { BookFields, BookUpdate, IncomingBook, IncomingPicture, LibraryEntry } from './types'

/**
 * Viola's side of the Claude connector: pick up books Claude added to the
 * online inbox, apply Claude's changes to library books, and report a summary
 * of the library back so Claude can see it. Runs in the browser that has the
 * connector key (the author's home computer).
 */

// ---- Key ------------------------------------------------------------------------

export async function connectorKey(): Promise<string | undefined> {
  return getSetting<string>('connectorKey')
}

export async function setConnectorKey(key: string | undefined) {
  await setSetting('connectorKey', key?.trim() || undefined)
  await setSetting('librarySig', undefined)
}

/** A new random key (for VIOLA_CONNECTOR_KEY). */
export function makeConnectorKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** The address to add in Claude (Settings → Connectors → Add custom connector). */
export function connectorLink(key: string): string {
  return `${window.location.origin}/api/mcp/${encodeURIComponent(key)}`
}

/** Accepts the key itself or the whole connector link. */
export function keyFromInput(input: string): string {
  const s = input.trim()
  const m = s.match(/\/api\/mcp\/([^/?#\s]+)/)
  return m ? decodeURIComponent(m[1]) : s
}

// ---- Turning Claude's fields into a Viola book ------------------------------------

/** Manuscript text + page breaks for these page texts (one page each). */
function manuscriptFor(pageTexts: string[]) {
  let text = ''
  const breaks: number[] = []
  pageTexts.forEach((t, i) => {
    if (i > 0) {
      text += '\n\n'
      breaks.push(text.length)
    }
    text += t
  })
  return { manuscriptText: text, pageBreaks: breaks }
}

function pageRecords(bookId: string, manuscriptText: string, pageBreaks: number[]): Page[] {
  const now = Date.now()
  return pagesFromBreaks(manuscriptText, pageBreaks).map((p, index) => ({
    id: crypto.randomUUID(),
    bookId,
    index,
    text: p.text,
    imageStatus: 'none',
    updatedAt: now,
  }))
}

function mergeCast(cast: CastMember[] | undefined, chars: BookFields['characters']): CastMember[] | undefined {
  if (!chars?.length) return cast
  const out = [...(cast ?? [])]
  for (const c of chars) {
    const i = out.findIndex((m) => sameCharacter(m.name, c.name))
    if (i >= 0) out[i] = { ...out[i], description: c.description ?? out[i].description, suggested: false }
    else out.push({ id: crypto.randomUUID(), name: c.name, description: c.description })
  }
  return out
}

function mergeListing(listing: ListingCopy | undefined, a: BookFields['amazon']): ListingCopy | undefined {
  if (!a) return listing
  const out: ListingCopy = { ...listing }
  if (a.description !== undefined) out.description = a.description
  if (a.subtitle !== undefined) {
    out.subtitle = a.subtitle
    out.subtitles = [a.subtitle, ...(listing?.subtitles ?? []).filter((s) => s !== a.subtitle)]
  }
  if (a.keywords) {
    out.keywords = a.keywords.map((k) => ({ keyword: k, why: 'Added by Claude' }))
    out.acceptedVariants = undefined // the variant helper starts fresh on new keywords
  }
  return out
}

function applyFields(book: Book, f: BookFields, hasPictures: boolean): Book {
  const next: Book = { ...book }
  if (f.title) next.title = f.title
  if (f.author !== undefined) next.author = f.author || undefined
  if (f.trim_size && !hasPictures) next.trimSize = f.trim_size
  if (f.back_cover_blurb !== undefined) next.blurb = f.back_cover_blurb
  const style = { ...book.style }
  if (f.art_style !== undefined) style.descriptor = f.art_style
  if (f.palette !== undefined) style.palette = f.palette
  if (f.cover_characters !== undefined) style.characters = f.cover_characters
  next.style = style
  next.cast = mergeCast(book.cast, f.characters)
  next.listing = mergeListing(book.listing, f.amazon)
  return next
}

export function bookFromIncoming(b: IncomingBook): { book: Book; pages: Page[] } {
  const base = { ...newBook(b.title, b.trim_size ?? DEFAULT_TRIM), id: b.id, createdAt: b.createdAt }
  const { manuscriptText, pageBreaks } = manuscriptFor(b.pages)
  const book: Book = {
    ...applyFields(base, b, false),
    manuscriptText,
    pageBreaks,
    breaksLocked: true,
    status: 'illustrating',
    updatedAt: Date.now(),
  }
  return { book, pages: pageRecords(book.id, manuscriptText, pageBreaks) }
}

// ---- Library summary ----------------------------------------------------------------

async function librarySummary(): Promise<LibraryEntry[]> {
  const books = await db.books.toArray()
  const out: LibraryEntry[] = []
  for (const b of books) {
    const pages = await getPages(b.id)
    out.push({
      id: b.id,
      title: b.title,
      author: b.author,
      status: b.status,
      pageCount: pages.length,
      pagesWithPictures: pages.filter((p) => p.image).length,
      hasCover: Boolean(b.style.characterSheet),
      hasBlurb: Boolean(b.blurb?.trim()),
      keywordCount: (b.listing?.keywords ?? []).filter((k) => k.keyword.trim()).length,
      pages: pages.map((p) => p.text),
      updatedAt: b.updatedAt,
    })
  }
  return out
}

// ---- Pickup -----------------------------------------------------------------------

export type InboxStatus =
  | { kind: 'off' }
  | { kind: 'ok'; checkedAt: number }
  | { kind: 'wrong-key' }
  | { kind: 'not-set-up'; problems: string[] }
  | { kind: 'error'; message: string }

export interface PickupResult {
  status: InboxStatus
  added: string[]
  updated: string[]
  /** Pictures put in books: book title → how many. */
  pictures: Record<string, number>
}

async function post(body: object): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch('/api/inbox', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  })
  return { status: res.status, data: await res.json().catch(() => ({})) }
}

function statusFrom(status: number, data: Record<string, unknown>): InboxStatus | null {
  if (status === 401) return { kind: 'wrong-key' }
  if (status === 503) return { kind: 'not-set-up', problems: (data.problems as string[]) ?? [] }
  if (status !== 200) return { kind: 'error', message: (data.error as string) || `Error ${status}` }
  return null
}

/**
 * Check the inbox once: add new books, apply changes, report the library.
 * Safe to call often; does nothing without a key.
 */
export async function pickUpFromClaude(): Promise<PickupResult> {
  const added: string[] = []
  const updated: string[] = []
  const placed: Record<string, number> = {}
  const key = await connectorKey()
  if (!key) return { status: { kind: 'off' }, added, updated, pictures: placed }

  // Report the library only when it changed (or every few hours).
  const summary = await librarySummary()
  const sig = JSON.stringify(summary)
  const last = await getSetting<{ sig: string; at: number }>('librarySig')
  const sendLibrary = !last || last.sig !== sig || Date.now() - last.at > 6 * 3600_000

  let { status, data } = await post({ key, library: sendLibrary ? summary : undefined })
  const bad = statusFrom(status, data)
  if (bad) return { status: bad, added, updated, pictures: placed }
  if (sendLibrary) await setSetting('librarySig', { sig, at: Date.now() })

  const books = (data.books as IncomingBook[]) ?? []
  const changes = (data.updates as BookUpdate[]) ?? []
  const pics = (data.pictures as IncomingPicture[]) ?? []
  const ack = {
    books: [] as { id: string; updatedAt: number }[],
    updates: [] as { id: string; updatedAt: number }[],
    pictures: [] as string[],
  }

  for (const b of books) {
    try {
      if (!(await db.books.get(b.id))) {
        const { book, pages } = bookFromIncoming(b)
        await db.books.put(book)
        await replacePages(book.id, pages)
        added.push(book.title)
      }
      ack.books.push({ id: b.id, updatedAt: b.updatedAt })
    } catch {
      // leave it in the inbox for the next try
    }
  }

  for (const u of changes) {
    try {
      const book = await db.books.get(u.id)
      if (book) {
        const pages = await getPages(book.id)
        const hasPictures = pages.some((p) => p.image)
        let next = applyFields(book, u, hasPictures)
        if (u.pages?.length && !hasPictures) {
          const m = manuscriptFor(u.pages)
          next = { ...next, ...m, breaksLocked: true }
          await replacePages(book.id, pageRecords(book.id, m.manuscriptText, m.pageBreaks))
        }
        await db.books.put({ ...next, updatedAt: Date.now() })
        updated.push(next.title)
      }
      // A change for a book deleted in Viola is dropped.
      ack.updates.push({ id: u.id, updatedAt: u.updatedAt })
    } catch {
      // try again next time
    }
  }

  // Pictures go in after the books, so a picture for a book that just arrived
  // finds it. Oldest first, so a newer picture for the same spot wins.
  const waitingIds = new Set(books.map((b) => b.id))
  for (const p of [...pics].sort((a, b) => a.addedAt - b.addedAt)) {
    try {
      const book = await db.books.get(p.bookId)
      if (!book) {
        // Still waiting to be added → try next time; deleted in Viola → drop.
        if (!waitingIds.has(p.bookId) || ack.books.some((a) => a.id === p.bookId)) ack.pictures.push(p.id)
        continue
      }
      const blob = await fetchPicture(key, p.id)
      if (blob === 'gone') {
        ack.pictures.push(p.id)
        continue
      }
      if (await placePicture(book, p, blob)) placed[book.title] = (placed[book.title] ?? 0) + 1
      ack.pictures.push(p.id)
    } catch {
      // try again next time
    }
  }

  if (ack.books.length || ack.updates.length || ack.pictures.length) {
    // Report the library again so Claude sees the new books in it.
    const fresh = await librarySummary()
    ;({ status, data } = await post({ key, ack, library: fresh }))
    if (status === 200) await setSetting('librarySig', { sig: JSON.stringify(fresh), at: Date.now() })
  }
  return { status: { kind: 'ok', checkedAt: Date.now() }, added, updated, pictures: placed }
}

async function fetchPicture(key: string, id: string): Promise<Blob | 'gone'> {
  const res = await fetch('/api/inbox/picture', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, id }),
    cache: 'no-store',
  })
  if (res.status === 404) return 'gone'
  if (!res.ok) throw new Error(`Picture download failed (${res.status})`)
  const blob = await res.blob()
  if (!blob.type.startsWith('image/')) throw new Error('Not a picture')
  return blob
}

/** Put a sent picture where it belongs (the old one goes to undo history). */
async function placePicture(book: Book, p: IncomingPicture, blob: Blob): Promise<boolean> {
  if (p.target === 'cover') {
    await setBookCoverWithHistory(book.id, blob)
    return true
  }
  if (p.target === 'back_cover') {
    await db.books.update(book.id, { backCoverImage: blob, updatedAt: Date.now() })
    return true
  }
  const page = (await getPages(book.id))[p.target - 1]
  if (!page) return false // the book has fewer pages now
  await setPageImageWithHistory(page.id, blob, 'upload')
  return true
}
