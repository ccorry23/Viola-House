'use client'

import Dexie, { type EntityTable } from 'dexie'
import type { Book, CastMember, ListingCopy, ObjectCheck, Page, StoryObject, StoryScene } from '../types'

/**
 * Local-first store. This IndexedDB database is the app's source of truth and
 * works entirely offline. Optional Supabase sync (when configured) mirrors
 * `books` and `pages` to the cloud for backup / multi-device — see lib/sync.
 */
class StorybookDB extends Dexie {
  books!: EntityTable<Book, 'id'>
  pages!: EntityTable<Page, 'id'>

  constructor() {
    super('storybook')
    this.version(1).stores({
      // Indexed fields only; the full record is stored regardless.
      books: 'id, updatedAt, status',
      pages: 'id, bookId, [bookId+index]',
    })
  }
}

export const db = new StorybookDB()

// ---- Book helpers -----------------------------------------------------------

export async function putBook(book: Book): Promise<void> {
  await db.books.put({ ...book, updatedAt: Date.now() })
}

export async function getBook(id: string): Promise<Book | undefined> {
  return db.books.get(id)
}

export async function deleteBook(id: string): Promise<void> {
  await db.transaction('rw', db.books, db.pages, async () => {
    await db.pages.where('bookId').equals(id).delete()
    await db.books.delete(id)
  })
}

/**
 * Patch a book by id and bump updatedAt. Returns the updated book (or
 * undefined if it no longer exists).
 */
export async function patchBook(
  id: string,
  patch: Partial<Book>
): Promise<Book | undefined> {
  return db.transaction('rw', db.books, async () => {
    const existing = await db.books.get(id)
    if (!existing) return undefined
    const updated: Book = { ...existing, ...patch, id, updatedAt: Date.now() }
    await db.books.put(updated)
    return updated
  })
}

/** Save one part of the listing copy, merged with what's already stored. */
export async function patchListing(
  id: string,
  part: Partial<ListingCopy>
): Promise<void> {
  await db.transaction('rw', db.books, async () => {
    const existing = await db.books.get(id)
    if (!existing) return
    await db.books.put({
      ...existing,
      listing: { ...existing.listing, ...part },
      updatedAt: Date.now(),
    })
  })
}

// ---- Page helpers -----------------------------------------------------------

export async function getPages(bookId: string): Promise<Page[]> {
  const pages = await db.pages.where('bookId').equals(bookId).toArray()
  return pages.sort((a, b) => a.index - b.index)
}

export async function replacePages(
  bookId: string,
  pages: Page[]
): Promise<void> {
  await db.transaction('rw', db.pages, async () => {
    await db.pages.where('bookId').equals(bookId).delete()
    if (pages.length) await db.pages.bulkPut(pages)
  })
}

export async function patchPage(
  id: string,
  patch: Partial<Page>
): Promise<void> {
  await db.transaction('rw', db.pages, async () => {
    const existing = await db.pages.get(id)
    if (!existing) return
    await db.pages.put({ ...existing, ...patch, id, updatedAt: Date.now() })
  })
}

/** How many previous images to keep per page for undo. */
const MAX_IMAGE_HISTORY = 5

/**
 * Replace a page's image while pushing the previous one onto its undo history.
 * Used when the author accepts a tweaked / regenerated / uploaded image, so a
 * change can always be walked back.
 */
export async function setPageImageWithHistory(
  id: string,
  image: Blob,
  source: 'ai' | 'upload',
  objectCheck?: ObjectCheck,
  paintedWithPrevAt?: number
): Promise<void> {
  await db.transaction('rw', db.pages, async () => {
    const existing = await db.pages.get(id)
    if (!existing) return
    const history = existing.image
      ? [existing.image, ...(existing.imageHistory ?? [])].slice(0, MAX_IMAGE_HISTORY)
      : existing.imageHistory ?? []
    await db.pages.put({
      ...existing,
      image,
      imageHistory: history,
      imageStatus: 'ready',
      imageSource: source,
      // A check describes one specific picture; a new picture needs its own.
      objectCheck,
      imageAt: Date.now(),
      paintedWithPrevAt,
      updatedAt: Date.now(),
    })
  })
}

/** Undo: restore the most recent previous image from a page's history. */
export async function undoPageImage(id: string): Promise<void> {
  await db.transaction('rw', db.pages, async () => {
    const existing = await db.pages.get(id)
    if (!existing) return
    const [prev, ...rest] = existing.imageHistory ?? []
    if (!prev) return
    await db.pages.put({
      ...existing,
      image: prev,
      objectCheck: undefined,
      imageAt: Date.now(),
      paintedWithPrevAt: undefined,
      imageHistory: rest,
      imageStatus: 'ready',
      updatedAt: Date.now(),
    })
  })
}

/**
 * Replace a book's cover (the style anchor) while pushing the previous cover
 * onto its undo history. Reads fresh inside the transaction so it never clobbers
 * a concurrent style-field save. Used when the author accepts a tweaked /
 * regenerated / uploaded cover.
 */
