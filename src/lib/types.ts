import type { BindingId, TrimId } from './kdp/constants'
import type { BodyFontId } from './pdf/bodyFonts'

export type BookStatus = 'drafting' | 'illustrating' | 'ready'

/** Where the typed title sits on the front cover. */
export type CoverTitlePosition = 'top' | 'bottom'

export const BOOK_STATUS_LABEL: Record<BookStatus, string> = {
  drafting: 'Drafting',
  illustrating: 'Illustrating',
  ready: 'Ready to Publish',
}

export type ImageStatus = 'none' | 'generating' | 'ready' | 'error'

/**
 * The locked art style for a book. Set once and applied to every page so
 * illustrations don't drift. `characterSheet` is a generated reference image
 * passed back into the model on each page (Gemini's consistency lever).
 */
export interface StyleLock {
  /** e.g. "soft watercolor, warm palette, gentle rounded shapes". */
  descriptor: string
  /** Optional free-text palette hint. */
  palette: string
  /** Once true, the style + character sheet are frozen for the book. */
  locked: boolean
  /** PNG reference sheet (characters/style anchor), stored locally. */
  characterSheet?: Blob
  /** Prior cover versions, most-recent first, kept so a change can be undone. */
  coverHistory?: Blob[]
  /** Short description of recurring characters, fed into every page prompt. */
  characters: string
}

export function emptyStyleLock(): StyleLock {
  return { descriptor: '', palette: '', locked: false, characters: '' }
}

/**
 * A recurring character with its own reference picture. Fed into every page
 * generation alongside the cover so a character that isn't on the cover still
 * stays visually consistent across pages. Images are local-only (never synced),
 * like the cover.
 */
export interface CastMember {
  id: string
  /** Name used in page prompts (e.g. "Bramble the bear"). */
  name: string
  /** Optional extra description to steer generation of this character. */
  description?: string
  /** The character's reference image (drawn, uploaded, or generated). */
  image?: Blob
  imageHistory?: Blob[]
  /** Proposed by the story read (a recurring character) and not yet reviewed. */
  suggested?: boolean
}

/**
 * A recurring prop, place, vehicle or building ("story object") that must look
 * the same on every page — the spiral tube slide, the treehouse, the red
 * wagon. Detected automatically from the manuscript + cover, reviewed by the
 * author, and injected (description + rules + reference picture) into every
 * page prompt that mentions it.
 */
export interface StoryObject {
  id: string
  /** Short name used to match pages ("spiral tube slide"). */
  name: string
  /** Other words the story uses for it ("slide", "the tube"). */
  aliases?: string[]
  kind?: 'prop' | 'place' | 'vehicle' | 'building' | 'other'
  /** Locked visual description: shape, size, proportions, colour, material,
   *  enclosed/open, and how characters use it. */
  description: string
  /** Optional "must not" rules ("child never rides on top of the tube"). */
  mustNot?: string[]
  /** Canonical reference picture (cropped from the cover, a page, or uploaded). */
  image?: Blob
  imageHistory?: Blob[]
  /** Where the reference came from (for the UI). */
  imageSource?: 'cover-auto' | 'crop' | 'upload'
  /** Page numbers (0-based) the last scan found it on — only trusted while the
   *  page texts still match `Book.objectScan.signature`. */
  pages?: number[]
  /** Proposed by the scan and not yet reviewed by the author. */
  suggested?: boolean
}

/** One stretch of the story that happens in one place and time. */
export interface StoryScene {
  id: string
  /** Where it happens, specifically: "the family kitchen at home". */
  setting: string
  /** Time of day / weather if it matters: "evening", "rainy afternoon". */
  time?: string
  /** Who is there. */
  characters?: string[]
  /** What the characters wear in this scene when the story calls for it
   *  ("Max in blue pajamas"); empty = their usual outfit. */
  clothing?: string
  /** One line on what happens in this scene. */
  summary?: string
  /** 0-based page indexes in this scene, in order. */
  pages: number[]
}

/**
 * The story's flow: which scene each page belongs to and what each page's
 * picture should show, read from the WHOLE story in order. Page text alone can
 * be misleading ("Max told Dad about the slide" happens at home, not at the
 * park); the flow carries the setting forward until the story really moves.
 */
