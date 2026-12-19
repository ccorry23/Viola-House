/**
 * Story flow helpers (pure, shared by client and server): which scene a page
 * is in, the "story so far" paragraph injected into its prompt, and which
 * story objects are physically on it. The flow comes from one read of the
 * whole story, so a page whose text alone is ambiguous still knows it's at
 * home, not back at the park.
 */

import type { CastMember, StoryFlow, StoryObject, StoryScene } from '@/lib/types'
import { mentions, objectsForPage } from './match'

/** Bump when the story read starts returning new fields, so existing books
 *  are read again once (v2: per-page characters, scene clothing, suggested
 *  recurring characters; v3: per-page character state read with look-ahead;
 *  v4: re-read once more with setting names kept to the book's places). */
export const FLOW_VERSION = 4

/** Can this flow be used for these pages? It must cover exactly these pages,
 *  and either match the current text or have been hand-edited by the author
 *  (their scene choices still apply after small text edits). */
export function flowUsable(flow: StoryFlow | undefined, pageCount: number, signature: string): flow is StoryFlow {
  if (!flow || flow.pages.length !== pageCount) return false
  return flow.signature === signature || Boolean(flow.edited)
}

export function sceneOf(flow: StoryFlow, pageIndex: number): { scene: StoryScene; number: number } | null {
  const i = flow.scenes.findIndex((s) => s.pages.includes(pageIndex))
  return i < 0 ? null : { scene: flow.scenes[i], number: i + 1 }
}

const range = (pages: number[]) => {
  const a = Math.min(...pages) + 1
  const b = Math.max(...pages) + 1
  return a === b ? `page ${a}` : `pages ${a}–${b}`
}

export function sceneLabel(scene: StoryScene): string {
  return [scene.setting, scene.time].map((x) => x?.trim()).filter(Boolean).join(', ')
}

/** Everything a page prompt needs to know about where this page sits in the story. */
export interface StoryContext {
  sceneNumber: number
  sceneCount: number
  pagesLabel: string
  setting: string
  time?: string
  characters: string[]
  /** Who is in THIS page's picture, when known. */
  pageCharacters: string[]
  /** What characters wear in this scene, when the story calls for it. */
  clothing?: string
  shows?: string
  /** How each character must be at this moment (awake/asleep, where, what's on them). */
  state?: string
  previousShows?: string
  /** True when the previous page is in the same scene (its picture can be sent). */
  previousSameScene: boolean
  /** The next pages of THIS scene, in order (up to LOOK_AHEAD_PAGES; it stops
   *  where the scene changes): what each shows, the state it needs, and its
   *  text — this picture must lead into them, not contradict them. */
  ahead?: { page: number; shows?: string; state?: string; text?: string }[]
  /** Other places in the book this page must NOT drift to. */
  elsewhere: string[]
}

/** How many following pages of the same scene a picture is matched against. */
export const LOOK_AHEAD_PAGES = 3

