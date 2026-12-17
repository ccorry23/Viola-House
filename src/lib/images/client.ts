'use client'

import type { CastMember, StoryObject, StyleLock } from '@/lib/types'
import type { StoryContext } from '@/lib/objects/flow'

export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer()
  let binary = ''
  const bytes = new Uint8Array(buf)
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/**
 * A reference picture squeezed for the request: at most `maxDim` px on the
 * long side, JPEG. Page requests carry several references, and Vercel caps a
 * request at ~4.5 MB, so full-size PNGs for every character and object would
 * not fit. JPEG at this size is plenty for "match this design".
 */
export async function compactImage(
  blob: Blob,
  maxDim = 1024
): Promise<{ b64: string; mime: string }> {
  const bmp = await createImageBitmap(blob)
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height))
  const w = Math.max(1, Math.round(bmp.width * scale))
  const h = Math.max(1, Math.round(bmp.height * scale))
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d', { alpha: false })!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, w, h)
  ctx.drawImage(bmp, 0, 0, w, h)
  bmp.close?.()
  const out = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.9))
  if (!out) throw new Error('Could not prepare a reference picture')
  return { b64: await blobToBase64(out), mime: 'image/jpeg' }
}

/** A page's story objects as the illustrate route expects them. */
export async function objectPayload(objects: StoryObject[]) {
  return Promise.all(
    objects.map(async (o) => {
      const img = o.image ? await compactImage(o.image, 768) : null
      return {
        name: o.name.trim(),
        description: o.description,
        mustNot: o.mustNot ?? [],
        ...(img ? { imageB64: img.b64, mime: img.mime } : {}),
      }
    })
  )
}

export function base64ToBlob(b64: string, mime = 'image/png'): Blob {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

function stylePayload(style: StyleLock) {
  return {
    descriptor: style.descriptor,
    palette: style.palette,
    characters: style.characters,
  }
}

export interface AvailabilityInfo {
  available: boolean
  provider: string
}

export async function checkImageAvailability(): Promise<AvailabilityInfo> {
  try {
    const res = await fetch('/api/illustrate', { method: 'GET' })
    if (!res.ok) return { available: false, provider: 'unknown' }
    return await res.json()
  } catch {
    return { available: false, provider: 'unknown' }
  }
}

class IllustrateError extends Error {
  code?: string
  constructor(message: string, code?: string) {
    super(message)
    this.code = code
  }
}

async function callIllustrate(payload: unknown): Promise<Blob> {
  const res = await fetch('/api/illustrate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new IllustrateError(
      data.error || 'Image generation failed',
      data.code
    )
  }
  return base64ToBlob(data.imageB64)
}

/** Generate the one-time character reference sheet. */
export async function generateReferenceSheet(
  style: StyleLock,
  opts: { title?: string; paintTitle?: boolean; emphasis?: string[] } = {}
): Promise<Blob> {
  return callIllustrate({
    mode: 'reference',
    style: stylePayload(style),
    title: opts.title,
    paintTitle: opts.paintTitle,
    emphasis: opts.emphasis?.length ? opts.emphasis : undefined,
  })
}

/**
 * Generate one page illustration, conditioned on the cover and — where given —
 * on reference images for recurring characters so they stay consistent even
 * when they don't appear on the cover.
 */
export async function generatePageImage(
  style: StyleLock,
  pageText: string,
  cast: CastMember[] = [],
  extras: {
    objects?: StoryObject[]
    sceneNote?: string
    emphasis?: string[]
    story?: StoryContext
    /** The previous page's picture, when it's in the same scene. */
    previousImage?: Blob
    /** The place this page is set in (locked layout + optional picture). */
    place?: { name: string; layout: string; items?: string[]; image?: Blob }
    /** The scene's locked outfits (+ the picture they came from). */
    outfit?: { text: string; image?: Blob }
    /** The cover has the title lettered in (pages must not copy it). */
    coverHasTitle?: boolean
  } = {}
): Promise<Blob> {
  const referenceImageB64 = style.characterSheet
    ? await blobToBase64(style.characterSheet)
    : undefined
  const castPayload = await Promise.all(
    cast
      .filter((c) => c.name.trim() && c.image)
      .map(async (c) => {
        const img = await compactImage(c.image!)
        return { name: c.name.trim(), imageB64: img.b64, mime: img.mime }
      })
  )
  return callIllustrate({
    mode: 'page',
    style: stylePayload(style),
    pageText,
    referenceImageB64,
    cast: castPayload,
    objects: await objectPayload(extras.objects ?? []),
    sceneNote: extras.sceneNote?.trim() || undefined,
    emphasis: extras.emphasis?.length ? extras.emphasis : undefined,
    coverHasTitle: extras.coverHasTitle || undefined,
    story: extras.story,
    previousPage:
      extras.previousImage && extras.story?.previousSameScene
        ? await compactImage(extras.previousImage, 768)
        : undefined,
    place: extras.place
      ? {
          name: extras.place.name,
          layout: extras.place.layout,
          items: extras.place.items ?? [],
          ...(extras.place.image
            ? await compactImage(extras.place.image, 768).then((im) => ({ imageB64: im.b64, mime: im.mime }))
            : {}),
        }
      : undefined,
    outfit: extras.outfit?.text.trim()
      ? {
          text: extras.outfit.text,
          ...(extras.outfit.image
            ? await compactImage(extras.outfit.image, 768).then((im) => ({ imageB64: im.b64, mime: im.mime }))
            : {}),
        }
      : undefined,
  })
}

/**
 * Generate a reference portrait for one recurring character, in the book's
 * style (matched to the cover when there is one).
 */
export async function generateCharacterImage(
  style: StyleLock,
  name: string,
  description: string
): Promise<Blob> {
  const referenceImageB64 = style.characterSheet
    ? await blobToBase64(style.characterSheet)
    : undefined
  return callIllustrate({
    mode: 'character',
    style: stylePayload(style),
    characterName: name,
    characterDescription: description,
    referenceImageB64,
  })
}

/**
 * Refine an existing image (a page illustration or the cover): keep the current
 * picture and apply one change the author described. The current image is sent
 * along for the model to edit.
 */
export async function refineImage(
  style: StyleLock,
  currentImage: Blob,
  instruction: string,
  objects: StoryObject[] = [],
  /** Editing a cover with a lettered title: keep it exactly. */
  keepTitle?: string
): Promise<Blob> {
  const baseImageB64 = await blobToBase64(currentImage)
  return callIllustrate({
    mode: 'refine',
    style: stylePayload(style),
    baseImageB64,
    instruction,
    objects: await objectPayload(objects),
    keepTitle,
  })
}

export { IllustrateError }