export interface StoryFlow {
  /** Page texts + cover the flow was read from (see scanSignature). */
  signature: string
  scannedAt: number
  scenes: StoryScene[]
  /** Per page (by index): what the picture should show, which story objects
   *  are physically in it (by registry name), who is in the picture, and
   *  "state" — how each character must be at that moment (asleep in bed with a
   *  sock on his head), read with the LATER pages in mind so a picture doesn't
   *  contradict the page after it. */
  pages: { shows: string; objects: string[]; characters?: string[]; state?: string }[]
  /** Which version of the story read produced this (see FLOW_VERSION). */
  version?: number
  /** The author adjusted scenes; an automatic re-read won't overwrite it. */
  edited?: boolean
}

/**
 * A place the story happens in (a room, a playground) with a locked look: a
 * reference picture (the first page painted there, or one the author picks)
 * and a written layout — what's where, how big, what colours and textures.
 * Every page set there is painted from it, so the room doesn't rearrange
 * itself between pages, even when the story comes back to it later.
 */
export interface Place {
  id: string
  /** The scene setting it belongs to ("Max's bedroom"); matched loosely. */
  name: string
  /** Locked layout: fixed furniture/features, where each sits, sizes next to
   *  the characters, colours, materials and textures, windows, doors, lights. */
  layout: string
  /** Everything in this place (furniture, props, decor), as a closed list:
   *  pages set here may show only these, unless the page text brings in
   *  something new. */
  items?: string[]
  /** Reference picture of this place. */
  image?: Blob
  /** Page (0-based) the reference picture came from. */
  fromPage?: number
  source?: 'page' | 'upload'
  /** The author edited the layout text; never overwrite it automatically. */
  edited?: boolean
}

/**
 * What everyone wears in one scene, written down from the first page painted
 * in it, so clothes stay identical on every page of the scene. Keyed by the
 * scene's place + first page (scene ids change when the story is re-read).
 */
export interface SceneOutfit {
  /** sceneKey(): "<place key>@<first page>". */
  key: string
  /** Each character's outfit: garments, colours, patterns, shoes, accessories. */
  outfits: string
  /** Page (0-based) it was written from; its picture is the reference. */
  fromPage: number
  image?: Blob
  /** The author edited the text; never overwrite it automatically. */
  edited?: boolean
}

/** Result of the after-generation consistency check for one page image. */
export interface ObjectCheck {
  status: 'pass' | 'flag'
  /** Plain-language problems, e.g. "Slide: open slide, should be an enclosed tube". */
  issues: string[]
  /** What each problem needs instead ("Draw the slide as a twisting spiral
   *  chute"), used to repaint or edit with the fix. */
  fixes?: string[]
  /** Which objects were checked (names). */
  objects: string[]
  checkedAt: number
}

/** Amazon listing copy from the Publish tab's listing helper. Each part is
 *  saved when generated and can be edited or regenerated. */
export interface ListingKeyword {
  keyword: string
  why: string
  /** A box filled by the keyword-variant assistant (title spelling variants). */
  variant?: boolean
  /** Variant words the assistant tucked onto the end of this box's spare room. */
  variantSuffix?: string
}

export interface ListingCopy {
  description?: string
  subtitles?: string[]
  /** The KDP backend keyword boxes, in order (KDP allows 7, 50 chars each). */
  keywords?: ListingKeyword[]
  /** The subtitle the author is actually using — feeds keyword variants. */
  subtitle?: string
  /** Variant phrases the author ticked, so their choices are kept. */
  acceptedVariants?: string[]
}

