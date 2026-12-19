import { NextRequest, NextResponse } from 'next/server'
import { generateText, MissingKeyError } from '@/lib/ai/text'
import type { DetectedObject } from '@/lib/objects/match'
import {
  buildCheckPrompt,
  buildDetectPrompt,
  buildFlowPrompt,
  buildOutfitPrompt,
  buildPlacePrompt,
  OBJECT_SYSTEM,
  type CheckObjectInput,
} from '@/lib/objects/prompts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

interface Img {
  b64: string
  mime?: string
}

interface DetectBody {
  mode: 'detect'
  pages: string[]
  cast?: string[]
  cover?: Img
}

interface FlowBody {
  mode: 'flow'
  pages: string[]
  cast?: string[]
  objects?: string[]
  /** Names of places already set up, so scene settings keep those names. */
  places?: string[]
}

interface PlaceBody {
  mode: 'place'
  name: string
  objects?: string[]
  image: Img
}

interface OutfitBody {
  mode: 'outfits'
  characters?: string[]
  image: Img
}

interface TitleBody {
  mode: 'title'
  image: Img
}

interface CheckBody {
  mode: 'check'
  pageText: string
  /** Known characters this page mentions (names). */
  characters?: string[]
  /** Where this page's scene happens, from the story flow. */
  setting?: string
  /** What characters wear in this scene, when the story calls for it. */
  clothing?: string
  /** The place this page is set in, with its reference picture. */
  place?: { name: string; layout: string; items?: string[]; image?: Img }
  /** The scene's locked outfits, with the picture they were taken from. */
  outfit?: { text: string; image?: Img }
  /** What must be true so this page agrees with the pages around it. */
  continuity?: string
  sceneNote?: string
  objects: (CheckObjectInput & { image?: Img })[]
  cover?: Img
  page: Img
}

const KINDS = ['prop', 'place', 'vehicle', 'building', 'other']

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    // Models occasionally wrap JSON in prose or a code fence.
    const m = raw.match(/\{[\s\S]*\}/)
    if (!m) return null
    try {
      return JSON.parse(m[0])
    } catch {
      return null
    }
  }
}

const strList = (v: unknown, max = 8) =>
  Array.isArray(v)
    ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()).slice(0, max)
    : []

/**
 * Story-object AI jobs. 'detect' finds recurring props/places in the story
 * (and their outline on the cover, for auto-cropping a reference picture).
 * 'check' compares a finished page picture against the locked descriptions.
 * Stateless, like /api/illustrate: the client sends everything it needs.
 */
