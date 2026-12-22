'use client'

import { useEffect, useSyncExternalStore } from 'react'
import { folderState, keepBrowserStorage, saveToFolder, type FolderState } from '@/lib/folder/library'

/**
 * Keeps the folder copy of the library up to date in the background: every
 * little while, and when the tab is hidden, any book changed since its last
 * save is written to the folder. Also asks the browser to keep Viola's
 * storage (not clear it when space runs low).
 */

const AUTOSAVE_MS = 30_000

type Status = { state: FolderState | null; saving: boolean; lastError?: string }
let status: Status = { state: null, saving: false }
const listeners = new Set<() => void>()
function set(patch: Partial<Status>) {
  status = { ...status, ...patch }
  listeners.forEach((l) => l())
}

export function useFolderStatus(): Status {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => status,
    () => status
  )
}

/** Re-read whether the folder is chosen and allowed (after the panel changes it). */
export async function refreshFolderState() {
  set({ state: await folderState() })
}

let running = false
/** Save changed books now (no-op when the folder isn't ready or a save is running). */
export async function autosaveNow() {
  if (running || status.state?.kind !== 'ready') return
  running = true
  set({ saving: true })
  try {
    const r = await saveToFolder()
    set({ lastError: r?.failed.length ? `Couldn't save: ${r.failed.join(', ')}` : undefined })
  } catch {
    // The folder may have been moved or permission revoked.
    await refreshFolderState()
  } finally {
    running = false
    set({ saving: false })
  }
}

export function FolderBackup() {
  useEffect(() => {
    keepBrowserStorage()
    refreshFolderState().then(autosaveNow)
    const t = setInterval(autosaveNow, AUTOSAVE_MS)
    const onHide = () => document.visibilityState === 'hidden' && autosaveNow()
    document.addEventListener('visibilitychange', onHide)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [])
  return null
}
