import {
  COVER_OBJECT_RULE,
  objectClause,
  type ObjectPromptInput,
} from '@/lib/objects/match'
import { outfitClause, placeClause, storyContextClause, type StoryContext } from '@/lib/objects/flow'

/**
 * Prompt construction for page illustrations and the character reference sheet.
 * A single locked style descriptor + character description is applied to every
 * page so the art stays consistent across the book.
 */

export interface StylePromptInput {
  descriptor: string
  palette: string
  characters: string
}

const BASE_STYLE =
  'Professional children\'s picture-book illustration. Full-bleed art that fills the whole frame. ' +
  'No text, no words, no letters, no captions, no page numbers anywhere in the image. ' +
  'Warm, friendly, age-appropriate for young children.'

// Print-safe framing. The page edges are trimmed during printing, so important
// content must sit inside a safe area — but the art must still bleed to the
// edges (KDP rejects white borders), so this asks for a central safe zone, not
// a margin/frame. "Middle ~88%" is a light buffer ("just enough"), a bit more
// than KDP's minimum safe zone, without shrinking the art into a small box.
const SAFE_FRAMING =
  'Print framing: the illustration must still fill the entire frame edge to edge (full bleed — ' +
  'no borders, frames, vignettes, or blank margins), but keep every important element — characters, ' +
  'faces, and key objects — within the central safe area, roughly the middle 88% of the image, ' +
  'comfortably clear of all four outer edges. Let only background extend into the outer edges; never ' +
  'place anything important right against the top, bottom, or sides, because the edges get trimmed.'

// Characters the page is about must actually be seen: the story's emotion
// lives in their faces, and a cropped or turned-away hero loses the moment.
const CHARACTER_FRAMING =
  'Every character this moment is about must be clearly visible and the focus of the picture: ' +
  'their whole head and face inside the frame (never cropped by an edge, cut off at the eyes, or ' +
  'hidden behind an object or another character), facing the viewer or in three-quarter view (not ' +
  'from behind), and large enough that their facial expression reads at a glance, with every face in ' +
  'the UPPER three quarters of the picture (the bottom quarter is covered by the story text). Show the feeling ' +
  'the text describes clearly on their face and in their body language, and make it MATCH the text: ' +
  'an angry or sad moment shows an angry or sad face, never a smile. (Scene composition notes, if any, ' +
  'take priority.)'

// Rules every picture in a children's book should follow — the common ways AI
// art goes wrong that parents notice, plus anything that could get a book
// rejected (trademarks). The after-painting check looks for the same things.
const NO_STRAY_MARKS =
  'Absolutely no writing anywhere in the picture: no letters, words or gibberish lettering on signs, ' +
  'shirts, books, screens or packaging (leave them blank or use simple shapes); no artist signature, ' +
  'watermark or stamp; no logos, brand names or trademarks; and no characters from other books, ' +
  'films, TV shows or games.'
const ANATOMY =
  'Draw bodies correctly: every hand has exactly four fingers and a thumb (five digits), no extra, ' +
  'missing or merged fingers; two arms and two legs per person; no extra or missing limbs; natural, ' +
  'comfortable poses with no melted or twisted body parts. Animal and creature characters (a dog, a ' +
  'dragon, a moose) keep their own natural body shape and number of legs, paws, wings or tails, and ' +
  'the same size, colours and markings on every page as in their reference picture — they may act ' +
  'and show feelings like people, but their bodies do not turn human unless the story says so.'
const SAFE_BEHAVIOUR =
  'Model safe behaviour for young readers: helmets on bikes and scooters, car seats or seatbelts in ' +
  'cars, a grown-up nearby around water and roads. Nothing frightening, violent or unsafe shown as ' +
  'normal or fun. Play equipment, doors and paths must stay usable: never put a fence, gate, railing ' +
  'or barrier across the way from the stairs or platform into a slide, across a doorway, or across a ' +
  'path a character is using (railings along the sides are fine). Silly, clearly make-believe moments ' +
  'the story calls for are fine and should look fun \u2014 a dog driving a school bus, a moose in a ' +
  'bathtub \u2014 as long as they stay gentle and nobody is shown getting hurt; everyday real-life ' +
  'scenes still follow the safety rules above.'