export async function POST(req: NextRequest) {
  let body: DetectBody | FlowBody | PlaceBody | OutfitBody | TitleBody | CheckBody
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  }

  try {
    if (body.mode === 'detect') {
      const pages = strList(body.pages, 200)
      if (!pages.length) return NextResponse.json({ objects: [] })
      const raw = await generateText({
        system: OBJECT_SYSTEM,
        prompt: buildDetectPrompt(pages, Boolean(body.cover), strList(body.cast, 20)),
        images: body.cover ? [body.cover] : undefined,
        json: true,
        temperature: 0.2,
      })
      const parsed = parseJson(raw) as { objects?: unknown[] } | null
      const objects: DetectedObject[] = (parsed?.objects ?? [])
        .map((o) => {
          const x = o as Record<string, unknown>
          if (typeof x?.name !== 'string' || !x.name.trim()) return null
          const box =
            Array.isArray(x.box) && x.box.length === 4 && x.box.every((n) => typeof n === 'number')
              ? (x.box as number[])
              : undefined
          return {
            name: x.name.trim().slice(0, 60),
            aliases: strList(x.aliases, 6),
            kind: KINDS.includes(x.kind as string) ? (x.kind as DetectedObject['kind']) : 'other',
            description: typeof x.description === 'string' ? x.description.trim().slice(0, 600) : '',
            mustNot: strList(x.mustNot, 4),
            pages: Array.isArray(x.pages)
              ? x.pages.filter((n): n is number => Number.isInteger(n) && n >= 0 && n < pages.length)
              : [],
            onCover: x.onCover === true && Boolean(box),
            box,
          } satisfies DetectedObject
        })
        .filter((o): o is NonNullable<typeof o> => o !== null)
        .slice(0, 12)
      return NextResponse.json({ objects })
    }

    if (body.mode === 'flow') {
      const pages = strList(body.pages, 200)
      if (!pages.length) return NextResponse.json({ scenes: [], pages: [] })
      const raw = await generateText({
        system: OBJECT_SYSTEM,
        prompt: buildFlowPrompt(
          pages,
          strList(body.cast, 20),
          strList(body.objects, 20),
          strList(body.places, 30)
        ),
        json: true,
        temperature: 0.2,
      })
      const parsed = parseJson(raw) as { scenes?: unknown[]; pages?: unknown[] } | null
      const rawScenes = (parsed?.scenes ?? []).map((x) => {
        const o = (x ?? {}) as Record<string, unknown>
        return {
          setting: typeof o.setting === 'string' ? o.setting.trim().slice(0, 200) : '',
          time: typeof o.time === 'string' ? o.time.trim().slice(0, 120) : '',
          characters: strList(o.characters, 10),
          clothing: typeof o.clothing === 'string' ? o.clothing.trim().slice(0, 200) : '',
          summary: typeof o.summary === 'string' ? o.summary.trim().slice(0, 300) : '',
        }
      })
      const rawPages = (parsed?.pages ?? []).slice(0, pages.length)
      if (!rawScenes.length || rawPages.length !== pages.length) {
        return NextResponse.json({ error: 'Could not read the story flow — try again.' }, { status: 502 })
      }
      const flowPages = rawPages.map((x, i) => {
        const o = (x ?? {}) as Record<string, unknown>
        let scene = Number.isInteger(o.scene) ? (o.scene as number) : -1
        if (scene < 0 || scene >= rawScenes.length) scene = i > 0 ? -2 : 0 // -2: same as previous
        return {
          scene,
          shows: typeof o.shows === 'string' ? o.shows.trim().slice(0, 400) : '',
          objects: strList(o.objects, 8),
          characters: strList(o.characters, 8),
          state: typeof o.state === 'string' ? o.state.trim().slice(0, 400) : '',
        }
      })
      for (let i = 0; i < flowPages.length; i++) if (flowPages[i].scene === -2) flowPages[i].scene = flowPages[i - 1].scene
      const scenes = rawScenes
        .map((sc, idx) => ({ ...sc, pages: flowPages.map((p, i) => (p.scene === idx ? i : -1)).filter((i) => i >= 0) }))
        .filter((sc) => sc.pages.length > 0)
      const rawChars = (parsed as { characters?: unknown } | null)?.characters
      const characters = (Array.isArray(rawChars) ? rawChars : [])
        .map((x) => {
          const o = (x ?? {}) as Record<string, unknown>
          const name = typeof o.name === 'string' ? o.name.trim().slice(0, 60) : ''
          if (!name) return null
          return {
            name,
            description: typeof o.description === 'string' ? o.description.trim().slice(0, 400) : '',
          }
        })
        .filter((c): c is NonNullable<typeof c> => c !== null)
        .slice(0, 8)
      return NextResponse.json({
        scenes,
        pages: flowPages.map((p) => ({
          shows: p.shows,
          objects: p.objects,
          characters: p.characters,
          state: p.state || undefined,
        })),
        characters,
      })
    }

    if (body.mode === 'place') {
      if (!body.image?.b64) return NextResponse.json({ layout: '' })
      const raw = await generateText({
        system: OBJECT_SYSTEM,
        prompt: buildPlacePrompt(typeof body.name === 'string' ? body.name : '', strList(body.objects, 12)),
        images: [body.image],
        json: true,
        temperature: 0.2,
      })
      const parsed = parseJson(raw) as { layout?: unknown; items?: unknown } | null
      const layout = typeof parsed?.layout === 'string' ? parsed.layout.trim().slice(0, 1200) : ''
      return NextResponse.json({ layout, items: strList(parsed?.items, 25) })
    }

    if (body.mode === 'outfits') {
      if (!body.image?.b64) return NextResponse.json({ outfits: '' })
      const raw = await generateText({
        system: OBJECT_SYSTEM,
        prompt: buildOutfitPrompt(strList(body.characters, 12)),
        images: [body.image],
        json: true,
        temperature: 0.2,
      })
      const parsed = parseJson(raw) as { outfits?: unknown } | null
      const outfits = typeof parsed?.outfits === 'string' ? parsed.outfits.trim().slice(0, 1200) : ''
      return NextResponse.json({ outfits })
    }

    if (body.mode === 'title') {
      if (!body.image?.b64) return NextResponse.json({ text: '', box: null, otherText: [] })
      const raw = await generateText({
        system: OBJECT_SYSTEM,
        prompt:
          'This is a picture-book cover with the title lettered into the art. Read the TITLE exactly as ' +
          'it is written in the picture \u2014 copy the spelling letter by letter, including any mistakes, ' +
          'missing or extra letters, and apostrophes; do not correct it. Give the bounding box around ALL ' +
          'of the title lettering as [ymin, xmin, ymax, xmax] scaled 0\u20131000. List any OTHER words ' +
          'or letters anywhere in the picture (author name, tagline, signs, gibberish) in "otherText". ' +
          'Return JSON only: {"text":"...","box":[ymin,xmin,ymax,xmax],"otherText":["..."]} \u2014 use ' +
          '"text":"" and "box":null if there is no title.',
        images: [body.image],
        json: true,
        temperature: 0,
      })
      const parsed = parseJson(raw) as { text?: unknown; box?: unknown; otherText?: unknown } | null
      const box =
        Array.isArray(parsed?.box) && parsed.box.length === 4 && parsed.box.every((n) => typeof n === 'number')
          ? (parsed.box as number[])
          : null
      return NextResponse.json({
        text: typeof parsed?.text === 'string' ? parsed.text.trim().slice(0, 200) : '',
        box,
        otherText: strList(parsed?.otherText, 6),
      })
    }

    if (body.mode === 'check') {
      const objects = (body.objects ?? []).filter((o) => o?.name?.trim())
      if (!body.page?.b64) return NextResponse.json({ pass: true, issues: [] })
      const images: Img[] = []
      if (body.cover) images.push(body.cover)
      const place = body.place?.name?.trim() ? body.place : undefined
      if (place?.image?.b64) images.push(place.image)
      const outfit = body.outfit?.text?.trim() ? body.outfit : undefined
      if (outfit?.image?.b64) images.push(outfit.image)
      for (const o of objects) if (o.hasImage && o.image) images.push(o.image)
      images.push(body.page)
      const raw = await generateText({
        system: OBJECT_SYSTEM,
        prompt: buildCheckPrompt(
          body.pageText ?? '',
          body.sceneNote ?? '',
          objects.map((o) => ({ ...o, hasImage: Boolean(o.hasImage && o.image) })),
          Boolean(body.cover),
          strList(body.characters, 12),
          typeof body.setting === 'string' ? body.setting.trim().slice(0, 300) : '',
          typeof body.clothing === 'string' ? body.clothing.trim().slice(0, 200) : '',
          place
            ? {
                name: place.name.trim().slice(0, 200),
                layout: typeof place.layout === 'string' ? place.layout.slice(0, 1200) : '',
                hasImage: Boolean(place.image?.b64),
                items: strList(place.items, 25),
              }
            : undefined,
          outfit
            ? { text: outfit.text.trim().slice(0, 1200), hasImage: Boolean(outfit.image?.b64) }
            : undefined,
          typeof body.continuity === 'string' ? body.continuity.trim().slice(0, 2000) : ''
        ),
        images,
        json: true,
        temperature: 0,
      })
      const parsed = parseJson(raw) as { pass?: unknown; issues?: unknown[] } | null
      if (!parsed) return NextResponse.json({ error: 'The check did not return a result' }, { status: 502 })
      const issues = (parsed.issues ?? [])
        .map((i) => {
          const x = i as Record<string, unknown>
          const problem = typeof x?.problem === 'string' ? x.problem.trim() : ''
          if (!problem) return null
          return {
            object: typeof x.object === 'string' ? x.object.trim() : '',
            problem,
            fix: typeof x.fix === 'string' ? x.fix.trim() : '',
          }
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .slice(0, 6)
      return NextResponse.json({ pass: parsed.pass !== false && issues.length === 0, issues })
    }

    return NextResponse.json({ error: 'Invalid mode' }, { status: 400 })
  } catch (err) {
    if (err instanceof MissingKeyError) {
      return NextResponse.json(
        { error: 'Story objects need the Gemini API key (GEMINI_API_KEY).', code: 'no_key' },
        { status: 501 }
      )
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Story object request failed' },
      { status: 500 }
    )
  }
}