export function storyContext(
  flow: StoryFlow,
  pageIndex: number,
  /** Page texts by index, so the next pages' own words can be included. */
  texts?: string[]
): StoryContext | null {
  const here = sceneOf(flow, pageIndex)
  if (!here) return null
  const prev = pageIndex > 0 ? sceneOf(flow, pageIndex - 1) : null
  // The following pages, read together, but only while the story stays in
  // this scene: once it moves somewhere else, later pages don't apply here.
  const ahead: NonNullable<StoryContext['ahead']> = []
  for (let i = pageIndex + 1; i < flow.pages.length && ahead.length < LOOK_AHEAD_PAGES; i++) {
    if (sceneOf(flow, i)?.scene.id !== here.scene.id) break
    const p = flow.pages[i]
    const item = {
      page: i + 1,
      shows: p?.shows?.trim() || undefined,
      state: p?.state?.trim() || undefined,
      text: texts?.[i]?.trim().slice(0, 500) || undefined,
    }
    if (item.shows || item.state || item.text) ahead.push(item)
  }
  const elsewhere = [
    ...new Set(
      flow.scenes
        .filter((s) => s.id !== here.scene.id && s.setting.trim() && s.setting.trim() !== here.scene.setting.trim())
        .map((s) => s.setting.trim())
    ),
  ]
  return {
    sceneNumber: here.number,
    sceneCount: flow.scenes.length,
    pagesLabel: range(here.scene.pages),
    setting: here.scene.setting.trim(),
    time: here.scene.time?.trim() || undefined,
    characters: (here.scene.characters ?? []).map((c) => c.trim()).filter(Boolean),
    pageCharacters: (flow.pages[pageIndex]?.characters ?? []).map((c) => c.trim()).filter(Boolean),
    clothing: here.scene.clothing?.trim() || undefined,
    shows: flow.pages[pageIndex]?.shows?.trim() || undefined,
    state: flow.pages[pageIndex]?.state?.trim() || undefined,
    previousShows: prev ? flow.pages[pageIndex - 1]?.shows?.trim() || undefined : undefined,
    previousSameScene: Boolean(prev && prev.scene.id === here.scene.id),
    ahead: ahead.length ? ahead : undefined,
    elsewhere,
  }
}

/**
 * What must be true in this picture so it agrees with the pages around it —
 * shared by the painter and the after-painting check. Empty when there's
 * nothing to say.
 */
export function continuityClause(ctx: Pick<StoryContext, 'state' | 'ahead'>): string {
  const bare = (s: string) => s.trim().replace(/[\s.;,]+$/, '')
  const bits: string[] = []
  if (ctx.state) bits.push(`At this moment: ${bare(ctx.state)}.`)
  if (ctx.ahead?.length) {
    const pages = ctx.ahead.map((n) => {
      const what = [
        n.text ? `text "${n.text.trim()}"` : '',
        n.shows ? `picture: ${bare(n.shows)}` : '',
        n.state ? `state: ${bare(n.state)}` : '',
      ].filter(Boolean)
      return `page ${n.page} — ${what.join('; ')}.`
    })
    const one = pages.length === 1
    bits.push(
      `${one ? 'The NEXT page continues' : `The next ${pages.length} pages continue`} this same ` +
        `scene, in order: ${pages.join(' ')} Read ${one ? 'it' : 'them'} together as what happens ` +
        `next. This picture must lead into ${one ? 'it' : 'them'} and never contradict ` +
        `${one ? 'it' : 'them'}: a character who is asleep, lying down, hiding, hurt, inside ` +
        'something, or wearing or holding something on a following page should already be that ' +
        'way here, unless THIS page’s text, or a page in between, shows it happening or changing. ' +
        'This only applies to characters who are in THIS picture: never add someone just because they ' +
        'are on a later page. And don’t paint the later moments early: something a later page ' +
        'reveals (what made the noise, a surprise) may be hidden, in shadow or out of view here — ' +
        'it just must not be shown as something different.'
    )
  }
  return bits.join(' ')
}

/**
 * The paragraph injected into the page prompt. `previousImageRef` is the
 * 1-based position of the previous page's picture among the reference images,
 * when it was sent.
 */