export interface Book {
  id: string
  title: string
  /** Author name, shown on the cover and interior title page. */
  author?: string
  /**
   * Back-cover description / blurb. Printed on the book's back cover, and a
   * handy place to keep the Amazon description so it isn't re-generated each
   * time. Optional; the back cover stays plain when empty.
   */
  blurb?: string
  /** Amazon listing copy saved from the listing helper (editable). */
  listing?: ListingCopy
  /**
   * Optional illustration for the back cover (picked from the book's art or
   * uploaded). Printed above the blurb. Local-only Blob, like the cover art.
   */
  backCoverImage?: Blob
  /**
   * Whether to print the title on the cover. Off is useful when the cover art
   * already includes the title. Defaults to on (undefined).
   */
  /** The AI letters the title into the cover art (fun, bubbly lettering),
   *  checked for spelling and safe placement; the typed title is then off. */
  paintedTitle?: boolean
  showCoverTitle?: boolean
  /**
   * Where the typed title (and byline) sits on the front cover. Books saved
   * before this setting existed have none, which means the bottom, as before.
   */
  coverTitlePosition?: CoverTitlePosition
  /**
   * Whether to print the author byline on the cover. Off is useful when the
   * art already has it. Defaults to on (undefined).
   */
  showCoverAuthor?: boolean
  status: BookStatus
  trimSize: TrimId
  /** Print binding. Undefined = paperback. Hardcover needs 75+ pages and a
   *  KDP hardcover trim size (see `hardcoverBlockers`). */
  binding?: BindingId
  /** Hardcover spine width (inches) pasted from KDP's cover calculator. When
   *  unset we use an estimate from the page count. */
  hardcoverSpineIn?: number
  /**
   * The story-text (body) font for the print PDF, chosen from the curated set
   * in `pdf/bodyFonts.ts`. Undefined means the default (Nunito); the display
   * font for titles is always Fraunces and isn't affected by this.
   */
  bodyFont?: BodyFontId
  /** Full manuscript text (the writing surface's source of truth). */
  manuscriptText: string
  /**
   * Page breaks as sorted character offsets into `manuscriptText`. Each break
   * ends a page; the text between consecutive breaks is one page's text.
   */
  pageBreaks: number[]
  breaksLocked: boolean
  style: StyleLock
  /** Recurring characters with reference images, matched on every page. */
  cast?: CastMember[]
  /** Recurring props/places kept consistent across pages (story object registry). */
  objects?: StoryObject[]
  /** When the registry was last auto-scanned, and for which page texts/cover. */
  objectScan?: { signature: string; scannedAt: number }
  /** Where and when each page happens, read from the whole story. */
  storyFlow?: StoryFlow
  /** Locked look of each place in the story (reference picture + layout). */
  places?: Place[]
  /** Locked outfits per scene (written down from the scene's first picture). */
  sceneOutfits?: SceneOutfit[]
  /** Names of suggested characters the author removed, so they don't come back. */
  dismissedCast?: string[]
  /** Names of suggested objects the author deleted, so a re-scan won't re-add them. */
  dismissedObjects?: string[]
  /** Auto-regenerate (up to 2 times) when the object check flags a page.
   *  Undefined = on. */
  autoFixObjects?: boolean
  /** Snapshot of the last published version (null until first publish). */
  published: PublishedSnapshot | null
  createdAt: number
  updatedAt: number
}

/** A concrete page produced after page breaks are locked. */
export interface Page {
  id: string
  bookId: string
  index: number
  text: string
  image?: Blob
  /** Prior image versions, most-recent first, kept so a change can be undone. */
  imageHistory?: Blob[]
  imageStatus: ImageStatus
  /** Whether the current image was AI-generated or uploaded by a human. */
  imageSource?: 'ai' | 'upload'
  promptUsed?: string
  /** Optional scene composition notes added to this page's prompt. */
  sceneNote?: string
  /** Story-object consistency check for the current image (AI images only). */
  objectCheck?: ObjectCheck
  /** When the current image was set (for continuity warnings). */
  imageAt?: number
  /** `imageAt` of the previous page's picture this one was painted from (when
   *  it was used as a same-scene reference). If that page changes later, this
   *  page may no longer match it. */
  paintedWithPrevAt?: number
  updatedAt: number
}

/** Immutable record of what was published, preserved across later edits. */
export interface PublishedSnapshot {
  label: string
  manuscriptText: string
  pageBreaks: number[]
  pageTexts: string[]
  publishedAt: number
}

export function newBook(title: string, trimSize: TrimId): Book {
  const now = Date.now()
  return {
    id: crypto.randomUUID(),
    title: title.trim() || 'Untitled Book',
    status: 'drafting',
    trimSize,
    manuscriptText: '',
    pageBreaks: [],
    breaksLocked: false,
    style: { descriptor: '', palette: '', locked: false, characters: '' },
    published: null,
    createdAt: now,
    updatedAt: now,
  }
}