export async function setBookCoverWithHistory(
  bookId: string,
  cover: Blob
): Promise<void> {
  await db.transaction('rw', db.books, async () => {
    const b = await db.books.get(bookId)
    if (!b) return
    const prev = b.style.characterSheet
    const history = prev
      ? [prev, ...(b.style.coverHistory ?? [])].slice(0, MAX_IMAGE_HISTORY)
      : b.style.coverHistory ?? []
    await db.books.put({
      ...b,
      style: { ...b.style, characterSheet: cover, coverHistory: history },
      updatedAt: Date.now(),
    })
  })
}

/** Undo: restore the most recent previous cover from a book's history. */
export async function undoBookCover(bookId: string): Promise<void> {
  await db.transaction('rw', db.books, async () => {
    const b = await db.books.get(bookId)
    if (!b) return
    const [prev, ...rest] = b.style.coverHistory ?? []
    if (!prev) return
    await db.books.put({
      ...b,
      style: { ...b.style, characterSheet: prev, coverHistory: rest },
      updatedAt: Date.now(),
    })
  })
}

// ---- Cast (recurring character references) ---------------------------------

/**
 * Apply a change to a book's cast, computed from the current cast, inside a
 * fresh-read transaction so concurrent edits don't clobber each other.
 */
async function mutateCast(
  bookId: string,
  fn: (cast: CastMember[]) => CastMember[]
): Promise<void> {
  await db.transaction('rw', db.books, async () => {
    const b = await db.books.get(bookId)
    if (!b) return
    await db.books.put({
      ...b,
      cast: fn(b.cast ?? []),
      updatedAt: Date.now(),
    })
  })
}

/** Add a new (empty) cast member and return its id. */
export async function addCastMember(bookId: string): Promise<string> {
  const id = crypto.randomUUID()
  await mutateCast(bookId, (cast) => [...cast, { id, name: '' }])
  return id
}

/** Patch a cast member's name/description (not the image). */
export async function patchCastMember(
  bookId: string,
  memberId: string,
  patch: Partial<Pick<CastMember, 'name' | 'description' | 'suggested'>>
): Promise<void> {
  await mutateCast(bookId, (cast) =>
    cast.map((m) => (m.id === memberId ? { ...m, ...patch } : m))
  )
}

/** Remove a cast member entirely (a story re-read won't suggest them again). */
export async function removeCastMember(
  bookId: string,
  memberId: string
): Promise<void> {
  await db.transaction('rw', db.books, async () => {
    const b = await db.books.get(bookId)
    if (!b) return
    const gone = (b.cast ?? []).find((m) => m.id === memberId)
    await db.books.put({
      ...b,
      cast: (b.cast ?? []).filter((m) => m.id !== memberId),
      dismissedCast: gone?.name.trim()
        ? [...new Set([...(b.dismissedCast ?? []), gone.name.trim()])]
        : b.dismissedCast,
      updatedAt: Date.now(),
    })
  })
}

/** Mark that a page still matches the page before it (dismiss the warning). */
export async function acknowledgePrevPage(pageId: string, prevImageAt: number): Promise<void> {
  await patchPage(pageId, { paintedWithPrevAt: prevImageAt })
}

/** Set a cast member's reference image, keeping the previous one for undo. */
export async function setCastMemberImage(
  bookId: string,
  memberId: string,
  image: Blob
): Promise<void> {
  await mutateCast(bookId, (cast) =>
    cast.map((m) => {
      if (m.id !== memberId) return m
      const history = m.image
        ? [m.image, ...(m.imageHistory ?? [])].slice(0, MAX_IMAGE_HISTORY)
        : m.imageHistory ?? []
      return { ...m, image, imageHistory: history }
    })
  )
}

/** Undo: restore a cast member's previous reference image. */
export async function undoCastMemberImage(
  bookId: string,
  memberId: string
): Promise<void> {
  await mutateCast(bookId, (cast) =>
    cast.map((m) => {
      if (m.id !== memberId) return m
      const [prev, ...rest] = m.imageHistory ?? []
      if (!prev) return m
      return { ...m, image: prev, imageHistory: rest }
    })
  )
}

// ---- Story objects (recurring props / places) -------------------------------

async function mutateObjects(
  bookId: string,
  fn: (objects: StoryObject[], book: Book) => Partial<Book> | StoryObject[]
): Promise<void> {
  await db.transaction('rw', db.books, async () => {
    const b = await db.books.get(bookId)
    if (!b) return
    const out = fn(b.objects ?? [], b)
    const patch = Array.isArray(out) ? { objects: out } : out
    await db.books.put({ ...b, ...patch, updatedAt: Date.now() })
  })
}

/** Add a blank object the author fills in; returns its id. */
export async function addStoryObject(bookId: string): Promise<string> {
  const id = crypto.randomUUID()
  await mutateObjects(bookId, (objs) => [...objs, { id, name: '', description: '' }])
  return id
}

/** Edit an object's text fields (editing also counts as reviewing it). */
export async function patchStoryObject(
  bookId: string,
  objectId: string,
  patch: Partial<Pick<StoryObject, 'name' | 'aliases' | 'description' | 'mustNot' | 'suggested'>>
): Promise<void> {
  await mutateObjects(bookId, (objs) =>
    objs.map((o) => (o.id === objectId ? { ...o, ...patch } : o))
  )
}