export function storyContextClause(ctx: StoryContext, previousImageRef?: number): string {
  const where = [ctx.setting, ctx.time].filter(Boolean).join(', ')
  const bits = [
    `STORY FLOW — this page is in scene ${ctx.sceneNumber} of ${ctx.sceneCount} (${ctx.pagesLabel}): ${where}.`,
    `Paint THIS setting; the page text may not repeat where it is, so keep the setting of this scene.`,
  ]
  if (ctx.pageCharacters.length) bits.push(`In this picture: ${ctx.pageCharacters.join(', ')}.`)
  else if (ctx.characters.length) bits.push(`Characters present in this scene: ${ctx.characters.join(', ')}.`)
  if (ctx.clothing) {
    bits.push(
      `Clothing in this scene: ${ctx.clothing}. Keep everyone\u2019s face, hair and body from their ` +
        'reference, but dress them as this scene says.'
    )
  }
  if (ctx.previousShows) {
    bits.push(
      ctx.previousSameScene
        ? `The previous page showed: ${ctx.previousShows} This page continues that same moment and place.`
        : `The previous page (a different scene) showed: ${ctx.previousShows}`
    )
  }
  if (ctx.shows) bits.push(`This page's picture should show: ${ctx.shows}`)
  const continuity = continuityClause(ctx)
  if (continuity) bits.push(`CONTINUITY — ${continuity}`)
  if (previousImageRef) {
    bits.push(
      `Image ${previousImageRef} is the PREVIOUS page of this same scene: continue from it — the same ` +
        'place, room, lighting, time of day and the same clothes — changing the moment and the ' +
        'characters’ actions, not the setting. Do not copy its exact composition. ' +
        'Do not add any object, furniture, toy or decoration that is not in it unless this page\u2019s ' +
        'text brings it in.'
    )
  }
  if (ctx.elsewhere.length) {
    bits.push(
      `Do NOT show these other places from elsewhere in the book: ${ctx.elsewhere.join('; ')} ` +
        '(a place that is only talked about or remembered stays out of the picture).'
    )
  }
  return bits.join(' ')
}

/**
 * Story objects for a page. With a usable flow, the flow decides what's
 * physically in the picture (so "Max told Dad about the slide" at home does
 * NOT put the slide in the kitchen); the author's scene note can still add an
 * object by naming it. Without a flow, fall back to text matching.
 */
export function objectsForFlowPage(
  objects: StoryObject[] | undefined,
  flow: StoryFlow | null,
  page: { index: number; text: string; sceneNote?: string },
  scanValid: boolean
): StoryObject[] {
  if (!flow) return objectsForPage(objects, page, scanValid)
  const listed = new Set((flow.pages[page.index]?.objects ?? []).map((n) => n.toLowerCase().trim()))
  const note = page.sceneNote ?? ''
  return (objects ?? []).filter((o) => {
    if (!o.name.trim()) return false
    const names = [o.name, ...(o.aliases ?? [])]
    if (names.some((n) => listed.has(n.toLowerCase().trim()))) return true
    return note.trim() !== '' && names.some((n) => mentions(note, n))
  })
}

/** First word of a name, lower-cased: "Bert the bear" → "bert". */
const firstWord = (n: string) => n.trim().split(/\s+/)[0]?.toLowerCase() ?? ''

/** Do two character names refer to the same character? ("Max" ~ "Max the boy") */
export function sameCharacter(a: string, b: string): boolean {
  const x = a.trim().toLowerCase()
  const y = b.trim().toLowerCase()
  return Boolean(x && y) && (x === y || firstWord(x) === firstWord(y))
}

/**
 * The cast references a page should carry. With a flow, only the characters
 * in this page's picture (plus anyone the text or scene note names) — sending
 * every character on every page invites extra people into the picture.
 * Without a flow, everyone (the old behaviour).
 */
export function castForPage(
  cast: CastMember[] | undefined,
  flow: StoryFlow | null,
  page: { index: number; text: string; sceneNote?: string }
): CastMember[] {
  const all = (cast ?? []).filter((c) => c.name.trim())
  const listed = flow?.pages[page.index]?.characters
  if (!flow || !listed) return all
  const text = `${page.text} ${page.sceneNote ?? ''}`
  return all.filter(
    (c) =>
      listed.some((n) => sameCharacter(n, c.name)) ||
      mentions(text, c.name) ||
      mentions(text, c.name.trim().split(/\s+/)[0])
  )
}

