'use client'

import { useEffect, useSyncExternalStore } from 'react'
import toast from 'react-hot-toast'
import { pickUpFromClaude, type InboxStatus } from '@/lib/connector/client'
import { autosaveNow } from './FolderBackup'

/**
 * Checks the Claude inbox every minute while Viola is open (and when it comes
 * back into view): new books are added to the library, Claude's changes are
 * applied, and the folder copy is updated.
 */

const CHECK_MS = 60_000

type State = { status: InboxStatus | null; checking: boolean }
let state: State = { status: null, checking: false }
const listeners = new Set<() => void>()
function set(patch: Partial<State>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}

export function useInboxStatus(): State {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
    () => state
  )
}

let running = false
export async function checkInboxNow(): Promise<InboxStatus | null> {
  if (running) return state.status
  running = true
  set({ checking: true })
  try {
    const r = await pickUpFromClaude()
    set({ status: r.status })
    for (const t of r.added) toast.success(`New book from Claude: “${t}”`, { duration: 6000 })
    if (r.updated.length) toast(`Claude updated: ${r.updated.map((t) => `“${t}”`).join(', ')}`, { icon: '✏️' })
    for (const [t, n] of Object.entries(r.pictures)) {
      toast.success(`${n === 1 ? 'A new picture' : `${n} new pictures`} for “${t}”`, { icon: '🖼️', duration: 6000 })
    }
    if (r.added.length || r.updated.length || Object.keys(r.pictures).length) autosaveNow()
    return r.status
  } catch {
    // Offline: keep the last status and try again later.
    return state.status
  } finally {
    running = false
    set({ checking: false })
  }
}

export function ClaudeInbox() {
  useEffect(() => {
    checkInboxNow()
    const t = setInterval(() => document.visibilityState === 'visible' && checkInboxNow(), CHECK_MS)
    const onShow = () => document.visibilityState === 'visible' && checkInboxNow()
    document.addEventListener('visibilitychange', onShow)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', onShow)
    }
  }, [])
  return null
}
