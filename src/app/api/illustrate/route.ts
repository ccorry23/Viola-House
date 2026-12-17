import { NextRequest, NextResponse } from 'next/server'
import {
  getImageProvider,
  MissingKeyError,
  type ReferenceImage,
} from '@/lib/images/provider'
import {
  buildPagePrompt,
  buildReferencePrompt,
  buildRefinePrompt,
  buildCharacterPrompt,
} from '@/lib/images/prompt'
import { normalizeToPng } from '@/lib/images/process'
import type { StoryContext } from '@/lib/objects/flow'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** A recurring character reference sent along with a page. */
interface CastRef {
  name: string
  imageB64: string
  mime?: string
}

/** A story object (prop/place) on this page, with its optional reference. */
interface ObjectRef {
  name: string
  description: string
  mustNot?: string[]
  imageB64?: string
  mime?: string
}

interface Body {
  mode: 'page' | 'reference' | 'refine' | 'character'
  style: { descriptor: string; palette: string; characters: string }
  pageText?: string
  /** Cover reference (base64 PNG, no data: prefix). */
  referenceImageB64?: string
  /** For 'page': recurring-character references matched alongside the cover. */
  cast?: CastRef[]
  /** For 'refine': the current image to edit (base64, no data: prefix). */
  baseImageB64?: string
  /** For 'refine': the change the author asked for. */
  instruction?: string
  /** For 'character': the character being drawn. */
  characterName?: string
  characterDescription?: string
  /** For 'page' / 'refine': locked story objects on this page. */
  objects?: ObjectRef[]
  /** For 'page': the author's scene-composition note. */
  sceneNote?: string
  /** For 'page': fixes to stress after a failed consistency check. */
  emphasis?: string[]
  /** For 'page': where this page sits in the story flow. */
  story?: StoryContext
  /** For 'page': the previous page of the same scene, as a reference. */
  previousPage?: { b64: string; mime?: string }
  /** For 'page': the place it's set in (locked layout + reference picture). */
  place?: { name: string; layout: string; items?: string[]; imageB64?: string; mime?: string }
  /** For 'page': the scene's locked outfits (+ the picture they came from). */
  outfit?: { text: string; imageB64?: string; mime?: string }
  /** For 'reference': letter this title into the cover art. */
  title?: string
  paintTitle?: boolean
  /** For 'refine' of a lettered cover: keep this title exactly. */
  keepTitle?: string
  /** For 'page': the cover has the title lettered in (don't copy it). */
  coverHasTitle?: boolean
}

/** Never send more reference pictures than the model handles well. */
const MAX_REFS = 10

/**
 * Generate one illustration. Stateless by design: the client sends the style +
 * page text (+ optional reference image) and gets back PNG bytes, which it
 * stores locally in IndexedDB. Keeps the offline-first, no-backend model intact.
 */
