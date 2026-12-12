'use client'

import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import {
  addStoryObject,
  mergeStoryObjects,
  patchBook,
  patchStoryObject,
  removeStoryObject,
  setStoryObjectImage,
  undoStoryObjectImage,
} from '@/lib/db/dexie'
import { useBlobUrl } from '@/lib/hooks/useBlobUrl'
import { objectsForPage } from '@/lib/objects/match'
import {
  cropToBlob,
  fixObjectOnAllPages,
  flowNeedsRead,
  pagesWithObject,
  scanIsCurrent,
  scanStory,
} from '@/lib/objects/client'
import { TRIM_SIZES } from '@/lib/kdp/constants'
import type { Book, Page, StoryObject } from '@/lib/types'
import { cn } from '@/lib/cn'

/**
 * Story objects & places: recurring props, settings, vehicles and buildings
 * that must look the same on every page. The registry fills itself — the
 * story is scanned whenever its pages change, cover objects get a reference
 * picture cropped automatically — and the author only reviews: confirm, edit,
 * merge duplicates, delete, or add an optional "must not" rule.
 */
export function StoryObjectsPanel({
  book,
  pages,
  canUseAI,
}: {
  book: Book
  pages: Page[]
  canUseAI: boolean
}) {
  const objects = book.objects ?? []
  const current = scanIsCurrent(book, pages)
  const [scanning, setScanning] = useState(false)
  const [open, setOpen] = useState(true)
  const inFlight = useRef(false)
  const suggested = objects.filter((o) => o.suggested).length

  async function scan(manual: boolean) {
    if (inFlight.current) return
    inFlight.current = true
    setScanning(true)
    try {
      const added = await scanStory(book.id)
      if (manual || added > 0) {
        toast.success(
          added > 0
            ? `Found ${added} story object${added > 1 ? 's' : ''} to review`
            : 'Story objects are up to date'
        )
      }
    } catch (e) {
      if (manual) toast.error(e instanceof Error ? e.message : 'Could not scan the story')
    } finally {
      inFlight.current = false
      setScanning(false)
    }
  }

  // Scan automatically whenever the pages (or the cover) change. Debounced so
  // a burst of edits triggers one scan; the scan itself is a cheap text call.
  const needsFlow = flowNeedsRead(book)
  useEffect(() => {
    if (!canUseAI || (current && !needsFlow) || pages.length === 0) return
    const t = setTimeout(() => scan(false), 800)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canUseAI, current, needsFlow, pages.length])

  const pagesFor = (o: StoryObject) =>
    pages.filter((p) => objectsForPage([o], p, current).length > 0)

  return (
    <div className="mt-4 rounded-2xl border border-border bg-surface p-4">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 text-left"
      >
        <span>
          <span className="font-display text-base font-semibold">
            Story objects &amp; places{' '}
            {objects.length > 0 && (
              <span className="text-sm font-normal text-muted">({objects.length})</span>
            )}
          </span>
          <span className="mt-0.5 block text-sm text-muted">
            Props and places that show up on several pages (a slide, a treehouse,
            the kitchen). We find them automatically and keep them looking the
            same on every page, just like your characters.
          </span>
        </span>
        <span className="shrink-0 text-sm text-muted">{open ? '▲' : '▼'}</span>
      </button>

      {open && (
        <div className="mt-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={cn(
                'rounded-full px-2.5 py-1 font-semibold',
                scanning
                  ? 'bg-accent-soft text-accent'
                  : suggested
                    ? 'bg-[color:var(--warn)]/12 text-[color:var(--warn)]'
                    : 'bg-surface-2 text-muted'
              )}
            >
              {scanning
                ? 'Reading your story…'
                : !canUseAI && !current
                  ? 'Automatic scan needs the AI helper (online)'
                  : suggested
                    ? `${suggested} new suggestion${suggested > 1 ? 's' : ''} to review`
                    : objects.length
                      ? '✓ Up to date with your story'
                      : current
                        ? 'No recurring objects found'
                        : 'Not scanned yet'}
            </span>
            <button
              onClick={() => scan(true)}
              disabled={!canUseAI || scanning || pages.length === 0}
              className="rounded-lg border border-border px-2.5 py-1 font-semibold hover:bg-surface-2 disabled:opacity-50"
            >
              ↻ Scan again
            </button>
            <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-muted">
              <input
                type="checkbox"
                checked={book.autoFixObjects !== false}
                onChange={(e) => patchBook(book.id, { autoFixObjects: e.target.checked })}
                className="h-3.5 w-3.5 accent-[color:var(--accent)]"
              />
              Auto-fix pages that fail the check (up to 2 retries, each one another picture)
            </label>
          </div>

          {suggested > 0 && (
            <p className="mt-2 text-xs text-muted">
              Suggestions are already used when painting. Give each a quick look:
              fix the description if it’s wrong, confirm it, or delete it.
            </p>
          )}

          {objects.length > 0 && (
            <div className="mt-3 space-y-3">
              {objects.map((o) => (
                <ObjectCard
                  key={`${o.id}:${o.name}|${o.description}|${(o.mustNot ?? []).join('|')}|${(o.aliases ?? []).join('|')}`}
                  book={book}
                  object={o}
                  others={objects.filter((x) => x.id !== o.id)}
                  pages={pages}
                  onPages={pagesFor(o)}
                  canFix={canUseAI}
                />
              ))}
            </div>
          )}
          <button
            onClick={() => addStoryObject(book.id)}
            className="mt-3 rounded-xl border border-border px-3.5 py-2 text-sm font-semibold hover:bg-surface-2"
          >
            + Add an object or place
          </button>
        </div>
      )}
    </div>
  )
}

