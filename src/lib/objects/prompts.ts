/**
 * Prompts for the two story-object AI jobs (server side): finding recurring
 * objects in a manuscript + cover, and checking a finished page picture
 * against the locked descriptions and reference pictures.
 */

import { OBJECT_BASELINE_RULES } from './match'

export const OBJECT_SYSTEM =
  'You are a meticulous continuity supervisor for children’s picture books. You make sure ' +
  'recurring props, places, vehicles and buildings look identical on every page.'

export function buildDetectPrompt(pages: string[], hasCover: boolean, cast: string[]): string {
  const numbered = pages.map((t, i) => `Page ${i}: ${t.trim()}`).join('\n')
  return [
    'Find the recurring STORY OBJECTS in this picture book: props, places/settings, vehicles and ' +
      'buildings that a reader will see on more than one page, or that are shown on the cover and ' +
      'appear on at least one page. Examples: a spiral tube slide, the treehouse, a red wagon, the ' +
      'kitchen, the soccer field.',
    'Do NOT include characters (people or animals with a role in the story)' +
      (cast.length ? `, and do not include these known characters: ${cast.join(', ')}` : '') +
      '. Do not include generic background filler that changes freely (sky, grass, trees in passing).',
    hasCover
      ? 'The image provided is the book cover and is the FIRST source of truth: if an object is ' +
        'visible on it, describe it exactly as drawn there and give its bounding box.'
      : 'There is no cover image yet; describe each object from the text, choosing one clear, ' +
        'specific design that fits the story.',
    'For each object write a precise, LOCKED visual description an illustrator can follow on every ' +
      'page (1–3 sentences): shape, size measured against the characters (e.g. "twice as tall as ' +
      'Max"), proportions, colours, material and surface texture, where it stands in its setting if ' +
      'it doesn\u2019t move (e.g. "at the left end of the playground, next to the swings"), whether ' +
      'it is enclosed or open, straight or winding, and how characters use it ' +
      '(for example "children ride INSIDE the tube; only their head shows at the exit").',
    'Add "mustNot" rules only when the cover or text clearly establishes something an illustrator ' +
      'might get wrong (for example "never an open slide", "child never rides on top of the tube"). ' +
      'Otherwise leave it empty.',
    'List the page numbers (as given below) where the object appears or is clearly implied, and the ' +
      'other words the story uses for it as "aliases" (e.g. "slide", "the tube").',
    'Return JSON only, in this shape: {"objects":[{"name":"spiral tube slide","aliases":["slide"],' +
      '"kind":"prop|place|vehicle|building|other","description":"...","mustNot":["..."],' +
      '"pages":[1,2],"onCover":true,"box":[ymin,xmin,ymax,xmax]}]} — box is the object’s ' +
      'bounding box on the cover scaled 0–1000, only when onCover is true. Return at most 12 ' +
      'objects, most important first. Return {"objects":[]} if there are none.',
    `The story, page by page:\n${numbered}`,
  ].join('\n\n')
}

export interface CheckObjectInput {
  name: string
  description: string
  mustNot?: string[]
  hasImage: boolean
}

/**
 * The page picture is the LAST image; the cover is first (when present), then
 * each object reference in order.
 */