export async function POST(req: NextRequest) {
  let body: Body
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  }

  if (
    body.mode !== 'page' &&
    body.mode !== 'reference' &&
    body.mode !== 'refine' &&
    body.mode !== 'character'
  ) {
    return NextResponse.json({ error: 'Invalid mode' }, { status: 400 })
  }
  if (body.mode === 'page' && !body.pageText?.trim()) {
    return NextResponse.json({ error: 'pageText required' }, { status: 400 })
  }
  if (body.mode === 'refine' && (!body.baseImageB64 || !body.instruction?.trim())) {
    return NextResponse.json(
      { error: 'baseImageB64 and instruction are required to refine' },
      { status: 400 }
    )
  }
  if (body.mode === 'character' && !body.characterName?.trim()) {
    return NextResponse.json(
      { error: 'characterName is required' },
      { status: 400 }
    )
  }

  // Named character references that came with a page (used in the prompt so the
  // model can tie each image to a name).
  const cast = (body.cast ?? []).filter(
    (c) => c?.name?.trim() && c?.imageB64
  )
  // Story objects: every one gets its locked description; reference pictures
  // only while there is room after the cover and the characters.
  const previousPage =
    body.mode === 'page' && body.previousPage?.b64 && body.story?.previousSameScene
      ? body.previousPage
      : undefined
  const place = body.mode === 'page' && body.place?.name?.trim() ? body.place : undefined
  const placeImage = place?.imageB64 ? { b64: place.imageB64, mime: place.mime } : undefined
  const outfit = body.mode === 'page' && body.outfit?.text?.trim() ? body.outfit : undefined
  const outfitImage = outfit?.imageB64 ? { b64: outfit.imageB64, mime: outfit.mime } : undefined
  let room =
    MAX_REFS -
    (body.mode === 'refine'
      ? 1
      : (body.referenceImageB64 ? 1 : 0) +
        cast.length +
        (previousPage ? 1 : 0) +
        (placeImage ? 1 : 0) +
        (outfitImage ? 1 : 0))
  const objects = (body.objects ?? [])
    .filter((o) => o?.name?.trim())
    .slice(0, 8)
    .map((o) => {
      const withImage = Boolean(o.imageB64) && room > 0
      if (withImage) room--
      return { ...o, withImage }
    })
  const objectInputs = objects.map((o) => ({
    name: o.name,
    description: o.description ?? '',
    mustNot: o.mustNot,
    hasImage: o.withImage,
  }))

  const prompt =
    body.mode === 'reference'
      ? buildReferencePrompt(body.style, {
          title: typeof body.title === 'string' ? body.title.slice(0, 120) : undefined,
          paintTitle: body.paintTitle === true,
          emphasis: body.emphasis,
        })
      : body.mode === 'refine'
        ? buildRefinePrompt(
            body.style,
            body.instruction!,
            objectInputs,
            typeof body.keepTitle === 'string' ? body.keepTitle.slice(0, 120) : undefined
          )
        : body.mode === 'character'
          ? buildCharacterPrompt(
              body.style,
              body.characterName!,
              body.characterDescription ?? ''
            )
          : buildPagePrompt(body.style, body.pageText!, cast.map((c) => c.name), {
              objects: objectInputs,
              sceneNote: body.sceneNote,
              emphasis: body.emphasis,
              hasCover: Boolean(body.referenceImageB64),
              story: body.story,
              hasPreviousPage: Boolean(previousPage),
              place: place
                ? {
                    name: place.name,
                    layout: place.layout ?? '',
                    items: Array.isArray(place.items)
                      ? place.items.filter((i) => typeof i === 'string').slice(0, 25)
                      : [],
                  }
                : undefined,
              hasPlaceImage: Boolean(placeImage),
              outfits: outfit?.text.slice(0, 1200),
              hasOutfitImage: Boolean(outfitImage),
              coverHasTitle: body.coverHasTitle === true,
            })

  // Assemble the reference images per mode. The cover always goes first so the
  // prompt's "FIRST image is the cover" instruction holds.
  const referenceImages: ReferenceImage[] = []
  // Story-object pictures come last, in the same order the prompt numbers them.
  const objectImages = objects
    .filter((o) => o.withImage)
    .map((o) => ({ b64: o.imageB64!, mime: o.mime }))
  if (body.mode === 'page') {
    if (body.referenceImageB64) referenceImages.push({ b64: body.referenceImageB64 })
    for (const c of cast) referenceImages.push({ b64: c.imageB64, mime: c.mime })
    if (previousPage) referenceImages.push({ b64: previousPage.b64, mime: previousPage.mime })
    if (placeImage) referenceImages.push(placeImage)
    if (outfitImage) referenceImages.push(outfitImage)
    referenceImages.push(...objectImages)
  } else if (body.mode === 'refine') {
    if (body.baseImageB64) referenceImages.push({ b64: body.baseImageB64 })
    referenceImages.push(...objectImages)
  } else if (body.mode === 'character') {
    if (body.referenceImageB64) referenceImages.push({ b64: body.referenceImageB64 })
  }

  try {
    const provider = await getImageProvider()
    const raw = await provider.generate({ prompt, referenceImages })
    const png = await normalizeToPng(raw)
    return NextResponse.json({ imageB64: png.toString('base64') })
  } catch (err) {
    if (err instanceof MissingKeyError) {
      return NextResponse.json(
        {
          error:
            'Image generation is not configured. Add your Gemini API key (GEMINI_API_KEY) to enable illustrations.',
          code: 'no_key',
        },
        { status: 501 }
      )
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Generation failed' },
      { status: 500 }
    )
  }
}

/** Lets the UI tell whether illustration is available without generating. */
export async function GET() {
  const { imageGenerationAvailable } = await import('@/lib/images/provider')
  return NextResponse.json(imageGenerationAvailable())
}