function ObjectCard({
  book,
  object,
  others,
  pages,
  onPages,
  canFix,
}: {
  book: Book
  object: StoryObject
  others: StoryObject[]
  pages: Page[]
  onPages: Page[]
  canFix: boolean
}) {
  const [name, setName] = useState(object.name)
  const [aliases, setAliases] = useState((object.aliases ?? []).join(', '))
  const [description, setDescription] = useState(object.description)
  const [rules, setRules] = useState((object.mustNot ?? []).join('\n'))
  const [rulesOpen, setRulesOpen] = useState((object.mustNot ?? []).length > 0)
  const [picking, setPicking] = useState(false)
  const [comparing, setComparing] = useState(false)
  const [fixOpen, setFixOpen] = useState(false)
  const [fixText, setFixText] = useState('')
  const [remember, setRemember] = useState(true)
  const [fixing, setFixing] = useState<string | null>(null)
  const fixTargets = pagesWithObject(book, pages, object.id)

  async function fixAll() {
    const n = fixTargets.length
    if (!fixText.trim() || !n) return
    if (
      !window.confirm(
        `Change this on ${n} page${n > 1 ? 's' : ''}? Each one is edited (about 7¢ each, ~$${(n * 0.07).toFixed(2)} in total), keeping everything else. Every page keeps an Undo.`
      )
    )
      return
    try {
      const res = await fixObjectOnAllPages(book.id, object.id, fixText, {
        remember,
        onProgress: (done, total) => setFixing(done < total ? `Fixing page ${done + 1} of ${total}…` : 'Finishing…'),
      })
      toast.success(
        `Fixed ${res.fixed} page${res.fixed === 1 ? '' : 's'}` + (res.failed ? ` · ${res.failed} couldn’t be changed` : '')
      )
      setFixOpen(false)
      setFixText('')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not fix the pages')
    } finally {
      setFixing(null)
    }
  }
  const url = useBlobUrl(object.image)

  const save = (patch: Parameters<typeof patchStoryObject>[2]) =>
    patchStoryObject(book.id, object.id, patch)

  async function upload(file: File | undefined) {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      toast.error('Please choose an image file')
      return
    }
    await setStoryObjectImage(book.id, object.id, file, 'upload')
    toast.success('Reference picture added')
  }

  return (
    <div
      className={cn(
        'rounded-xl border bg-background p-3',
        object.suggested ? 'border-[color:var(--warn)]' : 'border-border'
      )}
    >
      <div className="flex gap-3">
        <div className="flex w-16 shrink-0 flex-col items-center gap-1 sm:w-24">
          <div className="flex h-16 w-16 items-center sm:h-24 sm:w-24 justify-center overflow-hidden rounded-lg border border-border bg-surface-2">
            {url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={url} alt={name || 'Story object'} className="h-full w-full object-contain" />
            ) : (
              <span className="px-1 text-center text-[11px] text-muted">No picture yet</span>
            )}
          </div>
          {object.image && (
            <span className="text-[10px] text-muted">
              {object.imageSource === 'cover-auto'
                ? 'From the cover'
                : object.imageSource === 'upload'
                  ? 'Uploaded'
                  : 'Cropped'}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-center gap-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => name.trim() !== object.name && save({ name: name.trim() })}
              placeholder="Name, e.g. spiral tube slide"
              aria-label="Object name"
              className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm font-semibold outline-none focus:border-accent"
            />
            {object.suggested && (
              <span className="shrink-0 rounded-full bg-[color:var(--warn)]/12 px-2 py-0.5 text-[10px] font-semibold text-[color:var(--warn)]">
                Suggested
              </span>
            )}
          </div>
          <input
            value={aliases}
            onChange={(e) => setAliases(e.target.value)}
            onBlur={() =>
              save({
                aliases: aliases
                  .split(',')
                  .map((a) => a.trim())
                  .filter(Boolean),
              })
            }
            placeholder="Other words the story uses (comma separated), e.g. slide, the tube"
            aria-label="Other names"
            className="w-full rounded-lg border border-border bg-background px-2.5 py-1 text-xs outline-none focus:border-accent"
          />
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            onBlur={() => description.trim() !== object.description && save({ description: description.trim() })}
            rows={3}
            placeholder="How it always looks: shape, size, colour, material, open or enclosed, how characters use it"
            aria-label="Locked description"
            className="w-full resize-y rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs leading-relaxed outline-none focus:border-accent"
          />
          {rulesOpen ? (
            <textarea
              value={rules}
              onChange={(e) => setRules(e.target.value)}
              onBlur={() =>
                save({
                  mustNot: rules
                    .split('\n')
                    .map((r) => r.trim())
                    .filter(Boolean),
                })
              }
              rows={2}
              placeholder={'Must NOT (one per line), e.g. child never rides on top of the tube'}
              aria-label="Must not rules"
              className="w-full resize-y rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-accent"
            />
          ) : (
            <button
              onClick={() => setRulesOpen(true)}
              className="text-xs font-semibold text-accent underline"
            >
              + Add a “must not” rule (optional)
            </button>
          )}
          <p className="text-[11px] text-muted">
            {onPages.length
              ? `On page${onPages.length > 1 ? 's' : ''} ${onPages.map((p) => p.index + 1).join(', ')}`
              : 'Not matched to any page yet: add the words your story uses for it above.'}
          </p>
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap gap-2">
        {object.suggested && (
          <button
            onClick={() => save({ suggested: false })}
            className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg"
          >
            ✓ Looks right
          </button>
        )}
        <button
          onClick={() => setPicking(true)}
          className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-surface-2"
        >
          ✂ Pick from a picture
        </button>
        <label className="cursor-pointer rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-surface-2">
          ↑ Upload
          <input
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              upload(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </label>
        {(object.imageHistory?.length ?? 0) > 0 && (
          <button
            onClick={() => undoStoryObjectImage(book.id, object.id)}
            className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-surface-2"
          >
            ↩ Undo picture
          </button>
        )}
        {onPages.length > 1 && (
          <button
            onClick={() => setComparing((v) => !v)}
            className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-surface-2"
          >
            {comparing ? 'Hide pages' : `Compare ${onPages.length} pages`}
          </button>
        )}
        {others.length > 0 && (
          <select
            value=""
            onChange={(e) => {
              const into = others.find((o) => o.id === e.target.value)
              if (!into) return
              if (window.confirm(`Merge “${object.name || 'this'}” into “${into.name}”? “${into.name}” keeps its description.`)) {
                mergeStoryObjects(book.id, into.id, object.id)
                toast.success(`Merged into ${into.name}`)
              }
            }}
            aria-label="Merge into another object"
            className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs font-semibold"
          >
            <option value="">Same as… (merge)</option>
            {others.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name || 'Unnamed'}
              </option>
            ))}
          </select>
        )}
        <button
          onClick={() => removeStoryObject(book.id, object.id)}
          className="ml-auto rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-muted hover:bg-surface-2"
        >
          Delete
        </button>
      </div>

      {fixTargets.length > 0 && !fixOpen && (
        <button
          onClick={() => setFixOpen(true)}
          className="mt-2 text-xs font-semibold text-accent underline"
        >
          🔧 Fix something about it on all its pages ({fixTargets.length})
        </button>
      )}
      {fixOpen && (
        <div className="mt-2 rounded-lg border border-border bg-surface p-2.5">
          <label className="block text-xs font-semibold" htmlFor={`fix-${object.id}`}>
            How should it look on every page?
          </label>
          <input
            id={`fix-${object.id}`}
            value={fixText}
            onChange={(e) => setFixText(e.target.value)}
            disabled={fixing !== null}
            placeholder="e.g. The stairs lead straight into the slide, with no fence or gate at the top"
            className="mt-1 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-accent"
          />
          <label className="mt-1.5 flex cursor-pointer items-center gap-1.5 text-xs text-muted">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              disabled={fixing !== null}
              className="h-3.5 w-3.5 accent-[color:var(--accent)]"
            />
            Also add this to its description so new pages come out right
          </label>
          <p className="mt-1 text-[11px] text-muted">
            Edits only this part of the {fixTargets.length} picture{fixTargets.length > 1 ? 's' : ''} that
            show it (pages {fixTargets.map((p) => p.index + 1).join(', ')}); pictures you uploaded
            are left alone.
          </p>
          <div className="mt-2 flex items-center gap-2">
            <button
              onClick={fixAll}
              disabled={!canFix || !fixText.trim() || fixing !== null}
              className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg disabled:opacity-50"
            >
              {fixing ?? `Fix ${fixTargets.length} page${fixTargets.length > 1 ? 's' : ''}`}
            </button>
            {fixing === null && (
              <button
                onClick={() => setFixOpen(false)}
                className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-surface-2"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      )}

      {comparing && <CompareStrip book={book} pages={onPages} />}

      {picking && (
        <CropPicker
          book={book}
          pages={pages}
          onClose={() => setPicking(false)}
          onPick={async (blob) => {
            await setStoryObjectImage(book.id, object.id, blob, 'crop')
            setPicking(false)
            toast.success('Reference picture set')
          }}
        />
      )}
    </div>
  )
}

/** Every page with this object, side by side, so drift is easy to spot. */
function CompareStrip({ book, pages }: { book: Book; pages: Page[] }) {
  const trim = TRIM_SIZES[book.trimSize]
  return (
    <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
      {pages.map((p) => (
        <CompareThumb key={p.id} page={p} aspect={trim.w / trim.h} />
      ))}
    </div>
  )
}

function CompareThumb({ page, aspect }: { page: Page; aspect: number }) {
  const url = useBlobUrl(page.image)
  const flag = page.objectCheck?.status === 'flag'
  return (
    <a
      href={`#page-${page.index + 1}`}
      className={cn(
        'w-32 shrink-0 overflow-hidden rounded-lg border',
        flag ? 'border-[color:var(--warn)]' : 'border-border'
      )}
      title={flag ? page.objectCheck!.issues.join('\n') : `Page ${page.index + 1}`}
    >
      <div className="w-full bg-surface-2" style={{ aspectRatio: String(aspect) }}>
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt={`Page ${page.index + 1}`} className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full items-center justify-center text-[10px] text-muted">No picture</div>
        )}
      </div>
      <div className="px-1.5 py-0.5 text-[10px] text-muted">
        Page {page.index + 1}
        {page.objectCheck && (flag ? ' · ⚠ check' : ' · ✓')}
      </div>
    </a>
  )
}