/** Loose key for matching a scene's setting to a place ("The kitchen, at home" ~ "kitchen at home"). */
export function placeKey(setting: string): string {
  return setting
    .toLowerCase()
    .replace(/[‘’']/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !['the', 'a', 'an', 'of', 'in', 'at', 'on'].includes(w))
    .join(' ')
}

/** The place a page is set in, by its scene's setting (if both exist). */
export function placeForPage<T extends { name: string }>(
  places: T[] | undefined,
  flow: StoryFlow | null,
  pageIndex: number
): T | undefined {
  const here = flow ? sceneOf(flow, pageIndex) : null
  if (!here?.scene.setting.trim()) return undefined
  const key = placeKey(here.scene.setting)
  return (places ?? []).find((p) => placeKey(p.name) === key)
}

/**
 * The paragraph that locks a place's look. `imageRef` is the 1-based position
 * of its reference picture in the request, when it was sent.
 */
export function placeClause(
  place: { name: string; layout: string; items?: string[] },
  imageRef?: number
): string {
  const bits = [`PLACE — ${place.name.trim()} looks the same every time the book shows it.`]
  if (imageRef) {
    bits.push(
      `Image ${imageRef} shows this same place as already drawn in the book: keep its layout exactly — ` +
        'the same furniture and fixed features in the same positions (which wall, left or right, near ' +
        'or far), the same sizes next to the characters, the same wall, floor and furniture colours and ' +
        'textures, the same windows, doors and lights. The camera angle and the moment may change; the ' +
        'place itself must not.'
    )
  }
  if (place.layout.trim()) bits.push(`Layout to keep: ${place.layout.trim()}`)
  const items = (place.items ?? []).map((i) => i.trim()).filter(Boolean)
  if (items.length || imageRef) {
    bits.push(
      'STRICT: this place contains ONLY ' +
        (items.length ? `these things: ${items.join('; ')}.` : 'what its reference picture shows.') +
        ' Do NOT add any other furniture, toys, decorations, plants, pictures or props \u2014 nothing new ' +
        'appears in this place unless THIS page\u2019s text brings it in (then add only that one thing). ' +
        'Do not remove or swap anything either; if part of the place is out of view, that\u2019s fine.'
    )
  }
  return bits.join(' ')
}

/** Words of a setting that identify the place ("lucy bedroom"). */
const placeWords = (s: string) =>
  new Set(
    placeKey(s)
      .split(' ')
      .filter((w) => w.length > 1 && w !== 'and')
      .map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)) // "lucys" = "lucy"
  )

/**
 * Keep a re-read's setting names stable. The story read can word the same room
 * a little differently each time ("Lucy's bedroom" / "Lucy's cozy bedroom"),
 * which would cut a scene off from its locked look and clothes. If a setting
 * isn't an exact match for a known name but shares most of its words with one,
 * use the known name. Different places ("Mom's bedroom") don't match.
 */
export function snapSetting(setting: string, known: string[]): string {
  const key = placeKey(setting)
  if (!key || known.some((k) => placeKey(k) === key)) return setting
  const words = placeWords(setting)
  let best = ''
  let bestScore = 0
  for (const k of known) {
    const kw = placeWords(k)
    const shared = [...words].filter((w) => kw.has(w)).length
    const score = shared / new Set([...words, ...kw]).size
    if (shared > 0 && score > bestScore) {
      best = k
      bestScore = score
    }
  }
  return bestScore >= 0.5 ? best : setting
}

/** Stable key for a scene's outfits: its place + first page. */
export function sceneKey(scene: { setting: string; pages: number[] }): string {
  return `${placeKey(scene.setting)}@${Math.min(...scene.pages)}`
}

/**
 * Locks clothing for the scene. `imageRef` is the 1-based position of the
 * scene's outfit reference picture in the request, when it was sent.
 */
export function outfitClause(outfits: string, imageRef?: number): string {
  const bits = [
    `CLOTHING IS LOCKED FOR THIS SCENE: ${outfits.trim()}`.replace(/[.\s]*$/, '.'),
    'Every character wears exactly these clothes on this page \u2014 the same garments, colours, ' +
      'patterns, prints, sleeves and lengths, shoes or socks, and accessories (hair clips, glasses, ' +
      'jewellery, hats). Do not add, remove or swap any piece of clothing, and do not change a colour ' +
      'or pattern, unless THIS page\u2019s text says someone gets changed.',
  ]
  if (imageRef) bits.push(`Image ${imageRef} shows them in these clothes earlier in this scene; match it.`)
  return bits.join(' ')
}