/** Delete an object; a scan won't suggest the same name again. */
export async function removeStoryObject(bookId: string, objectId: string): Promise<void> {
  await mutateObjects(bookId, (objs, book) => {
    const gone = objs.find((o) => o.id === objectId)
    return {
      objects: objs.filter((o) => o.id !== objectId),
      dismissedObjects: gone?.name.trim()
        ? [...new Set([...(book.dismissedObjects ?? []), gone.name.trim()])]
        : book.dismissedObjects,
    }
  })
}

/** Set (or clear, with null) an object's reference picture, keeping undo. */
export async function setStoryObjectImage(
  bookId: string,
  objectId: string,
  image: Blob | null,
  source?: StoryObject['imageSource']
): Promise<void> {
  await mutateObjects(bookId, (objs) =>
    objs.map((o) => {
      if (o.id !== objectId) return o
      const history = o.image
        ? [o.image, ...(o.imageHistory ?? [])].slice(0, MAX_IMAGE_HISTORY)
        : o.imageHistory ?? []
      return { ...o, image: image ?? undefined, imageSource: image ? source : undefined, imageHistory: history }
    })
  )
}

/** Undo: restore an object's previous reference picture. */
export async function undoStoryObjectImage(bookId: string, objectId: string): Promise<void> {
  await mutateObjects(bookId, (objs) =>
    objs.map((o) => {
      if (o.id !== objectId) return o
      const [prev, ...rest] = o.imageHistory ?? []
      if (!prev) return o
      return { ...o, image: prev, imageHistory: rest }
    })
  )
}

/**
 * Merge a duplicate into another object: the kept one gains the other's name
 * (as an alias), aliases, pages and rules, and its picture if it has none.
 */
export async function mergeStoryObjects(
  bookId: string,
  keepId: string,
  dropId: string
): Promise<void> {
  await mutateObjects(bookId, (objs) => {
    const keep = objs.find((o) => o.id === keepId)
    const drop = objs.find((o) => o.id === dropId)
    if (!keep || !drop || keep === drop) return objs
    const merged: StoryObject = {
      ...keep,
      aliases: [...new Set([...(keep.aliases ?? []), drop.name, ...(drop.aliases ?? [])].filter((a) => a && a !== keep.name))],
      pages: [...new Set([...(keep.pages ?? []), ...(drop.pages ?? [])])].sort((a, b) => a - b),
      mustNot: [...new Set([...(keep.mustNot ?? []), ...(drop.mustNot ?? [])])],
      image: keep.image ?? drop.image,
      imageSource: keep.image ? keep.imageSource : drop.imageSource,
      suggested: false,
    }
    return objs.filter((o) => o.id !== dropId).map((o) => (o.id === keepId ? merged : o))
  })
}

// ---- Story flow (scenes) -----------------------------------------------------

async function mutateFlow(
  bookId: string,
  fn: (scenes: StoryScene[]) => StoryScene[]
): Promise<void> {
  await db.transaction('rw', db.books, async () => {
    const b = await db.books.get(bookId)
    if (!b?.storyFlow) return
    const scenes = fn(b.storyFlow.scenes.map((sc) => ({ ...sc, pages: [...sc.pages] })))
      .filter((sc) => sc.pages.length > 0)
      .map((sc) => ({ ...sc, pages: [...sc.pages].sort((a, c) => a - c) }))
      .sort((a, c) => a.pages[0] - c.pages[0])
    await db.books.put({
      ...b,
      storyFlow: { ...b.storyFlow, scenes, edited: true },
      updatedAt: Date.now(),
    })
  })
}

/** Edit a scene's setting / time (marks the flow as author-edited). */
export async function patchStoryScene(
  bookId: string,
  sceneId: string,
  patch: Partial<Pick<StoryScene, 'setting' | 'time' | 'clothing'>>
): Promise<void> {
  await mutateFlow(bookId, (scenes) => scenes.map((sc) => (sc.id === sceneId ? { ...sc, ...patch } : sc)))
}

/**
 * Put a page in another scene, or (sceneId 'new') start a new scene at that
 * page — the next pages of its old scene move with it, so "home starts here"
 * is one click.
 */
export async function movePageToScene(bookId: string, pageIndex: number, sceneId: string): Promise<void> {
  await mutateFlow(bookId, (scenes) => {
    const from = scenes.find((sc) => sc.pages.includes(pageIndex))
    if (sceneId === 'new') {
      if (!from) return scenes
      const moving = from.pages.filter((p) => p >= pageIndex)
      from.pages = from.pages.filter((p) => p < pageIndex)
      return [...scenes, { id: crypto.randomUUID(), setting: '', pages: moving }]
    }
    for (const sc of scenes) sc.pages = sc.pages.filter((p) => p !== pageIndex)
    const to = scenes.find((sc) => sc.id === sceneId)
    if (to) to.pages.push(pageIndex)
    return scenes
  })
}
