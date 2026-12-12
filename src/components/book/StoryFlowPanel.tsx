'use client'

import { useState } from 'react'
import toast from 'react-hot-toast'
import { patchStoryScene } from '@/lib/db/dexie'
import { currentSignature, scanStoryFlow } from '@/lib/objects/client'
import { FLOW_VERSION } from '@/lib/objects/flow'
import type { Book, Page, StoryScene } from '@/lib/types'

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

function SceneRow({ book, scene, number }: { book: Book; scene: StoryScene; number: number }) {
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
        placeholder="Clothes, if not everyday (optional), e.g. Max in blue pajamas"
        aria-label={`Scene ${number} clothes`}
        className="mt-1.5 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-accent"
      />
      {scene.summary && <p className="mt-1 text-[11px] text-muted">{scene.summary}</p>}
    </div>
  )
}