// Page-only: vary the shots across the book so pages don't look like one
// picture repeated. CHARACTER_FRAMING still decides where faces go.
const SHOT_VARIETY =
  'Choose a camera view that suits this moment and differs from the page before, so the book has a ' +
  'varied mix: close-ups for big feelings, medium shots for action and talking, and wide shots that ' +
  'show the whole place for arrivals, scene changes and big moments; vary the angle too (eye level, a ' +
  'little from above, low and looking up). Faces still stay visible and in the upper three quarters.'

// Page-only: the scene must agree with the text in who is there and when.
const SCENE_MATCHES_TEXT =
  'Show exactly the characters this moment needs: every character the text says is present is in ' +
  'the picture (someone only remembered or missed is not), each named character appears exactly ONCE (never two copies of the same character), and ' +
  'no extra prominent people or animals the text does not call for (small background figures are fine ' +
  'when the setting needs them, like a crowd at a game). Match the time of day, season and weather the ' +
  'text states or clearly implies: night is dark, a rainy day is wet and grey, winter is cold.'

// Interior pages carry story text over the bottom of the page (on a soft scrim),
// so keep the lower strip calm and free of anything the reader must see.
const PAGE_TEXT_AREA =
  'Keep the bottom quarter of the scene calm and simple (floor, grass, table top, soft background) — ' +
  'no faces, hands doing something important, or key detail there — because the story text is ' +
  'printed over the bottom of the page.'

// Covers: despite the no-text rule the model sometimes renders a title; if it
// does, it must stay clear of the edges so it can't be clipped at trim.
// Base style for a cover whose title is lettered into the art: the same as
// BASE_STYLE but without the "no text" ban (the title is the one allowed text).
const BASE_STYLE_LETTERED_COVER =
  'Professional children\'s picture-book illustration. Full-bleed art that fills the whole frame. ' +
  'Warm, friendly, age-appropriate for young children.'

/** Fun, bubbly title lettering painted into the cover, spelled exactly and kept clear of the edges. */
function titleLettering(title: string): string {
  return (
    `Letter the book's title right into the illustration as part of the art: "${title.trim()}". ` +
    'Spell it EXACTLY as written here \u2014 every letter, apostrophe and space, nothing added or ' +
    'left out, no other words anywhere (no author name, no tagline, no signature). Make it a bubbly, ' +
    'playful picture-book title: big chunky rounded letters with a little bounce, bright colours from ' +
    'the palette, a soft outline and gentle shadow so it pops against the art, easy for a child to ' +
    'read. Put it in the upper part of the cover, fully inside the frame with generous space from ' +
    'every edge \u2014 at least a tenth of the width away from the left and right sides and the top ' +
    '\u2014 and do not cover any character\u2019s face. Keep the lower part of the cover free of text.'
  )
}

/** Pages: the cover's title lettering is not part of the art to copy. */
export const IGNORE_COVER_TITLE =
  'The cover image includes the book\u2019s title lettering: that is NOT part of the art \u2014 never ' +
  'copy it or draw any words, letters or title on this page.'

const COVER_SAFE_TEXT =
  'If any title or lettering appears, keep it well inside the top and side safe area, never touching ' +
  'the edges, so it cannot be clipped when the cover is trimmed.'

function styleClause({ descriptor, palette, characters }: StylePromptInput): string {
  const bits: string[] = []
  if (descriptor.trim()) bits.push(`Art style: ${descriptor.trim()}.`)
  if (palette.trim()) bits.push(`Color palette: ${palette.trim()}.`)
  if (characters.trim()) bits.push(`Recurring characters: ${characters.trim()}.`)
  return bits.join(' ')
}

