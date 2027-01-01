'use client'

import { rgb, type PDFPage, type PDFFont } from 'pdf-lib'
import type { BandStats } from './upscale'

type Color = ReturnType<typeof rgb>

const INK = rgb(0.17, 0.13, 0.09)
const WHITE = rgb(1, 1, 1)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

/** An extra line (e.g. an author byline) drawn below the main text, smaller. */
export interface ExtraLine {
  text: string
  size: number
  lineH: number
  font: PDFFont
}

export interface BandStyle {
  textColor: Color
  haloColor: Color
  /** Scrim colour (0..1), tinted from the art. */
  scrim: { r: number; g: number; b: number }
  /** Blend fractions toward the scrim colour at the bottom / behind the text. */
  maxBlend: number
  plateauBlend: number
  /** PDF y (from page bottom) of the top of the text block and of the scrim. */
  textTop: number
  scrimTop: number
  /** Extra spacing between the main lines and any extra (byline) lines. */
  gap: number
  /**
   * Optional: fade the scrim back OUT below the text instead of darkening all
   * the way to the page bottom (PDF y, from page bottom). Used when the text
   * sits mid-page, e.g. the back cover blurb above the barcode strip.
   */
  fadeOut?: { plateauEnd: number; end: number }
  /**
   * Optional: the text sits at the TOP of the page. The scrim is then densest
   * at the top edge, holds behind the text, and fades out to nothing at
   * `scrimBottom` (PDF y, from page bottom) below it. `textTop` is still the
   * top of the text block, so the text itself is drawn the same way.
   */
  topAnchor?: { textBottom: number; scrimBottom: number }
}

/**
 * Adaptive colours + geometry for the text band, chosen from the art beneath:
 * light scrim + dark text over bright art, dark scrim + light text over dark
 * art, tinted from the art's own colour. Pure — no drawing.
 */
export function computeBandStyle(
  band: BandStats | undefined,
  textBottom: number,
  lineCount: number,
  size: number,
  lineH: number,
  extraLines: ExtraLine[] = [],
  /** 'soft' = the original, lighter pool behind white text on dark art (story
   *  pages); 'strong' = the denser pool used on the covers. */
  darkPool: 'soft' | 'strong' = 'strong'
): BandStyle {
  const lum = band?.luminance ?? 0.5
  const br = band?.r ?? 0.5
  const bg = band?.g ?? 0.5
  const bb = band?.b ?? 0.5
  const lightArt = lum >= 0.6

  const scrim = lightArt
    ? { r: lerp(br, 1, 0.9), g: lerp(bg, 1, 0.9), b: lerp(bb, 1, 0.9) }
    : { r: br * 0.14, g: bg * 0.14, b: bb * 0.14 }
  const textColor = lightArt ? INK : WHITE
  const haloColor = lightArt ? WHITE : rgb(0.05, 0.04, 0.03)
  // Denser scrim behind white text on dark art: some previewers (notably
  // Amazon's "Look Inside") render the page dimmer/downsampled, so a lighter
  // pool let the art bleed through and the white text lost contrast. The soft
  // top edge is unaffected — it still ramps from 0 alpha at scrimTop.
  // Story pages keep the original lighter pool (the thicker outline carries
  // legibility); authors found the denser one made the pictures too dark.
  const softDark = darkPool === 'soft'
  const maxBlend = lightArt ? 0.85 : softDark ? 0.8 : 0.9
  const plateauBlend = maxBlend * (lightArt || softDark ? 0.72 : 0.82)

  const extrasH = extraLines.reduce((s, l) => s + l.lineH, 0)
  const gap = extraLines.length ? Math.max(3, size * 0.2) : 0
  const totalH = lineCount * lineH + gap + extrasH
  const textTop = textBottom + totalH
  const feather = size * 2.4
  const scrimTop = textTop + feather

  return { textColor, haloColor, scrim, maxBlend, plateauBlend, textTop, scrimTop, gap }
}

/**
 * The same band as computeBandStyle, but hanging from the top of the page:
 * `textTop` is the top of the text block, and the soft fade runs DOWN from the
 * top edge, ending a little below the text. Pass band stats sampled from the
 * TOP of the art so the colours adapt to what is behind the text.
 */
export function computeTopBandStyle(
  band: BandStats | undefined,
  textTop: number,
  lineCount: number,
  size: number,
  lineH: number,
  extraLines: ExtraLine[] = [],
  darkPool: 'soft' | 'strong' = 'strong'
): BandStyle {
  const extrasH = extraLines.reduce((s, l) => s + l.lineH, 0)
  const gap = extraLines.length ? Math.max(3, size * 0.2) : 0
  const totalH = lineCount * lineH + gap + extrasH
  const textBottom = textTop - totalH
  // Reuse the bottom layout's colours and blends, then re-anchor it.
  const base = computeBandStyle(band, textBottom, lineCount, size, lineH, extraLines, darkPool)
  const feather = size * 2.4
  return {
    ...base,
    textTop,
    topAnchor: { textBottom, scrimBottom: Math.max(0, textBottom - feather) },
  }
}

/**
 * Composite the soft gradient scrim directly INTO the art's pixels and return a
 * fully OPAQUE JPEG. Because the gradient is alpha-composited onto the real
 * picture on a canvas, it fades seamlessly into the art above the text with no
 * visible top edge — then the JPEG output flattens it to opaque pixels, so the
 * PDF carries no transparency at all (safe for print processors like KDP).
 * `regionHeightPt` is the PDF height the art image spans (a full page, or the
 * full cover height for the front-cover art).
 */
