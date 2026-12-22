'use client'

import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import toast from 'react-hot-toast'
import {
  chooseFolder,
  lastBackupAt,
  reconnectFolder,
  restoreFromFolder,
  saveToFolder,
} from '@/lib/folder/library'
import { autosaveNow, refreshFolderState, useFolderStatus } from './FolderBackup'

function ago(ts: number): string {
  const s = Math.round((Date.now() - ts) / 1000)
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} hr ago`
  return new Date(ts).toLocaleDateString()
}

/** "Keep your books on this computer": choose the folder, back up, restore. */
export function FolderPanel() {
  const { state, saving, lastError } = useFolderStatus()
  const last = useLiveQuery(() => lastBackupAt(), [])
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [busy, setBusy] = useState(false)

  async function backupAll() {
    setBusy(true)
    setProgress({ done: 0, total: 0 })
    try {
      const r = await saveToFolder({ all: true, onProgress: (done, total) => setProgress({ done, total }) })
      if (!r) toast.error('The folder isn’t available — choose it again')
      else if (r.failed.length) toast.error(`Saved ${r.saved}; couldn’t save: ${r.failed.join(', ')}`)
      else toast.success(`All ${r.saved} book${r.saved === 1 ? '' : 's'} saved to your folder`)
    } catch {
      toast.error('Could not save to the folder')
    } finally {
      setBusy(false)
      setProgress(null)
      refreshFolderState()
    }
  }

  async function choose() {
    const name = await chooseFolder()
    if (!name) return
    await refreshFolderState()
    toast.success(`Saving your books to “${name}”`)
    await backupAll()
  }

  async function reconnect() {
    if (await reconnectFolder()) {
      await refreshFolderState()
      await autosaveNow()
      toast.success('Saving to your folder again')
    } else toast.error('Saving to the folder wasn’t allowed')
  }

  async function restore() {
    if (
      !confirm(
        'Bring books back from your folder?\n\nBooks that aren’t in Viola are added. A book whose folder copy is newer replaces the one here. Books here that are newer are left alone.'
      )
    )
      return
    setBusy(true)
    try {
      const r = await restoreFromFolder()
      if (!r) toast.error('The folder isn’t available — choose it again')
      else {
        const bits = [
          r.added && `${r.added} added`,
          r.updated && `${r.updated} updated`,
          r.skipped && `${r.skipped} already up to date`,
        ].filter(Boolean)
        toast.success(bits.length ? `Books from your folder: ${bits.join(', ')}` : 'No books found in that folder')
        if (r.failed.length) toast.error(`Couldn’t read: ${r.failed.join(', ')}`)
      }
    } catch {
      toast.error('Could not read the folder')
    } finally {
      setBusy(false)
    }
  }

  if (!state) return null

  if (state.kind === 'unsupported') {
    return (
      <p className="mt-4 text-sm text-muted">
        📁 To keep a copy of your books in a folder on this computer, open Viola in Chrome or Edge.
      </p>
    )
  }

  const btn =
    'rounded-xl border border-border bg-background px-3.5 py-2 text-sm font-semibold hover:border-accent disabled:opacity-50'

  return (
    <div className="mt-6 rounded-2xl border border-border bg-surface p-4">
      {state.kind === 'none' && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="max-w-xl">
            <p className="font-semibold">📁 Keep your books on this computer</p>
            <p className="mt-0.5 text-sm text-muted">
              Saves every book — the story, all the pictures and the Amazon details — into a folder you
              choose (for example Documents › Viola House), and keeps it up to date while you work. Your
              computer’s own backups then cover your books too.
            </p>
          </div>
          <button onClick={choose} className="rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-fg">
            Choose a folder…
          </button>
        </div>
      )}

      {state.kind === 'needs-permission' && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm">
            <span className="font-semibold">📁 Your books folder “{state.name}”</span>{' '}
            <span className="text-muted">needs your OK again before Viola can keep saving to it.</span>
          </p>
          <button onClick={reconnect} className="rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-accent-fg">
            Allow saving to “{state.name}”
          </button>
        </div>
      )}

      {state.kind === 'ready' && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm">
            <span className="font-semibold">📁 Saving your books to “{state.name}”</span>
            <span className="block text-muted">
              {progress
                ? `Backing up… ${progress.done} of ${progress.total || '…'} books`
                : saving
                  ? 'Saving changes…'
                  : last
                    ? `Up to date · last saved ${ago(last)}`
                    : 'Changes are saved automatically while you work.'}
            </span>
            {lastError && <span className="block text-red-700">{lastError}</span>}
          </p>
          <div className="flex flex-wrap gap-2">
            <button onClick={backupAll} disabled={busy} className={btn}>
              Back up all books now
            </button>
            <button onClick={restore} disabled={busy} className={btn}>
              Restore from folder
            </button>
            <button onClick={choose} disabled={busy} className={btn}>
              Change folder
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