/** Optional extras for a page: story objects, scene notes, and fixes to stress. */
export interface PageExtras {
  objects?: ObjectPromptInput[]
  /** The author's scene-composition note for this page. */
  sceneNote?: string
  /** On a retry: what the previous attempt got wrong, to get right this time. */
  emphasis?: string[]
  /** Whether the cover is the first reference image (true for every AI page). */
  hasCover?: boolean
  /** Where this page sits in the story (scene, setting, what to show). */
  story?: StoryContext
  /** The previous page of the same scene is sent as a reference picture. */
  hasPreviousPage?: boolean
  /** The place this page is set in (locked layout), and whether its
   *  reference picture is sent (after the previous page). */
  place?: { name: string; layout: string; items?: string[] }
  hasPlaceImage?: boolean
  /** The cover (image 1) has the title lettered in; pages must not copy it. */
  coverHasTitle?: boolean
  /** The scene's locked outfits, and whether their reference picture is sent
   *  (after the place picture). */
  outfits?: string
  hasOutfitImage?: boolean
}

// The cover sets the look, not the location: without this the model copies
// the cover's background (the park) onto pages set somewhere else.
const COVER_STYLE_ONLY =
  'Use the cover ONLY for the art style, colour palette and how the characters look \u2014 do not copy ' +
  'its background or setting unless this page happens in that same place.'

/**
 * Prompt for one page's illustration, given the page's story text and the
 * names of any character reference images supplied alongside the cover.
 * Reference images are numbered in the order the route sends them: cover,
 * then characters, then story objects.
 */