export async function bakeScrim(
  artJpg: Uint8Array,
  regionHeightPt: number,
  style: BandStyle
): Promise<Uint8Array> {
  const bmp = await createImageBitmap(new Blob([artJpg as BlobPart], { type: 'image/jpeg' }))
  const c = document.createElement('canvas')
  c.width = bmp.width
  c.height = bmp.height
  const ctx = c.getContext('2d', { alpha: false })!
  ctx.drawImage(bmp, 0, 0)
  bmp.close?.()

  // PDF y grows up from the page bottom; canvas y grows down from the top.
  const scale = c.height / regionHeightPt
  const scrimTopY = Math.max(0, c.height - style.scrimTop * scale)
  const textTopY = c.height - style.textTop * scale
  const { r, g, b } = style.scrim
  const col = `${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)}`

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
  if (style.topAnchor) {
    // Title at the top: densest at the top edge, holding behind the text,
    // then fading out to nothing a little below it.
    const endY = Math.min(c.height, c.height - style.topAnchor.scrimBottom * scale)
    const textBottomY = c.height - style.topAnchor.textBottom * scale
    const grad = ctx.createLinearGradient(0, 0, 0, endY)
    grad.addColorStop(0, `rgba(${col},${style.maxBlend})`)
    grad.addColorStop(clamp01(textBottomY / endY), `rgba(${col},${style.plateauBlend})`)
    grad.addColorStop(1, `rgba(${col},0)`)
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, c.width, endY)
  } else if (style.fadeOut) {
    // A pool behind the text only: fade in above, hold, fade out below.
    const endY = Math.min(c.height, c.height - style.fadeOut.end * scale)
    const plateauEndY = c.height - style.fadeOut.plateauEnd * scale
    const span = endY - scrimTopY
    const grad = ctx.createLinearGradient(0, scrimTopY, 0, endY)
    grad.addColorStop(0, `rgba(${col},0)`)
    grad.addColorStop(clamp01((textTopY - scrimTopY) / span), `rgba(${col},${style.plateauBlend})`)
    grad.addColorStop(clamp01((plateauEndY - scrimTopY) / span), `rgba(${col},${style.plateauBlend})`)
    grad.addColorStop(1, `rgba(${col},0)`)
    ctx.fillStyle = grad
    ctx.fillRect(0, scrimTopY, c.width, span)
  } else {
    const grad = ctx.createLinearGradient(0, scrimTopY, 0, c.height)
    grad.addColorStop(0, `rgba(${col},0)`)
    const midStop = clamp01((textTopY - scrimTopY) / (c.height - scrimTopY))
    grad.addColorStop(midStop, `rgba(${col},${style.plateauBlend})`)
    grad.addColorStop(1, `rgba(${col},${style.maxBlend})`)
    ctx.fillStyle = grad
    ctx.fillRect(0, scrimTopY, c.width, c.height - scrimTopY)
  }

  const out = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/jpeg', 0.9))
  if (!out) throw new Error('Scrim composite failed')
  return new Uint8Array(await out.arrayBuffer())
}

/** Draw the band's text (+ a solid halo) as crisp vector text on the PDF. */
export function drawBandText(opts: {
  page: PDFPage
  x: number
  width: number
  lines: string[]
  size: number
  lineH: number
  font: PDFFont
  extraLines?: ExtraLine[]
  style: BandStyle
}) {
  const { page, x, width, lines, size, lineH, font, style } = opts
  const extraLines = opts.extraLines ?? []
  const { textColor, haloColor, textTop, gap } = style

  // A solid outline built from two full rings of offsets (all 8 directions at
  // two radii). A single thin halo survived our own PDF viewers but washed out
  // in downsampling previewers like Amazon's; a thicker, complete ring keeps a
  // dark edge around the white text wherever it's shown.
  const ring = (r: number): Array<[number, number]> => {
    const pts: Array<[number, number]> = []
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2
      pts.push([Math.cos(a) * r, Math.sin(a) * r])
    }
    return pts
  }

  const drawRow = (text: string, rSize: number, rFont: PDFFont, ty: number) => {
    const offsets = [...ring(Math.max(0.8, rSize * 0.05)), ...ring(Math.max(1.3, rSize * 0.085))]
    const lw = rFont.widthOfTextAtSize(text, rSize)
    const lx = x + (width - lw) / 2
    for (const [dx, dy] of offsets) {
      page.drawText(text, { x: lx + dx, y: ty + dy, size: rSize, font: rFont, color: haloColor })
    }
    page.drawText(text, { x: lx, y: ty, size: rSize, font: rFont, color: textColor })
  }

  // Each row is a lineH-tall box with its baseline one font size below the box
  // top. (A small byline under a big title must use ITS size here — using the
  // title's size dropped the byline below the band, toward the cover edge.)
  let boxTop = textTop
  for (const line of lines) {
    drawRow(line, size, font, boxTop - size)
    boxTop -= lineH
  }
  boxTop -= gap
  for (const ex of extraLines) {
    drawRow(ex.text, ex.size, ex.font, boxTop - ex.size)
    boxTop -= ex.lineH
  }
}
