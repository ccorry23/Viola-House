'use client'

import { useState } from 'react'
import toast from 'react-hot-toast'
import { patchStoryScene } from '@/lib/db/dexie'
import {
  currentSignature,
  describeOutfits,
  describePlace,
  saveSceneOutfit,
  savePlace,
  scanStoryFlow,
  setPlaceFromPage,
} from '@/lib/objects/client'
import { FLOW_VERSION, placeKey, sceneKey } from '@/lib/objects/flow'
import type { Book, Page, StoryScene } from '@/lib/types'
import { useBlobUrl } from '@/lib/hooks/useBlobUrl'
import { ZoomableImage } from './ImageZoom'

/**
 * Story flow: where and when each page happens, read from the whole story in
 * order so pictures follow it instead of jumping back to an earlier place.
 * The author can fix a scene's place or time here, and move pages between
 * scenes from each page card.
 */
export function StoryFlowPanel({
  book,
  pages,
  canUseAI,
}: {
  book: Book
  pages: Page[]
  canUseAI: boolean
}) {
  const flow = book.storyFlow
  const [open, setOpen] = useState(true)
  const [busy, setBusy] = useState(false)
  const fits = flow && flow.pages.length === pages.length
  const stale = flow && flow.signature !== currentSignature(book, pages)

  async function reread() {
    if (
      flow?.edited &&
      !window.confirm('Read the story flow again? This replaces the scene changes you made.')
    )
      return
    setBusy(true)
    try {
      await scanStoryFlow(book.id, true)
      toast.success('Story flow updated')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not read the story flow')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-4 rounded-2xl border border-border bg-surface p-4">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 text-left"
      >
        <span>
          <span className="font-display text-base font-semibold">
            Story flow{' '}
            {fits && (
              <span className="text-sm font-normal text-muted">
                ({flow!.scenes.length} scene{flow!.scenes.length === 1 ? '' : 's'})
              </span>
            )}
          </span>
          <span className="mt-0.5 block text-sm text-muted">
            Where and when each page happens, read from the whole story, so the
            pictures follow it instead of jumping back to an earlier place. Fix a
            place or time here; move a page to another scene from its card below.
          </span>
        </span>
        <span className="shrink-0 text-sm text-muted">{open ? '▲' : '▼'}</span>
      </button>

      {open && (
        <div className="mt-3 space-y-3">
          {fits && flow!.edited && (flow!.version ?? 1) < FLOW_VERSION && (
            <p className="rounded-lg bg-accent-soft px-3 py-2 text-xs">
              New: the story read can now find each scene’s clothes and who is on
              each page. Read the flow again to get them (this replaces your scene
              changes).
            </p>
          )}
          {fits && stale && flow!.edited && (
            <p className="rounded-lg bg-[color:var(--warn)]/12 px-3 py-2 text-xs text-[color:var(--warn)]">
              Your story text changed since you adjusted these scenes. They’re still
              used; read the flow again if the story moved around a lot.
            </p>
          )}
          {!fits && (
            <p className="text-xs text-muted">
              {busy
                ? 'Reading your story…'
                : canUseAI
                  ? 'The flow appears here once your story has been read (it happens automatically).'
                  : 'Reading the story flow needs the AI helper (online).'}
            </p>
          )}
          {fits &&
            flow!.scenes.map((sc, i) => (
              <SceneRow
                key={`${sc.id}:${sc.setting}|${sc.time ?? ''}|${sc.clothing ?? ''}`}
                book={book}
                scene={sc}
                number={i + 1}
                pages={pages}
                canUseAI={canUseAI}
              />
            ))}
          <button
            onClick={reread}
            disabled={!canUseAI || busy || pages.length === 0}
            className="rounded-lg border border-border px-2.5 py-1 text-xs font-semibold hover:bg-surface-2 disabled:opacity-50"
          >
            {busy ? 'Reading…' : '↻ Read the story flow again'}
          </button>
        </div>
      )}
    </div>
  )
}

function SceneRow({
  book,
  scene,
  number,
  pages,
  canUseAI,
}: {
  book: Book
  scene: StoryScene
  number: number
  pages: Page[]
  canUseAI: boolean
}) {
  const [setting, setSetting] = useState(scene.setting)
  const [time, setTime] = useState(scene.time ?? '')
  const [clothing, setClothing] = useState(scene.clothing ?? '')
  const first = Math.min(...scene.pages) + 1
  const last = Math.max(...scene.pages) + 1
  return (
    <div className="rounded-xl border border-border bg-background p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs font-semibold">
          Scene {number} · {first === last ? `page ${first}` : `pages ${first}–${last}`}
        </p>
        {scene.characters?.length ? (
          <p className="text-[11px] text-muted">With {scene.characters.join(', ')}</p>
        ) : null}
      </div>
      <div className="mt-1.5 grid gap-1.5 sm:grid-cols-[1fr_12rem]">
        <input
          value={setting}
          onChange={(e) => setSetting(e.target.value)}
          onBlur={() => setting.trim() !== scene.setting && patchStoryScene(book.id, scene.id, { setting: setting.trim() })}
          placeholder="Where, e.g. the family kitchen at home"
          aria-label={`Scene ${number} place`}
          className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm outline-none focus:border-accent"
        />
        <input
          value={time}
          onChange={(e) => setTime(e.target.value)}
          onBlur={() => time.trim() !== (scene.time ?? '') && patchStoryScene(book.id, scene.id, { time: time.trim() })}
          placeholder="When, e.g. evening"
          aria-label={`Scene ${number} time`}
          className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm outline-none focus:border-accent"
        />
      </div>
      <input
        value={clothing}
        onChange={(e) => setClothing(e.target.value)}
        onBlur={() => clothing.trim() !== (scene.clothing ?? '') && patchStoryScene(book.id, scene.id, { clothing: clothing.trim() })}
        placeholder="Clothes the story calls for (optional, guides the first picture), e.g. Max in blue pajamas"
        aria-label={`Scene ${number} clothes`}
        className="mt-1.5 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-accent"
      />
      {scene.summary && <p className="mt-1 text-[11px] text-muted">{scene.summary}</p>}
      <OutfitLock
        key={outfitVersion(book, scene)}
        book={book}
        scene={scene}
        number={number}
        pages={pages}
        canUseAI={canUseAI}
      />
      <PlaceLook
        key={placeVersion(book, scene)}
        book={book}
        scene={scene}
        number={number}
        pages={pages}
        canUseAI={canUseAI}
      />
    </div>
  )
}

/**
 * The locked look of the scene's place: its reference picture (the first page
 * painted there, or one the author picks) and its written layout. Scenes set
 * in the same place share one look; it's shown on the first of them.
 */
function PlaceLook({
  book,
  scene,
  number,
  pages,
  canUseAI,
}: {
  book: Book
  scene: StoryScene
  number: number
  pages: Page[]
  canUseAI: boolean
}) {
  const flow = book.storyFlow!
  const key = placeKey(scene.setting)
  const place = (book.places ?? []).find((p) => placeKey(p.name) === key)
  const url = useBlobUrl(place?.image)
  const [layout, setLayout] = useState(place?.layout ?? '')
  const [items, setItems] = useState((place?.items ?? []).join('\n'))
  const [busy, setBusy] = useState(false)
  if (!key) return null

  const sameScenes = flow.scenes.filter((sc) => placeKey(sc.setting) === key)
  const firstNumber = flow.scenes.indexOf(sameScenes[0]) + 1
  if (sameScenes[0]?.id !== scene.id) {
    return (
      <p className="mt-1.5 text-[11px] text-muted">
        Same place as scene {firstNumber}, so it uses that scene’s look.
      </p>
    )
  }
  const placePages = sameScenes.flatMap((sc) => sc.pages)
  const pictured = pages
    .filter((p) => placePages.includes(p.index) && p.image)
    .sort((a, b) => a.index - b.index)

  async function choosePage(index: number) {
    setBusy(true)
    try {
      await setPlaceFromPage(book.id, scene.setting, index)
      toast.success(`Page ${index + 1} is now how this place looks`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not use that page')
    } finally {
      setBusy(false)
    }
  }

  async function upload(file: File | undefined) {
    if (!file?.type.startsWith('image/')) return
    setBusy(true)
    try {
      const described =
        !place?.edited && canUseAI ? await describePlace(scene.setting, file, []).catch(() => null) : null
      await savePlace(book.id, scene.setting, {
        image: file,
        source: 'upload',
        fromPage: undefined,
        ...(described ? { layout: described.layout || place?.layout || '', items: described.items } : {}),
      })
      toast.success('Picture added as this place’s look')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-2 flex gap-3 rounded-lg border border-dashed border-border p-2">
      <div className="h-20 w-20 shrink-0 overflow-hidden rounded-md bg-surface-2">
        {url ? (
          <ZoomableImage src={url} alt={`${scene.setting} look`} label={scene.setting} />
        ) : (
          <div className="flex h-full items-center justify-center px-1 text-center text-[10px] text-muted">
            Set by the first page painted here
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold">
          How this place looks{' '}
          <span className="font-normal text-muted">
            {place?.image
              ? place.source === 'upload'
                ? '(your picture)'
                : `(from page ${(place.fromPage ?? 0) + 1})`
              : ''}
          </span>
        </p>
        <textarea
          value={layout}
          onChange={(e) => setLayout(e.target.value)}
          onBlur={() =>
            layout.trim() !== (place?.layout ?? '') &&
            savePlace(book.id, scene.setting, { layout: layout.trim(), edited: true })
          }
          rows={2}
          placeholder="Written down from the first picture: what’s where, sizes, colours, textures. You can edit it."
          aria-label={`Scene ${number} place layout`}
          className="mt-1 w-full resize-y rounded-md border border-border bg-background px-2 py-1 text-[11px] leading-snug outline-none focus:border-accent"
        />
        <p className="mt-1.5 text-[11px] font-semibold">
          Only these things appear here{' '}
          <span className="font-normal text-muted">
            (nothing new unless the page’s text brings it in; one per line)
          </span>
        </p>
        <textarea
          value={items}
          onChange={(e) => setItems(e.target.value)}
          onBlur={() => {
            const list = items
              .split('\n')
              .map((i) => i.trim())
              .filter(Boolean)
            if (list.join('|') !== (place?.items ?? []).join('|'))
              savePlace(book.id, scene.setting, { items: list, edited: true })
          }}
          rows={3}
          placeholder="Listed automatically from the first picture painted here."
          aria-label={`Scene ${number} place items`}
          className="mt-1 w-full resize-y rounded-md border border-border bg-background px-2 py-1 text-[11px] leading-snug outline-none focus:border-accent"
        />
        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
          {pictured.length > 0 && (
            <select
              value=""
              disabled={busy || !canUseAI}
              onChange={(e) => e.target.value && choosePage(Number(e.target.value))}
              aria-label={`Scene ${number} choose look from a page`}
              className="rounded-md border border-border bg-background px-1.5 py-0.5"
            >
              <option value="">{busy ? 'Updating…' : 'Use a different page as the look…'}</option>
              {pictured.map((p) => (
                <option key={p.id} value={p.index}>
                  Page {p.index + 1}
                </option>
              ))}
            </select>
          )}
          <label className="cursor-pointer rounded-md border border-border px-1.5 py-0.5 font-semibold hover:bg-surface-2">
            ↑ Upload
            <input
              type="file"
              accept="image/*"
              className="hidden"
              disabled={busy}
              onChange={(e) => {
                upload(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </label>
        </div>
      </div>
    </div>
  )
}

/** Changes whenever the scene's place gets a new look, layout or list, so the
 *  place section re-reads it (fresh text boxes) instead of keeping stale text. */
function placeVersion(book: Book, scene: StoryScene): string {
  const key = placeKey(scene.setting)
  const p = (book.places ?? []).find((x) => placeKey(x.name) === key)
  if (!p) return `none:${key}`
  return [p.id, p.fromPage ?? 'u', p.layout.length, p.layout.slice(0, 24), (p.items ?? []).join('|').length, p.image?.size ?? 0].join(':')
}

function outfitVersion(book: Book, scene: StoryScene): string {
  const o = (book.sceneOutfits ?? []).find((x) => x.key === sceneKey(scene))
  return o ? [o.key, o.fromPage, o.outfits.length, o.outfits.slice(0, 24), o.image?.size ?? 0].join(':') : `none:${scene.id}`
}

/**
 * What everyone wears in this scene, locked from the scene's first painted
 * page (or one the author picks), so clothes stay identical on every page.
 */
function OutfitLock({
  book,
  scene,
  number,
  pages,
  canUseAI,
}: {
  book: Book
  scene: StoryScene
  number: number
  pages: Page[]
  canUseAI: boolean
}) {
  const key = sceneKey(scene)
  const outfit = (book.sceneOutfits ?? []).find((o) => o.key === key)
  const [text, setText] = useState(outfit?.outfits ?? '')
  const [busy, setBusy] = useState(false)
  const pictured = pages
    .filter((p) => scene.pages.includes(p.index) && p.image)
    .sort((a, b) => a.index - b.index)

  async function fromPage(index: number) {
    const page = pages.find((p) => p.index === index)
    if (!page?.image) return
    setBusy(true)
    try {
      const characters = [...new Set([...(book.storyFlow?.pages[index]?.characters ?? []), ...(scene.characters ?? [])])]
      const outfits = await describeOutfits(page.image, characters)
      await saveSceneOutfit(book.id, key, { outfits, fromPage: index, image: page.image, edited: false })
      toast.success(`Clothes for this scene now follow page ${index + 1}`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not read the clothes')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-2 rounded-lg border border-dashed border-border p-2">
      <p className="text-[11px] font-semibold">
        Clothes locked for this scene{' '}
        <span className="font-normal text-muted">
          {outfit ? `(from page ${outfit.fromPage + 1}${outfit.edited ? ', edited' : ''})` : ''}
        </span>
      </p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() =>
          text.trim() !== (outfit?.outfits ?? '') &&
          saveSceneOutfit(book.id, key, {
            outfits: text.trim(),
            edited: true,
            ...(outfit ? {} : { fromPage: Math.min(...scene.pages) }),
          })
        }
        rows={2}
        placeholder="Written down from the first page painted in this scene, e.g. Rosie: pink pajamas with white hearts, purple fuzzy socks"
        aria-label={`Scene ${number} locked clothes`}
        className="mt-1 w-full resize-y rounded-md border border-border bg-background px-2 py-1 text-[11px] leading-snug outline-none focus:border-accent"
      />
      {pictured.length > 0 && (
        <select
          value=""
          disabled={busy || !canUseAI}
          onChange={(e) => e.target.value && fromPage(Number(e.target.value))}
          aria-label={`Scene ${number} take clothes from a page`}
          className="mt-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-[11px]"
        >
          <option value="">{busy ? 'Reading the clothes…' : 'Take the clothes from a page…'}</option>
          {pictured.map((p) => (
            <option key={p.id} value={p.index}>
              Page {p.index + 1}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}
