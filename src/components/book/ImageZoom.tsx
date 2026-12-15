'use client'

import { useEffect, useState } from 'react'

export interface ZoomItem {
  src: string
  label?: string
}

/**
 * A picture you can tap to see large. `group` lets a review open both
 * pictures (Now / New) side by side in the large view.
 */
export function ZoomableImage({
  src,
  alt,
  className,
  label,
  group,
}: {
  src: string
  alt: string
  className?: string
  /** Caption in the large view. */
  label?: string
  /** Pictures to show together in the large view (defaults to just this one). */
  group?: ZoomItem[]
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="View large"
        aria-label={`View ${alt} large`}
        className="group relative block h-full w-full cursor-zoom-in"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={alt} className={className ?? 'h-full w-full object-cover'} />
        <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded-full bg-black/55 px-1.5 py-0.5 text-[11px] font-semibold text-white opacity-80 group-hover:opacity-100">
          ⤢
        </span>
      </button>
      {open && (
        <ImageLightbox
          items={group?.length ? group : [{ src, label: label ?? alt }]}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

/** Full-screen view of one picture, or several side by side. Esc or tap to close. */
export function ImageLightbox({ items, onClose }: { items: ZoomItem[]; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Large picture"
      onClick={onClose}
      className="fixed inset-0 z-50 flex cursor-zoom-out flex-col items-center justify-center bg-black/85 p-3 sm:p-6"
    >
      <div
        className={
          items.length > 1
            ? 'flex max-h-full w-full flex-col items-center justify-center gap-3 overflow-auto sm:flex-row sm:gap-4'
            : 'flex max-h-full w-full items-center justify-center'
        }
      >
        {items.map((it) => (
          <figure key={it.src} className="flex min-w-0 flex-col items-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={it.src}
              alt={it.label ?? ''}
              className={
                items.length > 1
                  ? 'max-h-[42vh] w-auto max-w-full rounded-lg object-contain shadow-2xl sm:max-h-[85vh] sm:max-w-[46vw]'
                  : 'max-h-[88vh] w-auto max-w-full rounded-lg object-contain shadow-2xl'
              }
            />
            {it.label && (
              <figcaption className="mt-2 text-sm font-semibold text-white">{it.label}</figcaption>
            )}
          </figure>
        ))}
      </div>
      <button
        type="button"
        onClick={onClose}
        className="mt-3 rounded-full bg-white/15 px-4 py-1.5 text-sm font-semibold text-white hover:bg-white/25"
      >
        Close
      </button>
    </div>
  )
}
