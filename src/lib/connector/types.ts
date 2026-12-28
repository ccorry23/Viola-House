/**
 * Shapes shared by the Claude connector (server) and Viola's inbox pull
 * (browser). Claude writes books into an online inbox; Viola on the author's
 * computer picks them up, adds them to the library and acknowledges them.
 */

import type { TrimId } from '@/lib/kdp/constants'

export const TRIM_IDS: TrimId[] = ['8.5x8.5', '8x10', '7x10']

/** The book fields Claude can fill in (text; pictures come separately via add_picture). */
export interface BookFields {
  title?: string
  author?: string
  trim_size?: TrimId
  /** Each page's story text, in order. */
  pages?: string[]
  /** Art style for the whole book ("soft watercolor, warm light…"). */
  art_style?: string
  /** Colour palette hint. */
  palette?: string
  /** Who appears on the front cover and how they look. */
  cover_characters?: string
  /** Recurring characters, each with how they look. */
  characters?: { name: string; description?: string }[]
  /** Back-cover description. */
  back_cover_blurb?: string
  /** Amazon listing details. */
  amazon?: {
    description?: string
    subtitle?: string
    /** Up to 7 KDP keyword boxes, 50 characters each. */
    keywords?: string[]
  }
}

/** A new book waiting in the inbox. */
export interface IncomingBook extends BookFields {
  id: string
  title: string
  pages: string[]
  createdAt: number
  updatedAt: number
}

/** Changes to a book that's already in Viola, applied on the next pickup. */
export interface BookUpdate extends BookFields {
  id: string
  updatedAt: number
}

/** What Viola reports about each library book, so Claude can see the library. */
export interface LibraryEntry {
  id: string
  title: string
  author?: string
  status: string
  pageCount: number
  pagesWithPictures: number
  hasCover: boolean
  hasBlurb: boolean
  keywordCount: number
  pages: string[]
  updatedAt: number
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined)

/**
 * Clean up fields from Claude: trims, length limits, drops anything unknown.
 * Only the keys that were given come back, so an update changes just those.
 */
export function cleanFields(input: unknown): BookFields {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const out: BookFields = {}
  const set = <K extends keyof BookFields>(k: K, v: BookFields[K] | undefined) => {
    if (v !== undefined) out[k] = v
  }
  set('title', str(o.title, 200))
  set('author', str(o.author, 120))
  if (typeof o.trim_size === 'string' && (TRIM_IDS as string[]).includes(o.trim_size)) {
    out.trim_size = o.trim_size as TrimId
  }
  if (Array.isArray(o.pages)) {
    out.pages = o.pages
      .map((p) => (typeof p === 'string' ? p.replace(/\s*\n\s*\n\s*/g, ' ').trim().slice(0, 2000) : ''))
      .filter(Boolean)
      .slice(0, 200)
  }
  set('art_style', str(o.art_style, 600))
  set('palette', str(o.palette, 300))
  set('cover_characters', str(o.cover_characters, 1200))
  if (Array.isArray(o.characters)) {
    out.characters = o.characters
      .map((c) => {
        const x = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>
        const name = str(x.name, 80)
        return name ? { name, description: str(x.description, 600) || undefined } : null
      })
      .filter((c): c is NonNullable<typeof c> => c !== null)
      .slice(0, 12)
  }
  set('back_cover_blurb', str(o.back_cover_blurb, 4000))
  if (o.amazon && typeof o.amazon === 'object') {
    const a = o.amazon as Record<string, unknown>
    const amazon: NonNullable<BookFields['amazon']> = {}
    const d = str(a.description, 4000)
    if (d !== undefined) amazon.description = d
    const s = str(a.subtitle, 200)
    if (s !== undefined) amazon.subtitle = s
    if (Array.isArray(a.keywords)) {
      amazon.keywords = a.keywords
        .map((k) => (typeof k === 'string' ? k.trim().slice(0, 50) : ''))
        .filter(Boolean)
        .slice(0, 7)
    }
    out.amazon = amazon
  }
  return out
}

/** Merge newer fields over older ones (the amazon block merges key by key). */
export function mergeFields<T extends BookFields>(base: T, next: BookFields): T {
  const merged = { ...base, ...next } as T
  if (base.amazon || next.amazon) merged.amazon = { ...base.amazon, ...next.amazon }
  return merged
}

/** Where a sent picture goes: a page (1 = first story page), the front cover or the back cover. */
export type PictureTarget = number | 'cover' | 'back_cover'

/** A picture waiting in the inbox (its bytes are stored separately). */
export interface IncomingPicture {
  id: string
  bookId: string
  target: PictureTarget
  /** MIME type, e.g. image/png. */
  type: string
  size: number
  addedAt: number
}

/** "5", 5, "page 5", "cover", "front cover", "back cover" → a target (or null). */
export function parseTarget(v: unknown): PictureTarget | null {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 1 ? v : null
  if (typeof v !== 'string') return null
  const s = v.trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (s === 'cover' || s === 'front_cover' || s === 'front') return 'cover'
  if (s === 'back_cover' || s === 'back') return 'back_cover'
  const m = s.match(/^(?:page_?)?(\d{1,3})$/)
  return m && Number(m[1]) >= 1 ? Number(m[1]) : null
}

export function targetLabel(t: PictureTarget): string {
  return t === 'cover' ? 'the front cover' : t === 'back_cover' ? 'the back cover' : `page ${t}`
}