export function buildCheckPrompt(
  pageText: string,
  sceneNote: string,
  objects: CheckObjectInput[],
  hasCover: boolean,
  characters: string[] = [],
  setting = '',
  clothing = '',
  place?: { name: string; layout: string; hasImage: boolean; items?: string[] },
  outfit?: { text: string; hasImage: boolean },
  continuity = ''
): string {
  const placeRef = place?.hasImage ? (hasCover ? 2 : 1) : 0
  const outfitRef = outfit?.hasImage ? (hasCover ? 2 : 1) + (placeRef ? 1 : 0) : 0
  let ref = (hasCover ? 2 : 1) + (placeRef ? 1 : 0) + (outfitRef ? 1 : 0)
  const list = objects
    .map((o) => {
      const bits = [`- ${o.name}: ${o.description}`]
      if (o.hasImage) bits.push(`(reference picture: image ${ref++})`)
      if (o.mustNot?.length) bits.push(`Must NOT: ${o.mustNot.join('; ')}.`)
      return bits.join(' ')
    })
    .join('\n')
  return [
    'Check the LAST image (a newly painted picture-book page) against the story.',
    hasCover ? 'Image 1 is the book cover, the first source of truth for how things look.' : '',
    objects.length ? `Locked story objects:\n${list}\nRules: ${OBJECT_BASELINE_RULES}` : '',
    `Page text: "${pageText.trim()}"` + (sceneNote.trim() ? `\nScene notes: "${sceneNote.trim()}"` : ''),
    'CHARACTERS: every character the page text names or is clearly about' +
      (characters.length ? ` (known characters on this page: ${characters.join(', ')})` : '') +
      ' must be clearly visible, with their whole face inside the frame, not turned away, not ' +
      'hidden behind something, and big enough that their expression can be read. Flag a character ' +
      'whose face is cut off by the edge, missing, seen from behind, hidden, or too small to read. ' +
      'Also flag a main character whose FACE is in the bottom quarter of the picture, where the story ' +
      'text will be printed over it. ' +
      'If the text names no character (a scenery page), or the scene notes ask for a different view ' +
      '(e.g. seen from behind), skip this. Also flag: a named character drawn TWICE; a character the ' +
      'text says is there but is missing; an extra prominent person or animal the text does not call ' +
      'for (small background figures in a crowd are fine); or a main character whose expression ' +
      'clearly contradicts the feeling in the text (smiling on an angry or sad page).',
    place
      ? `PLACE: this page is in ${place.name}` +
        (placeRef ? ` (image ${placeRef} shows it as already drawn in the book)` : '') +
        (place.layout.trim() ? `. Its locked layout: ${place.layout.trim()}` : '') +
        (place.items?.length ? `. It contains ONLY: ${place.items.join('; ')}` : '') +
        '. Flag clear changes to the place itself: furniture or fixed features moved to a different ' +
        'wall or side, missing or added, clearly different wall/floor colours or textures, a different ' +
        'window/door arrangement, or something clearly much bigger or smaller next to the characters. ' +
        'Also flag any NEW noticeable object (furniture, toy, decoration, plant, picture, prop) that is ' +
        'not in this place\u2019s list or reference picture, unless this page\u2019s text brings it in. ' +
        'A different camera angle is fine.'
      : '',
    outfit?.text.trim()
      ? `CLOTHING: in this scene the characters wear: ${outfit.text.trim()}` +
        (outfitRef ? ` (image ${outfitRef} shows them earlier in the scene)` : '') +
        '. Flag a character whose clothing clearly differs \u2014 a different garment, colour, pattern or ' +
        'print, a missing or added piece (socks, cardigan, hair clip, glasses) \u2014 unless this ' +
        'page\u2019s text says they changed.'
      : '',
    continuity.trim()
      ? `STORY CONTINUITY: ${continuity.trim()} Flag a picture that clearly contradicts this — ` +
        'for example a character shown awake and playing when they must be asleep, standing when ' +
        'they must be in bed, or missing something they must be wearing or holding. Say exactly how ' +
        'to fix it.'
      : '',
    'SCENE: flag a picture that clearly contradicts the time of day, season or weather the text ' +
      'states (daylight on a night page, sunshine on a rainy page).' +
      (setting
        ? ` This page happens in: ${setting}. Flag a picture clearly set somewhere else (for example ` +
          'outdoors at the park when the scene is at home), even if the text mentions that other place.'
        : '') +
      (clothing ? ` In this scene the characters wear: ${clothing}. Flag clearly different clothing.` : ''),
    'WRITING: flag any readable letters, words or gibberish lettering, an artist signature or ' +
      'watermark, a logo, brand name or trademark, or a recognisable character from another book, ' +
      'film, show or game. Simple numbers (a jersey number, a clock) are fine.',
    'BODIES: flag clearly wrong anatomy on the characters the reader focuses on: extra, missing or ' +
      'merged fingers, an extra or missing arm or leg, melted or twisted body parts. For animal and ' +
      'creature characters, flag a wrong number of legs, paws, wings or tails, a body that turned ' +
      'human, or clearly different size, colours or markings from their reference. Ignore hands that ' +
      'are hidden, tiny or out of focus, and background figures.',
    'SAFETY: flag clearly unsafe behaviour shown as normal (riding a bike or scooter without a ' +
      'helmet, no seatbelt or car seat in a moving car, a young child alone in deep water) or ' +
      'frightening, violent imagery. Do NOT flag silly, clearly make-believe moments the page text ' +
      'calls for (a dog driving a school bus, a moose in a bathtub) as long as nobody is hurt. Also flag a fence, gate, railing or barrier that blocks the way ' +
      'into a slide (between the top of the stairs or platform and the slide), a doorway, or a path ' +
      'the characters are using.',
    objects.length
      ? 'OBJECTS: flag ONLY clear, visible mismatches a parent would notice: wrong shape or type ' +
        '(straight vs spiral, open vs enclosed), clearly wrong size or proportions, clearly different ' +
        'colour or material, a broken "must not" rule, or a character in the wrong position relative ' +
        'to the object (on top instead of inside). Do not flag small differences in angle, lighting, ' +
        'detail, or an object that is simply not in view because the page text does not need it.'
      : '',
    'Flag ONLY clear problems a parent would notice; when unsure, let it pass.',
    'Return JSON only: {"pass":true|false,"issues":[{"object":"the character or object name, or ' +
      'Writing, Hands, Scene or Safety","problem":"short plain description","fix":"what the picture ' +
      'must show instead"}]}. Empty issues when it passes.',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * Read the whole story in order and work out where and when every page
 * happens, carrying the setting forward until the story really moves.
 */
export function buildFlowPrompt(
  pages: string[],
  cast: string[],
  objects: string[],
  places: string[] = []
): string {
  const numbered = pages.map((t, i) => `Page ${i}: ${t.trim()}`).join('\n')
  return [
    'You are planning the illustrations of a picture book. Read the WHOLE story in order and track ' +
      'where and when every page happens, so the pictures follow the story instead of jumping around.',
    'A page often does not say where it is. Carry the setting forward from the earlier pages until the ' +
      'text clearly moves somewhere else ("when they got home", "that night", "the next morning at ' +
      'school"). Talking about, remembering, missing or planning a place does NOT move the scene there: ' +
      '"Max told Dad about the slide" happens wherever Max and Dad are, not at the slide.',
    'Group consecutive pages that share one place and time into scenes. If the story later really goes ' +
      'back to an earlier place, that is a new scene with the same setting.',
    'For each scene give: setting (a specific, drawable place, e.g. "the family kitchen at home", "the ' +
      'park playground"), time (time of day, and weather or season if the story gives it), characters ' +
      'present, clothing (only when the story calls for something other than everyday clothes, e.g. ' +
      '"Max in blue pajamas" at bedtime, "winter coats and hats" in the snow, a team uniform at the game; ' +
      'otherwise ""), and a one-line summary.',
    'For each page give: the scene index, "shows" — one or two sentences describing exactly what ' +
      'this page’s picture should show (who, doing what, where, their feeling), consistent with the ' +
      'scene and the pages before it — and "objects": which of these story objects are physically ' +
      'visible in that picture (not merely mentioned or remembered): ' +
      (objects.length ? objects.join(', ') : '(none listed — return [])') +
      ' — and "characters": who is in that picture — and "state": how each character in that ' +
      'picture is at that exact moment (awake or asleep, standing, sitting or lying down, where they ' +
      'are, anything on them or that they hold, e.g. "Max is asleep in his dog bed with a sock on his ' +
      'head; Lucy is in bed under the star blanket"), or "" if nothing in particular.',
    'LOOK AHEAD as well as back. A picture is wrong if the NEXT pages contradict it. When a later page ' +
      'reveals something that must already be true earlier (page 8 says the dog is asleep in his bed ' +
      'with a sock on his head, and no page in between says he lay down or put the sock on), then the ' +
      'earlier pages of that scene must already show him that way — asleep, not awake and wagging. ' +
      'Make "shows" and "state" agree with every page before AND after in the same scene; a state only ' +
      'changes on the page whose text makes it change.',
    'Finally list the RECURRING characters (people or animals in the pictures on 2 or more pages, ' +
      'including the main character) with a short visual description an illustrator can lock: age, ' +
      'build, hair, skin tone, usual clothes, anything distinctive. Use what the story says; where it ' +
      'says nothing, choose a clear, specific look that fits (a parent should plausibly look like the ' +
      'child’s parent).',
    cast.length ? `Known characters: ${cast.join(', ')}.` : '',
    places.length
      ? `Places already set up in this book: ${places.join('; ')}. When a scene happens in one of ` +
        'these, use that name EXACTLY as its setting (do not reword it).'
      : '',
    'Return JSON only: {"scenes":[{"setting":"...","time":"...","characters":["..."],"clothing":"",' +
      '"summary":"..."}],"pages":[{"scene":0,"shows":"...","objects":["..."],"characters":["..."],' +
      '"state":"..."}],' +
      '"characters":[{"name":"...","description":"..."}]} — exactly one entry in "pages" per ' +
      `page, in order (${pages.length} pages).`,
    `The story, page by page:\n${numbered}`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Describe a place's fixed layout from a picture of it, so it can be locked. */
export function buildPlacePrompt(name: string, objects: string[]): string {
  return [
    `This picture-book illustration shows ${name.trim() || 'a place in the story'}. Write the LOCKED ` +
      'layout an illustrator must keep every time this place appears: only the permanent things ' +
      '\u2014 furniture, fixtures, play equipment, buildings, windows, doors, lights, rugs, wall and ' +
      'floor \u2014 not the characters or anything they carry.',
    'For each, say where it is (which wall or side, left/right, near/far, what it is next to), its ' +
      'size compared with a child, its colours, and its material and texture (e.g. "knotty pine ' +
      'floorboards", "a braided blue rug", "chalky lavender walls"). Also the light sources.',
    objects.length ? `Include these story objects if they are in the picture: ${objects.join(', ')}.` : '',
    'Write the layout in 3\u20136 short, plain sentences, most important first.',
    'Then list EVERY distinct thing visible in this place apart from the characters \u2014 furniture, ' +
      'fixtures, toys, books, plants, pictures on the walls, lamps, rugs, small props \u2014 each as a ' +
      'short name with its colour and where it is (e.g. "yellow mushroom lamp on the right nightstand", ' +
      '"stack of three picture books on the floor by the bed"). This becomes the closed list of what ' +
      'this place contains. At most 25.',
    'Return JSON only: {"layout":"...","items":["...","..."]}',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Write down exactly what each character wears in a picture (to lock a scene's clothes). */
export function buildOutfitPrompt(characters: string[]): string {
  return [
    'This picture-book illustration starts a scene. Write down exactly what each character in it is ' +
      'wearing, so every other page of the scene can match it.',
    characters.length ? `Characters to describe (use these names): ${characters.join(', ')}.` : '',
    'For each character give: every garment (top, bottom or dress, outer layer), its colour, pattern or ' +
      'print, sleeve and leg length, footwear or socks, and accessories (hair ties, clips, glasses, ' +
      'jewellery, hat, bag). Be specific ("pink long-sleeved pajama top with small white hearts").',
    'Return JSON only: {"outfits":"Name: ...; Name: ..."}',
  ]
    .filter(Boolean)
    .join('\n\n')
}
