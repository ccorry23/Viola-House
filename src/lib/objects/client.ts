'use client'

import { db, patchPage, patchStoryObject, setPageImageWithHistory } from '@/lib/db/dexie'
import {
  compactImage,
  generatePageImage,
  generateReferenceSheet,
  refineImage,
} from '@/lib/images/client'
import { BLEED_IN, TRIM_SIZES, type TrimId } from '@/lib/kdp/constants'
import type {
  Book,
  CastMember,
  ObjectCheck,
  Page,
  Place,
  SceneOutfit,
  StoryFlow,
  StoryObject,
} from '@/lib/types'
import {
  castForPage,
  continuityClause,
  FLOW_VERSION,
  flowUsable,
  sameCharacter,
  objectsForFlowPage,
  placeForPage,
  placeKey,
  sceneKey,
  sceneLabel,
  sceneOf,
  snapSetting,
  storyContext,
  type StoryContext,
} from './flow'
import {
  mentions,
  mergeScan,
  scanSignature,
  type DetectedObject,
} from './match'

class ObjectsError extends Error {
  code?: string
  constructor(message: string, code?: string) {
    super(message)
    this.code = code
  }
}

async function callObjects<T>(payload: unknown): Promise<T> {
  const res = await fetch('/api/objects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ObjectsError(data.error || 'Story object request failed', data.code)
  return data as T
}

/** The fingerprint a scan of these pages + this cover would get. */
export function currentSignature(book: Book, pages: Page[]): string {
  const sorted = [...pages].sort((a, b) => a.index - b.index)
  return scanSignature(
    sorted.map((p) => p.text),
    book.style.characterSheet?.size ?? 0
  )
}

/** Is the registry's page list still trustworthy for these pages? */
export function scanIsCurrent(book: Book, pages: Page[]): boolean {
  return book.objectScan?.signature === currentSignature(book, pages)
}

/** The book's story flow, if it fits these pages (see flowUsable). */
export function bookFlow(book: Book, pages: Page[]): StoryFlow | null {
  return flowUsable(book.storyFlow, pages.length, currentSignature(book, pages)) ? book.storyFlow! : null
}

/** Objects for one page, using the book's latest registry, flow and scan state. */
export function pageObjects(book: Book, pages: Page[], page: Page): StoryObject[] {
  return objectsForFlowPage(book.objects, bookFlow(book, pages), page, scanIsCurrent(book, pages))
}

/** Where this page sits in the story (scene, setting, what to show), if known. */
export function pageStory(book: Book, pages: Page[], page: Page): StoryContext | undefined {
  const flow = bookFlow(book, pages)
  if (!flow) return undefined
  const texts: string[] = []
  for (const p of pages) texts[p.index] = p.text
  return storyContext(flow, page.index, texts) || undefined
}

/** What this page's picture must agree with on the pages around it (for the check). */
export function pageContinuity(book: Book, pages: Page[], page: Page): string {
  const story = pageStory(book, pages, page)
  return story ? continuityClause(story) : ''
}

/** The cast references this page should carry (see castForPage). */
export function pageCast(book: Book, pages: Page[], page: Page): CastMember[] {
  return castForPage(book.cast, bookFlow(book, pages), page)
}

/** The place (room, playground…) this page is set in, if it has been set up. */
export function pagePlace(book: Book, pages: Page[], page: Page): Place | undefined {
  return placeForPage(book.places, bookFlow(book, pages), page.index)
}

/** What a place's reference picture contributes to painting / checking this page. */
export function placeFor(book: Book, pages: Page[], page: Page, previousUsed: boolean) {
  const place = pagePlace(book, pages, page)
  if (!place || (!place.layout.trim() && !place.image)) return undefined
  // Don't send a page its own old picture, or the same picture twice (when the
  // previous page IS the place's reference and is already being sent).
  const sendImage =
    place.image &&
    place.fromPage !== page.index &&
    !(previousUsed && place.fromPage === page.index - 1)
  return {
    name: place.name,
    layout: place.layout,
    items: place.items ?? [],
    image: sendImage ? place.image : undefined,
  }
}

/** Ask the vision model to write down a place's layout from a picture of it. */
export async function describePlace(
  name: string,
  image: Blob,
  objects: string[]
): Promise<{ layout: string; items: string[] }> {
  const res = await callObjects<{ layout: string; items?: string[] }>({
    mode: 'place',
    name,
    objects,
    image: await compactImage(image, 1024),
  })
  return { layout: res.layout ?? '', items: res.items ?? [] }
}

/**
 * After a page gets a picture: if its place has no reference picture yet,
 * this picture becomes the place's look (and the layout is written down from
 * it, unless the author wrote their own). The first painted page of each
 * place sets how it looks for the rest of the book.
 */
export async function adoptPlaceReference(bookId: string, pageId: string): Promise<void> {
  await adoptPlaceLook(bookId, pageId).catch(() => {})
  await adoptSceneOutfit(bookId, pageId).catch(() => {})
}

/** The scene's locked outfits for this page, if written down yet. */
export function pageOutfit(book: Book, pages: Page[], page: Page): SceneOutfit | undefined {
  const flow = bookFlow(book, pages)
  const here = flow && sceneOf(flow, page.index)
  if (!here) return undefined
  const key = sceneKey(here.scene)
  return (book.sceneOutfits ?? []).find((o) => o.key === key)
}

/**
 * What the scene's locked outfits contribute to painting / checking this page.
 * The picture is skipped when it's this page's own old picture, or already
 * being sent as the previous page or the place's look.
 */
export function outfitFor(
  book: Book,
  pages: Page[],
  page: Page,
  sent: { previousIndex?: number; placeFromPage?: number } = {}
): { text: string; image?: Blob } | undefined {
  const o = pageOutfit(book, pages, page)
  if (!o?.outfits.trim()) return undefined
  const dup =
    o.fromPage === page.index || o.fromPage === sent.previousIndex || o.fromPage === sent.placeFromPage
  return { text: o.outfits, image: dup ? undefined : o.image }
}

/** Ask the vision model what each character wears in a picture. */
export async function describeOutfits(image: Blob, characters: string[]): Promise<string> {
  const res = await callObjects<{ outfits: string }>({
    mode: 'outfits',
    characters,
    image: await compactImage(image, 1024),
  })
  return res.outfits ?? ''
}

/**
 * After a page gets a picture: if its scene has no locked outfits yet, write
 * them down from this picture (the scene's first painted page sets what
 * everyone wears). If this page IS the scene's outfit reference and its
 * picture changed, follow it (and re-describe, unless the author edited).
 */
export async function adoptSceneOutfit(bookId: string, pageId: string): Promise<void> {
  const book = await db.books.get(bookId)
  const page = await db.pages.get(pageId)
  if (!book || !page?.image) return
  const pages = await db.pages.where('bookId').equals(bookId).toArray()
  const flow = bookFlow(book, pages)
  const here = flow && sceneOf(flow, page.index)
  if (!here) return
  const key = sceneKey(here.scene)
  const existing = (book.sceneOutfits ?? []).find((o) => o.key === key)
  if (existing && existing.fromPage !== page.index) return
  if (existing && existing.image === page.image) return
  const characters = [
    ...new Set([...(flow!.pages[page.index]?.characters ?? []), ...(here.scene.characters ?? [])]),
  ]
  const outfits =
    existing?.edited ? existing.outfits : (await describeOutfits(page.image, characters)) || existing?.outfits || ''
  await saveSceneOutfit(bookId, key, { outfits, fromPage: page.index, image: page.image })
}

/** Create or update a scene's locked outfits. */
export async function saveSceneOutfit(
  bookId: string,
  key: string,
  patch: Partial<SceneOutfit>
): Promise<void> {
  await db.transaction('rw', db.books, async () => {
    const b = await db.books.get(bookId)
    if (!b) return
    const list = [...(b.sceneOutfits ?? [])]
    const i = list.findIndex((o) => o.key === key)
    if (i >= 0) list[i] = { ...list[i], ...patch }
    else list.push({ key, outfits: '', fromPage: 0, ...patch })
    await db.books.put({ ...b, sceneOutfits: list, updatedAt: Date.now() })
  })
}

async function adoptPlaceLook(bookId: string, pageId: string): Promise<void> {
  const book = await db.books.get(bookId)
  const page = await db.pages.get(pageId)
  if (!book || !page?.image) return
  const pages = await db.pages.where('bookId').equals(bookId).toArray()
  const flow = bookFlow(book, pages)
  const here = flow && sceneOf(flow, page.index)
  if (!here?.scene.setting.trim()) return
  const existing = placeForPage(book.places, flow, page.index)
  // The reference page itself got a new picture (accepted, fixed, undone):
  // the place's look follows it, so a fixed mistake isn't copied onto new pages.
  if (existing?.image && existing.fromPage === page.index) {
    if (existing.image !== page.image) await savePlace(bookId, existing.name, { image: page.image })
    return
  }
  if (existing?.image) return
  const objects = pageObjects(book, pages, page).map((o) => o.name)
  let described: { layout: string; items: string[] } | null = null
  if (!existing?.edited) {
    try {
      described = await describePlace(here.scene.setting, page.image, objects)
    } catch {
      // The picture still works as the reference without a written layout.
    }
  }
  await savePlace(bookId, here.scene.setting, {
    image: page.image,
    fromPage: page.index,
    source: 'page',
    ...(described ? { layout: described.layout || existing?.layout || '', items: described.items } : {}),
  })
}

/** Use another page's picture as a place's look (and re-describe its layout). */
export async function setPlaceFromPage(bookId: string, setting: string, pageIndex: number): Promise<void> {
  const book = await db.books.get(bookId)
  const pages = await db.pages.where('bookId').equals(bookId).toArray()
  const page = pages.find((p) => p.index === pageIndex)
  if (!book || !page?.image) return
  const existing = (book.places ?? []).find((p) => placeKey(p.name) === placeKey(setting))
  const described = existing?.edited
    ? null
    : await describePlace(setting, page.image, pageObjects(book, pages, page).map((o) => o.name))
  await savePlace(bookId, setting, {
    image: page.image,
    fromPage: pageIndex,
    source: 'page',
    ...(described ? { layout: described.layout || existing?.layout || '', items: described.items } : {}),
  })
}

/** Create or update the place for a setting. */
export async function savePlace(bookId: string, setting: string, patch: Partial<Place>): Promise<void> {
  await db.transaction('rw', db.books, async () => {
    const b = await db.books.get(bookId)
    if (!b) return
    const places = [...(b.places ?? [])]
    const i = places.findIndex((p) => placeKey(p.name) === placeKey(setting))
    if (i >= 0) places[i] = { ...places[i], ...patch }
    else places.push({ id: crypto.randomUUID(), name: setting.trim(), layout: '', ...patch })
    await db.books.put({ ...b, places, updatedAt: Date.now() })
  })
}

/** What characters wear in this page's scene, when the story calls for it. */
export function pageClothing(book: Book, pages: Page[], page: Page): string {
  const flow = bookFlow(book, pages)
  const here = flow && sceneOf(flow, page.index)
  return here?.scene.clothing?.trim() ?? ''
}

/** "the family kitchen at home, evening" for the page's scene, if known. */
export function pageSetting(book: Book, pages: Page[], page: Page): string {
  const flow = bookFlow(book, pages)
  const here = flow && sceneOf(flow, page.index)
  return here ? sceneLabel(here.scene) : ''
}

/**
 * Crop `box` ([ymin, xmin, ymax, xmax], 0–1000 like Gemini's boxes) out of an
 * image, with a little padding so the object isn't clipped.
 */
export async function cropToBlob(source: Blob, box: number[], pad = 0.06): Promise<Blob> {
  const bmp = await createImageBitmap(source)
  const [y0, x0, y1, x1] = box.map((n) => Math.max(0, Math.min(1000, n)) / 1000)
  const padX = (x1 - x0) * pad
  const padY = (y1 - y0) * pad
  const sx = Math.max(0, (x0 - padX) * bmp.width)
  const sy = Math.max(0, (y0 - padY) * bmp.height)
  const ex = Math.min(bmp.width, (x1 + padX) * bmp.width)
  const ey = Math.min(bmp.height, (y1 + padY) * bmp.height)
  const w = Math.max(8, Math.round(ex - sx))
  const h = Math.max(8, Math.round(ey - sy))
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  c.getContext('2d')!.drawImage(bmp, sx, sy, ex - sx, ey - sy, 0, 0, w, h)
  bmp.close?.()
  const out = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'))
  if (!out) throw new Error('Could not crop the picture')
  return out
}

/**
 * Scan the story (and cover) for recurring objects and fold the result into
 * the registry. New objects that the scan located on the cover get their
 * reference picture cropped from it automatically. Returns how many objects
 * were newly suggested.
 */
export async function scanStoryObjects(bookId: string): Promise<number> {
  const book = await db.books.get(bookId)
  if (!book) return 0
  const pages = (await db.pages.where('bookId').equals(bookId).toArray()).sort(
    (a, b) => a.index - b.index
  )
  if (!pages.length) return 0
  const cover = book.style.characterSheet ? await compactImage(book.style.characterSheet) : undefined
  const { objects: found } = await callObjects<{ objects: DetectedObject[] }>({
    mode: 'detect',
    pages: pages.map((p) => p.text),
    cast: (book.cast ?? []).map((c) => c.name).filter(Boolean),
    cover,
  })

  // Auto-crop cover references before the write, so one save covers it all.
  const crops = new Map<string, Blob>()
  for (const d of found) {
    if (d.onCover && d.box && book.style.characterSheet) {
      try {
        crops.set(d.name, await cropToBlob(book.style.characterSheet, d.box))
      } catch {
        // A bad box just means no automatic reference; the author can pick one.
      }
    }
  }

  let addedCount = 0
  await db.transaction('rw', db.books, async () => {
    const fresh = await db.books.get(bookId)
    if (!fresh) return
    const { objects, added } = mergeScan(
      fresh.objects ?? [],
      found,
      fresh.dismissedObjects ?? [],
      () => crypto.randomUUID()
    )
    for (const { id, detected } of added) {
      const crop = crops.get(detected.name)
      const o = objects.find((x) => x.id === id)
      if (o && crop) {
        o.image = crop
        o.imageSource = 'cover-auto'
      }
    }
    // Existing entries with no picture yet also get one if the cover shows them.
    for (const o of objects) {
      if (o.image) continue
      const d = found.find((f) => f.onCover && crops.has(f.name) && [f.name, ...(f.aliases ?? [])].some((n) => n.toLowerCase() === o.name.toLowerCase()))
      if (d) {
        o.image = crops.get(d.name)
        o.imageSource = 'cover-auto'
      }
    }
    addedCount = added.length
    await db.books.put({
      ...fresh,
      objects,
      objectScan: { signature: currentSignature(fresh, pages), scannedAt: Date.now() },
      updatedAt: Date.now(),
    })
  })
  return addedCount
}

/**
 * Read the whole story's flow (scenes, what each page shows, which objects are
 * physically on it) and save it. An author-edited flow is only replaced when
 * `force` is set (the "Re-read story flow" button).
 */
export async function scanStoryFlow(bookId: string, force = false): Promise<boolean> {
  const book = await db.books.get(bookId)
  if (!book) return false
  if (book.storyFlow?.edited && !force) return false
  const pages = (await db.pages.where('bookId').equals(bookId).toArray()).sort(
    (a, b) => a.index - b.index
  )
  if (!pages.length) return false
  // Names this book already uses for its places (locked looks first, then the
  // last read's settings, which the locked clothes are keyed on), so a re-read
  // keeps them instead of rewording "Lucy's bedroom" into something new.
  const knownPlaces = [
    ...new Set(
      [...(book.places ?? []).map((p) => p.name), ...(book.storyFlow?.scenes ?? []).map((s) => s.setting)]
        .map((n) => n.trim())
        .filter(Boolean)
    ),
  ].slice(0, 30)
  const res = await callObjects<{
    scenes: {
      setting: string
      time: string
      characters: string[]
      clothing?: string
      summary: string
      pages: number[]
    }[]
    pages: { shows: string; objects: string[]; characters?: string[]; state?: string }[]
    characters?: { name: string; description: string }[]
  }>({
    mode: 'flow',
    pages: pages.map((p) => p.text),
    cast: (book.cast ?? []).map((c) => c.name).filter(Boolean),
    objects: (book.objects ?? []).map((o) => o.name).filter(Boolean),
    places: knownPlaces,
  })
  const flow: StoryFlow = {
    signature: currentSignature(book, pages),
    scannedAt: Date.now(),
    scenes: res.scenes.map((sc) => ({
      id: crypto.randomUUID(),
      setting: snapSetting(sc.setting, knownPlaces),
      time: sc.time || undefined,
      characters: sc.characters,
      clothing: sc.clothing || undefined,
      summary: sc.summary || undefined,
      pages: sc.pages,
    })),
    pages: res.pages,
    version: FLOW_VERSION,
  }
  await db.transaction('rw', db.books, async () => {
    const fresh = await db.books.get(bookId)
    if (!fresh) return
    if (fresh.storyFlow?.edited && !force) return
    // Recurring characters nobody has added yet become suggestions in "Your
    // characters", with a description ready for their reference picture.
    const cast = [...(fresh.cast ?? [])]
    const gone = fresh.dismissedCast ?? []
    for (const c of res.characters ?? []) {
      if (cast.some((m) => sameCharacter(m.name, c.name))) continue
      if (gone.some((n) => sameCharacter(n, c.name))) continue
      cast.push({ id: crypto.randomUUID(), name: c.name, description: c.description, suggested: true })
    }
    await db.books.put({ ...fresh, storyFlow: flow, cast, updatedAt: Date.now() })
  })
  return true
}

/** Should this book's story be read (again) automatically? */
export function flowNeedsRead(book: Book): boolean {
  return !book.storyFlow?.edited && (book.storyFlow?.version ?? 1) < FLOW_VERSION
}

/** Objects first (so the flow can say which are on each page), then the flow. */
export async function scanStory(bookId: string, opts: { forceFlow?: boolean } = {}): Promise<number> {
  const added = await scanStoryObjects(bookId)
  await scanStoryFlow(bookId, opts.forceFlow)
  return added
}

export interface CheckIssue {
  object: string
  problem: string
  fix: string
}

/** Known characters (from "Your characters") that this page's text names. */
export function pageCharacters(book: Book, page: Page): string[] {
  const text = `${page.text} ${page.sceneNote ?? ''}`
  return (book.cast ?? [])
    .map((c) => c.name.trim())
    .filter((n) => n && (mentions(text, n) || mentions(text, n.split(/\s+/)[0])))
}

/**
 * Check a page picture: the locked story objects that belong on it, and that
 * the characters the page is about are visible with readable faces.
 */
export async function checkPageObjects(
  book: Book,
  page: Page,
  image: Blob,
  objects: StoryObject[],
  setting = '',
  clothing = '',
  place?: { name: string; layout: string; items?: string[]; image?: Blob },
  outfit?: { text: string; image?: Blob },
  continuity = ''
): Promise<{ check: ObjectCheck; issues: CheckIssue[] }> {
  const characters = pageCharacters(book, page)
  const names = [...characters, ...objects.map((o) => o.name)]
  const [cover, pageImg, objs] = await Promise.all([
    book.style.characterSheet ? compactImage(book.style.characterSheet, 768) : undefined,
    compactImage(image, 1024),
    Promise.all(
      objects.map(async (o) => ({
        name: o.name,
        description: o.description,
        mustNot: o.mustNot ?? [],
        hasImage: Boolean(o.image),
        image: o.image ? await compactImage(o.image, 512) : undefined,
      }))
    ),
  ])
  const res = await callObjects<{ pass: boolean; issues: CheckIssue[] }>({
    mode: 'check',
    pageText: page.text,
    characters,
    setting,
    clothing,
    place: place
      ? {
          name: place.name,
          layout: place.layout,
          items: place.items ?? [],
          image: place.image ? await compactImage(place.image, 768) : undefined,
        }
      : undefined,
    outfit: outfit
      ? { text: outfit.text, image: outfit.image ? await compactImage(outfit.image, 768) : undefined }
      : undefined,
    continuity,
    sceneNote: page.sceneNote ?? '',
    objects: objs,
    cover,
    page: pageImg,
  })
  return {
    issues: res.issues,
    check: {
      status: res.pass ? 'pass' : 'flag',
      issues: res.issues.map((i) => (i.object ? `${i.object}: ${i.problem}` : i.problem)),
      fixes: res.issues.map((i) => i.fix || i.problem).filter(Boolean),
      objects: names,
      checkedAt: Date.now(),
    },
  }
}

/** How many extra tries the automatic fix may make after a flagged check. */
export const AUTO_FIX_TRIES = 2

/**
 * Paint a page, then check it (story objects + visible character faces); if the check flags it and
 * auto-fix is on, paint again with the failed rules stressed (up to
 * AUTO_FIX_TRIES more times). Returns the best picture and its check — the
 * first one that passes, otherwise the last attempt. A check that can't run
 * (offline, no key) never blocks the picture.
 */
export async function paintPageWithChecks(
  bookId: string,
  page: Page,
  opts: { emphasis?: string[]; autoFix?: boolean; onStatus?: (s: string) => void } = {}
): Promise<{ image: Blob; check?: ObjectCheck; paintedWithPrevAt?: number }> {
  const book = await db.books.get(bookId)
  if (!book) throw new Error('Book not found')
  const pages = await db.pages.where('bookId').equals(bookId).toArray()
  const objects = pageObjects(book, pages, page)
  const story = pageStory(book, pages, page)
  const setting = pageSetting(book, pages, page)
  const clothing = pageClothing(book, pages, page)
  const cast = pageCast(book, pages, page)
  // The previous page's picture keeps a scene continuous (same room, light,
  // clothes) — only when it's in the same scene and already painted.
  const prev = story?.previousSameScene ? pages.find((p) => p.index === page.index - 1) : undefined
  const previousImage = prev?.image
  // Remember which version of the previous picture this one followed, so a
  // later repaint of that page can flag this one as possibly out of step.
  const paintedWithPrevAt = previousImage ? (prev?.imageAt ?? prev?.updatedAt) : undefined
  // The place's locked look (reference picture + layout), so a room or
  // playground looks the same every time the book comes back to it.
  const place = placeFor(book, pages, page, Boolean(previousImage))
  // The scene's locked outfits, so clothes don't change between its pages.
  const outfit = outfitFor(book, pages, page, {
    previousIndex: previousImage ? page.index - 1 : undefined,
    placeFromPage: place?.image ? pagePlace(book, pages, page)?.fromPage : undefined,
  })
  const autoFix = opts.autoFix ?? book.autoFixObjects !== false
  let emphasis = opts.emphasis ?? []
  let last: { image: Blob; check?: ObjectCheck; paintedWithPrevAt?: number } | null = null
  const tries = autoFix ? 1 + AUTO_FIX_TRIES : 1

  for (let attempt = 0; attempt < tries; attempt++) {
    if (attempt > 0) opts.onStatus?.(`Fixing the picture (try ${attempt + 1} of ${tries})…`)
    const image = await generatePageImage(book.style, page.text, cast, {
      objects,
      sceneNote: page.sceneNote,
      emphasis,
      story,
      previousImage,
      place,
      outfit,
      coverHasTitle: book.paintedTitle,
    })
    opts.onStatus?.('Checking the picture…')
    try {
      const { check, issues } = await checkPageObjects(
        book,
        page,
        image,
        objects,
        setting,
        clothing,
        place,
        outfit,
        story ? continuityClause(story) : ''
      )
      last = { image, check, paintedWithPrevAt }
      if (check.status === 'pass') return last
      emphasis = issues.map((i) => i.fix || i.problem).filter(Boolean)
    } catch {
      return { image, paintedWithPrevAt }
    }
  }
  return last!
}

/** Run the check on a page's current picture and save the result. */
export async function recheckPage(bookId: string, pageId: string): Promise<ObjectCheck | undefined> {
  const book = await db.books.get(bookId)
  const page = await db.pages.get(pageId)
  if (!book || !page?.image) return undefined
  const pages = await db.pages.where('bookId').equals(bookId).toArray()
  const objects = pageObjects(book, pages, page)
  const { check } = await checkPageObjects(
    book,
    page,
    page.image,
    objects,
    pageSetting(book, pages, page),
    pageClothing(book, pages, page),
    placeFor(book, pages, page, false),
    outfitFor(book, pages, page),
    pageContinuity(book, pages, page)
  )
  await patchPage(pageId, { objectCheck: check })
  return check
}

/** Pages whose (AI) picture shows this story object — the ones a fix would edit. */
export function pagesWithObject(book: Book, pages: Page[], objectId: string): Page[] {
  return [...pages]
    .sort((a, b) => a.index - b.index)
    .filter(
      (p) =>
        p.image &&
        p.imageSource !== 'upload' &&
        pageObjects(book, pages, p).some((o) => o.id === objectId)
    )
}

/**
 * Fix one thing about a story object on every page that shows it ("the
 * stairs lead straight into the slide — no fence at the top"): each picture
 * is edited, not repainted, so everything else stays; every page keeps an
 * Undo. With `remember`, the fix is added to the object's locked
 * description so future pages come out right.
 */
export async function fixObjectOnAllPages(
  bookId: string,
  objectId: string,
  fix: string,
  opts: { remember?: boolean; onProgress?: (done: number, total: number) => void } = {}
): Promise<{ fixed: number; failed: number }> {
  const text = fix.trim().replace(/[.!?]*$/, '.')
  let book = await db.books.get(bookId)
  const object = book?.objects?.find((o) => o.id === objectId)
  if (!book || !object || !text) return { fixed: 0, failed: 0 }
  if (opts.remember && !object.description.includes(text)) {
    await patchStoryObject(bookId, objectId, {
      description: `${object.description.trim()} ${text}`.trim(),
      suggested: false,
    })
    book = (await db.books.get(bookId)) ?? book
  }
  const pages = await db.pages.where('bookId').equals(bookId).toArray()
  const targets = pagesWithObject(book, pages, objectId)
  const flow = bookFlow(book, pages)
  const newAt = new Map<number, number>()
  let fixed = 0
  let failed = 0
  for (const [i, p] of targets.entries()) {
    opts.onProgress?.(i, targets.length)
    try {
      const blob = await refineImage(
        book.style,
        p.image!,
        `Fix only this and keep everything else exactly the same: ${text}`,
        pageObjects(book, pages, p)
      )
      await setPageImageWithHistory(p.id, blob, 'ai', undefined, p.paintedWithPrevAt)
      const saved = await db.pages.get(p.id)
      if (saved?.imageAt) newAt.set(p.index, saved.imageAt)
      fixed++
    } catch {
      failed++
    }
  }
  opts.onProgress?.(targets.length, targets.length)
  // Places whose look came from a page that just got fixed follow the fix.
  for (const p of targets) {
    if (newAt.has(p.index)) await adoptPlaceReference(bookId, p.id)
  }
  // Pages fixed together still match each other: don't warn that the page
  // before changed when it got the very same fix.
  for (const p of targets) {
    const prevAt = newAt.get(p.index - 1)
    if (!prevAt || !newAt.has(p.index) || !flow) continue
    const a = sceneOf(flow, p.index - 1)
    const b = sceneOf(flow, p.index)
    if (a && b && a.scene.id === b.scene.id) await patchPage(p.id, { paintedWithPrevAt: prevAt })
  }
  return { fixed, failed }
}

// ---- Lettered cover title ----------------------------------------------------

export interface TitleCheck {
  ok: boolean
  /** What the title actually says in the picture. */
  read: string
  issues: string[]
  /** What to stress on a repaint. */
  fixes: string[]
}

const titleLetters = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc`]/g, "'")
    .replace(/[^a-z0-9']/g, '')

/** How far (as a fraction of the printed front cover) text must stay from every edge. */
const TITLE_MARGIN = 0.07

/**
 * Read a lettered cover's title back and check it: spelled exactly like the
 * book's title, nothing else written, and far enough from every edge once the
 * picture is fitted to the printed cover (wide pictures lose their sides on a
 * tall book, so the margin is measured on the part that actually prints).
 */
export async function checkCoverTitle(image: Blob, title: string, trimSize: TrimId): Promise<TitleCheck> {
  const res = await callObjects<{ text: string; box: number[] | null; otherText: string[] }>({
    mode: 'title',
    image: await compactImage(image, 1024),
  })
  const issues: string[] = []
  const fixes: string[] = []
  const want = title.trim()
  if (!res.text) {
    issues.push('No title lettering was found on the cover.')
    fixes.push(`Letter the title "${want}" clearly in the upper part of the cover.`)
  } else if (titleLetters(res.text) !== titleLetters(want)) {
    issues.push(`The title reads "${res.text}" instead of "${want}".`)
    fixes.push(`Spell the title EXACTLY "${want}" \u2014 check every letter and the apostrophes.`)
  }
  if (res.otherText?.length) {
    issues.push(`There are other words on the cover: ${res.otherText.join(', ')}.`)
    fixes.push('Letter only the title \u2014 no author name, tagline, signs or other words anywhere.')
  }
  if (res.box) {
    const bmp = await createImageBitmap(image)
    const imgAspect = bmp.width / bmp.height
    bmp.close?.()
    const trim = TRIM_SIZES[trimSize]
    const panelAspect = (trim.w + BLEED_IN) / (trim.h + BLEED_IN * 2)
    // The part of the picture that prints after it's fitted to the cover.
    const vx = imgAspect > panelAspect ? panelAspect / imgAspect : 1
    const vy = imgAspect > panelAspect ? 1 : imgAspect / panelAspect
    const [y0, x0, y1, x1] = res.box.map((n) => Math.max(0, Math.min(1000, n)) / 1000)
    const left = (x0 - (1 - vx) / 2) / vx
    const right = ((1 + vx) / 2 - x1) / vx
    const top = (y0 - (1 - vy) / 2) / vy
    const bottom = ((1 + vy) / 2 - y1) / vy
    if (Math.min(left, right, top, bottom) < TITLE_MARGIN) {
      issues.push('The title is too close to the edge of the cover and could be cut off or rejected by KDP.')
      fixes.push(
        'Make the title a little smaller and keep it well inside the cover \u2014 at least a tenth of the ' +
          'width away from the left and right sides and from the top.'
      )
    }
  }
  return { ok: issues.length === 0, read: res.text, issues, fixes }
}

/**
 * Paint a cover with the title lettered in, then read it back; if it's
 * misspelled, has extra words or sits too close to an edge, repaint with that
 * stressed (up to 2 more times). Returns the first good one, else the last.
 */
export async function paintLetteredCover(
  book: Book,
  style: Book['style'],
  onStatus?: (s: string) => void
): Promise<{ image: Blob; titleCheck?: TitleCheck }> {
  let emphasis: string[] = []
  let last: { image: Blob; titleCheck?: TitleCheck } | null = null
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) onStatus?.(`Fixing the title (try ${attempt + 1} of 3)…`)
    const image = await generateReferenceSheet(style, { title: book.title, paintTitle: true, emphasis })
    onStatus?.('Checking the title…')
    try {
      const titleCheck = await checkCoverTitle(image, book.title, book.trimSize)
      last = { image, titleCheck }
      if (titleCheck.ok) return last
      emphasis = titleCheck.fixes
    } catch {
      return { image }
    }
  }
  return last!
}

export { ObjectsError }
