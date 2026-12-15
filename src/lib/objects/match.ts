/**
 * Story-object helpers shared by the client and the API routes: which objects
 * a page uses, the wording injected into image prompts, and merging a fresh
 * scan into the author's registry. Pure functions — no browser APIs.
 */

import type { StoryObject } from '@/lib/types'

/** At most this many object reference pictures go with one page request. */
export const MAX_OBJECT_REFS = 4

/**
 * Rules that apply to every story object on every page, with no setup. They
 * are what stop "a tall enclosed spiral tube slide" turning into a short open
 * slide two pages later.
 */
export const OBJECT_BASELINE_RULES =
  'Story objects keep ONE design for the whole book: the same shape, proportions, colours, material ' +
  'and surface texture on every page, and the same SIZE next to the characters (a slide twice as tall ' +
  'as Max stays twice as tall as Max). Things that don\u2019t move (furniture, play equipment, ' +
  'buildings) stay in the same place within their setting. Enclosed stays enclosed, open stays open, ' +
  'tall stays tall, winding stays winding. Characters relate to an object the same way the cover and ' +
  'the story establish (inside it, on top of it, beside it) unless this page\u2019s text clearly ' +
  'says otherwise.'

/** Every page also gets this, so cover objects stay put even before a scan. */
export const COVER_OBJECT_RULE =
  'Any object, building or place that also appears on the cover must look the same as on the cover.'

const clean = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** Loose singular form so "slides" matches "slide" and "boxes" matches "box". */
function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y'
  if (word.length > 4 && /(ches|shes|xes|sses)$/.test(word)) return word.slice(0, -2)
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1)
  return word
}

const stemPhrase = (s: string) => clean(s).split(' ').filter(Boolean).map(stem).join(' ')

/** Does `text` mention this name or alias (whole words, plural-tolerant)? */
export function mentions(text: string, term: string): boolean {
  const t = stemPhrase(term)
  if (!t) return false
  return ` ${stemPhrase(text)} `.includes(` ${t} `)
}

/** A short fingerprint of the page texts + cover, to know when to re-scan. */
export function scanSignature(pageTexts: string[], coverBytes = 0): string {
  const s = pageTexts.map(clean).join('␞') + `|cover:${coverBytes}`
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0
  return `${pageTexts.length}:${s.length}:${h.toString(36)}`
}

/**
 * The registry objects that belong on one page: any whose name or alias the
 * page text (or the author's scene note) mentions, plus any the last scan
 * placed on this page — but only if that scan matches the current pages
 * (`scanValid`), since page numbers shift when the story is re-split.
 */
export function objectsForPage(
  objects: StoryObject[] | undefined,
  page: { index: number; text: string; sceneNote?: string },
  scanValid: boolean
): StoryObject[] {
  const text = `${page.text} ${page.sceneNote ?? ''}`
  return (objects ?? []).filter((o) => {
    if (!o.name.trim()) return false
    if (scanValid && o.pages?.includes(page.index)) return true
    return [o.name, ...(o.aliases ?? [])].some((term) => mentions(text, term))
  })
}

/** What the image route needs to know about one object on a page. */
export interface ObjectPromptInput {
  name: string
  description: string
  mustNot?: string[]
  /** True when its reference picture is among the request's images. */
  hasImage: boolean
}

/**
 * The paragraph injected into a page prompt for its story objects. `firstRef`
 * is the 1-based position of the first object reference picture in the
 * request, so the model can tie each picture to its object.
 */
export function objectClause(objects: ObjectPromptInput[], firstRef: number): string {
  if (!objects.length) return ''
  let ref = firstRef
  const lines = objects.map((o) => {
    const bits = [`• ${o.name.trim()}: ${o.description.trim() || 'keep it exactly as established on the cover and earlier pages'}.`]
    if (o.hasImage) bits.push(`Its reference picture is image ${ref++}; draw it to match that picture exactly.`)
    const rules = (o.mustNot ?? []).map((r) => r.trim()).filter(Boolean)
    if (rules.length) bits.push(`Must NOT: ${rules.join('; ')}.`)
    return bits.join(' ')
  })
  return [
    'LOCKED STORY OBJECTS on this page — draw each exactly as described, no redesigns:',
    ...lines,
    OBJECT_BASELINE_RULES,
  ].join(' ')
}

/** One object as returned by the scan. */
export interface DetectedObject {
  name: string
  aliases?: string[]
  kind?: StoryObject['kind']
  description: string
  mustNot?: string[]
  pages?: number[]
  onCover?: boolean
  /** Bounding box on the cover, [ymin, xmin, ymax, xmax] scaled 0–1000. */
  box?: number[]
}

const sameThing = (a: StoryObject, d: DetectedObject) => {
  const ours = [a.name, ...(a.aliases ?? [])].map(stemPhrase)
  const theirs = [d.name, ...(d.aliases ?? [])].map(stemPhrase)
  return ours.some((x) => x && theirs.includes(x))
}

/**
 * Fold a fresh scan into the registry without undoing the author's work:
 * reviewed entries keep their text and rules (only their page list and any
 * new aliases are refreshed), still-suggested entries are refreshed, new finds
 * are added as suggestions, and objects the author deleted stay deleted.
 * Returns the merged list plus the detections that are new (for auto-crop).
 */
export function mergeScan(
  current: StoryObject[],
  found: DetectedObject[],
  dismissed: string[],
  newId: () => string
): { objects: StoryObject[]; added: { id: string; detected: DetectedObject }[] } {
  const gone = new Set(dismissed.map(stemPhrase))
  const objects = current.map((o) => ({ ...o, pages: [] as number[] }))
  const added: { id: string; detected: DetectedObject }[] = []
  for (const d of found) {
    if (!d?.name?.trim()) continue
    const hit = objects.find((o) => sameThing(o, d))
    if (hit) {
      hit.pages = [...new Set([...(hit.pages ?? []), ...(d.pages ?? [])])].sort((a, b) => a - b)
      const aliases = new Set(
        [...(hit.aliases ?? []), d.name, ...(d.aliases ?? [])].map((a) => a.trim()).filter(Boolean)
      )
      aliases.delete(hit.name)
      hit.aliases = [...aliases]
      if (hit.suggested) {
        hit.description = d.description || hit.description
        hit.mustNot = d.mustNot?.length ? d.mustNot : hit.mustNot
        hit.kind = d.kind ?? hit.kind
      }
      continue
    }
    if (gone.has(stemPhrase(d.name))) continue
    const id = newId()
    objects.push({
      id,
      name: d.name.trim(),
      aliases: (d.aliases ?? []).map((a) => a.trim()).filter(Boolean),
      kind: d.kind,
      description: (d.description ?? '').trim(),
      mustNot: (d.mustNot ?? []).map((r) => r.trim()).filter(Boolean),
      pages: [...new Set(d.pages ?? [])].sort((a, b) => a - b),
      suggested: true,
    })
    added.push({ id, detected: d })
  }
  return { objects, added }
}