/**
 * Choose a picture (the cover or any page), then drag a box around the object.
 * The cropped area becomes the object's reference picture.
 */
function CropPicker({
  book,
  pages,
  onClose,
  onPick,
}: {
  book: Book
  pages: Page[]
  onClose: () => void
  onPick: (blob: Blob) => void
}) {
  const sources: { key: string; label: string; blob: Blob }[] = []
  if (book.style.characterSheet) sources.push({ key: 'cover', label: 'Cover', blob: book.style.characterSheet })
  for (const p of pages) if (p.image) sources.push({ key: p.id, label: `Page ${p.index + 1}`, blob: p.image })
  const [sourceKey, setSourceKey] = useState(sources[0]?.key ?? '')
  const source = sources.find((s) => s.key === sourceKey)
  const url = useBlobUrl(source?.blob)
  // Selection in 0–1 fractions of the image: [x0, y0, x1, y1].
  const [sel, setSel] = useState<[number, number, number, number] | null>(null)
  const dragFrom = useRef<[number, number] | null>(null)
  const [saving, setSaving] = useState(false)

  const frac = (e: React.PointerEvent<HTMLDivElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect()
    return [
      Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
      Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
    ]
  }

  async function use(whole: boolean) {
    if (!source) return
    setSaving(true)
    try {
      if (whole || !sel) {
        onPick(source.blob)
        return
      }
      const [x0, y0, x1, y1] = sel
      onPick(await cropToBlob(source.blob, [y0 * 1000, x0 * 1000, y1 * 1000, x1 * 1000], 0))
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not crop')
    } finally {
      setSaving(false)
    }
  }

  const big = sel && sel[2] - sel[0] > 0.03 && sel[3] - sel[1] > 0.03

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Pick a reference picture"
    >
      <div className="max-h-full w-full max-w-xl overflow-y-auto rounded-2xl bg-surface p-4 shadow-xl">
        <h3 className="font-display text-base font-semibold">Pick the reference picture</h3>
        {sources.length === 0 ? (
          <p className="mt-2 text-sm text-muted">
            There are no pictures yet. Make your cover or a page first, or upload a picture instead.
          </p>
        ) : (
          <>
            <p className="mt-1 text-xs text-muted">
              Choose a picture, then drag a box around the object. Pick the picture
              where it looks the way it should on every page.
            </p>
            <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1">
              {sources.map((s) => (
                <SourceThumb
                  key={s.key}
                  label={s.label}
                  blob={s.blob}
                  active={s.key === sourceKey}
                  onClick={() => {
                    setSourceKey(s.key)
                    setSel(null)
                  }}
                />
              ))}
            </div>
            {url && (
              <div
                className="relative mt-3 cursor-crosshair touch-none select-none overflow-hidden rounded-lg border border-border"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId)
                  const p = frac(e)
                  dragFrom.current = p
                  setSel([p[0], p[1], p[0], p[1]])
                }}
                onPointerMove={(e) => {
                  if (!dragFrom.current) return
                  const [ax, ay] = dragFrom.current
                  const [bx, by] = frac(e)
                  setSel([Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)])
                }}
                onPointerUp={() => {
                  dragFrom.current = null
                }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={url} alt="" draggable={false} className="block w-full" />
                {sel && (
                  <div
                    className="pointer-events-none absolute border-2 border-accent bg-accent/15"
                    style={{
                      left: `${sel[0] * 100}%`,
                      top: `${sel[1] * 100}%`,
                      width: `${(sel[2] - sel[0]) * 100}%`,
                      height: `${(sel[3] - sel[1]) * 100}%`,
                    }}
                  />
                )}
              </div>
            )}
          </>
        )}
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-xl border border-border px-3 py-2 text-sm font-semibold hover:bg-surface-2"
          >
            Cancel
          </button>
          {source && (
            <button
              onClick={() => use(true)}
              disabled={saving}
              className="rounded-xl border border-border px-3 py-2 text-sm font-semibold hover:bg-surface-2 disabled:opacity-50"
            >
              Use the whole picture
            </button>
          )}
          {source && (
            <button
              onClick={() => use(false)}
              disabled={saving || !big}
              className="rounded-xl bg-accent px-3 py-2 text-sm font-semibold text-accent-fg disabled:opacity-50"
            >
              Use the boxed area
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function SourceThumb({
  label,
  blob,
  active,
  onClick,
}: {
  label: string
  blob: Blob
  active: boolean
  onClick: () => void
}) {
  const url = useBlobUrl(blob)
  return (
    <button
      onClick={onClick}
      className={cn(
        'shrink-0 rounded-lg border p-1',
        active ? 'border-accent bg-accent-soft' : 'border-border hover:border-accent'
      )}
    >
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={label} className="h-14 w-14 rounded object-cover" />
      ) : (
        <div className="h-14 w-14 rounded bg-surface-2" />
      )}
      <div className="mt-0.5 text-center text-[10px] text-muted">{label}</div>
    </button>
  )
}