export function buildPagePrompt(
  style: StylePromptInput,
  pageText: string,
  castNames: string[] = [],
  extras: PageExtras = {}
): string {
  const names = castNames.map((n) => n.trim()).filter(Boolean)
  const hasCover = extras.hasCover !== false
  const objects = extras.objects ?? []
  const firstCast = hasCover ? 2 : 1
  const previousRef = extras.hasPreviousPage ? firstCast + names.length : undefined
  const placeRef = extras.hasPlaceImage
    ? firstCast + names.length + (extras.hasPreviousPage ? 1 : 0)
    : undefined
  const outfitRef = extras.hasOutfitImage
    ? firstCast + names.length + (extras.hasPreviousPage ? 1 : 0) + (extras.hasPlaceImage ? 1 : 0)
    : undefined
  const firstObject =
    firstCast +
    names.length +
    (extras.hasPreviousPage ? 1 : 0) +
    (extras.hasPlaceImage ? 1 : 0) +
    (extras.hasOutfitImage ? 1 : 0)

  const referenceClause = names.length
    ? `You are given reference images. ${hasCover ? 'The FIRST image is the book cover — match its overall art style and color palette. ' : ''}${
        names.length > 1
          ? `Images ${firstCast}–${firstCast + names.length - 1} are reference pictures of these recurring characters, in order: ${names.join(', ')}.`
          : `Image ${firstCast} is the reference picture of the recurring character ${names[0]}.`
      } Whenever one of these characters appears in the scene, draw them to look exactly like their reference picture — the same face, hair, skin tone, colors and body proportions, and their usual outfit from the reference unless the story flow says this scene calls for different clothes (pajamas at bedtime, a coat in the snow). Within one scene, clothes stay the same. Keep any character also shown on the cover consistent with the cover.`
    : 'Match the cover image provided: keep the same characters (identical faces, colors, proportions, and clothing), the same art style, and the same palette.'
  const story = extras.story ? storyContextClause(extras.story, previousRef) : ''

  const note = extras.sceneNote?.trim()
  const fixes = (extras.emphasis ?? []).map((f) => f.trim()).filter(Boolean)
  return [
    BASE_STYLE,
    styleClause(style),
    `Illustrate this moment from the story: "${pageText.trim()}"`,
    story,
    extras.place ? placeClause(extras.place, placeRef) : '',
    extras.outfits?.trim() ? outfitClause(extras.outfits, outfitRef) : '',
    note ? `Scene composition (follow exactly): ${note.replace(/[.!?]*$/, '.')}` : '',
    referenceClause,
    hasCover ? COVER_STYLE_ONLY : '',
    hasCover && extras.coverHasTitle ? IGNORE_COVER_TITLE : '',
    CHARACTER_FRAMING,
    note ? '' : SHOT_VARIETY,
    SCENE_MATCHES_TEXT,
    objectClause(objects, firstObject),
    hasCover ? COVER_OBJECT_RULE : '',
    fixes.length
      ? `IMPORTANT — a previous attempt at this page got these wrong; this time make sure: ${fixes.join(' ')}`
      : '',
    NO_STRAY_MARKS,
    ANATOMY,
    SAFE_BEHAVIOUR,
    SAFE_FRAMING,
    PAGE_TEXT_AREA,
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * Prompt for a single recurring character's reference portrait. Generated in
 * the book's style (matched to the cover, if supplied) so the character sits
 * naturally alongside the rest of the art, then reused as its own anchor.
 */
export function buildCharacterPrompt(
  style: StylePromptInput,
  name: string,
  description: string
): string {
  const who = [name.trim(), description.trim()].filter(Boolean).join(' — ')
  return [
    BASE_STYLE,
    styleClause(style),
    `Create a clear full-body character reference of: ${who}.`,
    'Center the character on a simple, plain background, facing the viewer, ' +
      'the whole body visible — this is a reference sheet for keeping the ' +
      'character consistent across the book.',
    'If a cover image is provided, match its art style and palette exactly.',
    NO_STRAY_MARKS,
    ANATOMY,
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * Prompt for refining an existing page illustration: keep the picture as the
 * starting point and apply only the specific change the author asked for,
 * preserving everything else. The current image is passed to the model as the
 * input to edit.
 */
export function buildRefinePrompt(
  style: StylePromptInput,
  instruction: string,
  objects: ObjectPromptInput[] = [],
  /** Editing a cover with a lettered title: keep it exactly. */
  keepTitle?: string
): string {
  return [
    keepTitle ? BASE_STYLE_LETTERED_COVER : BASE_STYLE,
    styleClause(style),
    keepTitle
      ? `This cover has the title "${keepTitle.trim()}" lettered into it: keep that lettering exactly ` +
        '\u2014 the same words and spelling, style, colours and position, clear of the edges \u2014 ' +
        'unless the change asked for is about the title. Add no other text.'
      : '',
    'Here is an existing illustration (image 1). Use it as the starting point and make ' +
      `only this change: "${instruction.trim()}".`,
    objectClause(objects, 2),
    'Preserve everything else exactly — the same characters (identical faces, ' +
      'colors, proportions, and clothing), the same composition, the same art ' +
      'style, and the same palette. Edit the provided image; do not redraw it ' +
      'from scratch.',
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * Prompt for the book's cover — the first image the author dials in. It sets the
 * look for the whole book and is reused as the style/character reference on
 * every page.
 */
export function buildReferencePrompt(
  style: StylePromptInput,
  opts: { title?: string; paintTitle?: boolean; emphasis?: string[] } = {}
): string {
  const lettered = Boolean(opts.paintTitle && opts.title?.trim())
  const fixes = (opts.emphasis ?? []).map((f) => f.trim()).filter(Boolean)
  return [
    lettered ? BASE_STYLE_LETTERED_COVER : BASE_STYLE,
    styleClause(style),
    'Create the front cover illustration for this book: a warm, inviting full-bleed ' +
      'scene featuring the main character(s) prominently and capturing the story\'s ' +
      'mood, clearly and consistently designed so the same characters and style can ' +
      'be carried across every page of the book.',
    lettered ? titleLettering(opts.title!) : '',
    fixes.length
      ? `IMPORTANT \u2014 a previous attempt got this wrong; this time make sure: ${fixes.join(' ')}`
      : '',
    'No artist signature, watermark, logos, brand names or characters from other books, films or games.',
    ANATOMY,
    SAFE_BEHAVIOUR,
    SAFE_FRAMING,
    lettered ? '' : COVER_SAFE_TEXT,
  ]
    .filter(Boolean)
    .join(' ')
}
