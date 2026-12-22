'use client'

import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import toast from 'react-hot-toast'
import { getSetting, setSetting } from '@/lib/folder/library'
import {
  connectorKey,
  connectorLink,
  keyFromInput,
  makeConnectorKey,
  setConnectorKey,
} from '@/lib/connector/client'
import { checkInboxNow, useInboxStatus } from './ClaudeInbox'

function copy(text: string, what: string) {
  navigator.clipboard.writeText(text).then(
    () => toast.success(`${what} copied`),
    () => toast.error('Could not copy — select it and copy by hand')
  )
}

function CopyField({ value, label }: { value: string; label: string }) {
  return (
    <div className="mt-1.5 flex gap-2">
      <input
        readOnly
        value={value}
        onFocus={(e) => e.target.select()}
        className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 font-mono text-xs"
      />
      <button
        onClick={() => copy(value, label)}
        className="shrink-0 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-semibold hover:border-accent"
      >
        Copy
      </button>
    </div>
  )
}

/** "Books from Claude": set up the connector and see whether it's working. */
export function ClaudePanel() {
  const key = useLiveQuery(() => connectorKey(), [], null)
  const { status, checking } = useInboxStatus()
  const [open, setOpen] = useState(false)
  // The key offered in the setup steps is stored as soon as it's made, so it
  // stays the same if the page reloads between copying it to Vercel and saving.
  const newKey = useLiveQuery(() => getSetting<string>('pendingConnectorKey'), [])
  const [pasted, setPasted] = useState('')

  async function startSetup() {
    if (!open && !(await getSetting<string>('pendingConnectorKey'))) {
      await setSetting('pendingConnectorKey', makeConnectorKey())
    }
    setOpen((v) => !v)
  }

  async function saveKey(k: string) {
    const clean = keyFromInput(k)
    if (clean.length < 16) {
      toast.error('That key is too short — it should be the long one from Vercel')
      return
    }
    await setConnectorKey(clean)
    setPasted('')
    setOpen(false)
    const s = await checkInboxNow()
    if (s?.kind === 'ok') toast.success('Connected — Claude can add books now')
  }

  async function disconnect() {
    if (!confirm('Stop picking up books from Claude in this browser?')) return
    await setConnectorKey(undefined)
    await checkInboxNow()
  }

  if (key === null) return null // loading

  const btn = 'rounded-xl border border-border bg-background px-3.5 py-2 text-sm font-semibold hover:border-accent disabled:opacity-50'

  // ---- Connected (or trying to be) ----
  if (key) {
    const link = connectorLink(key)
    return (
      <div className="mt-3 rounded-2xl border border-border bg-surface p-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p>
            <span className="font-semibold">🤖 Books from Claude</span>{' '}
            <span className="text-muted">
              {checking
                ? '· checking…'
                : status?.kind === 'ok'
                  ? '· connected — new books from Claude appear here automatically'
                  : ''}
            </span>
          </p>
          <div className="flex gap-2">
            <button onClick={() => checkInboxNow()} disabled={checking} className={btn}>
              Check now
            </button>
            <button onClick={() => setOpen((v) => !v)} className={btn}>
              {open ? 'Hide details' : 'Connector link'}
            </button>
          </div>
        </div>
        {status?.kind === 'not-set-up' && (
          <ul className="mt-2 list-disc space-y-1 pl-5 text-red-700">
            {status.problems.includes('storage') && (
              <li>The inbox storage isn’t connected in Vercel yet (Storage → Upstash for Redis → connect to viola-house).</li>
            )}
            {status.problems.includes('key') && (
              <li>
                VIOLA_CONNECTOR_KEY isn’t set in Vercel yet — or Vercel hasn’t been redeployed since you added it.
              </li>
            )}
          </ul>
        )}
        {status?.kind === 'wrong-key' && (
          <p className="mt-2 text-red-700">
            The key saved here doesn’t match VIOLA_CONNECTOR_KEY in Vercel. Paste the right key (or the connector
            link) below.
          </p>
        )}
        {status?.kind === 'error' && <p className="mt-2 text-red-700">Couldn’t reach the inbox: {status.message}</p>}
        {status?.kind === 'not-set-up' && status.problems.includes('key') && (
          <div className="mt-2">
            <p className="text-muted">Your key, for VIOLA_CONNECTOR_KEY in Vercel:</p>
            <CopyField value={key} label="Key" />
          </div>
        )}
        {(open || status?.kind === 'wrong-key') && (
          <div className="mt-3 space-y-3">
            <div>
              <p className="font-semibold">Connector link for Claude</p>
              <p className="text-muted">
                In Claude: Settings → Connectors → Add custom connector. Name it “Viola House” and paste this as the
                URL. Keep it private — anyone with the link can add and read books.
              </p>
              <CopyField value={link} label="Connector link" />
            </div>
            <div>
              <p className="font-semibold">Use a different key</p>
              <div className="mt-1.5 flex gap-2">
                <input
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  placeholder="Paste the key or the connector link"
                  className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm"
                />
                <button onClick={() => saveKey(pasted)} disabled={!pasted.trim()} className={btn}>
                  Save
                </button>
              </div>
            </div>
            <button onClick={disconnect} className="text-xs font-semibold text-muted underline">
              Stop picking up books in this browser
            </button>
          </div>
        )}
      </div>
    )
  }

  // ---- Not set up: the steps ----
  const link = newKey ? connectorLink(newKey) : ''
  return (
    <div className="mt-3 rounded-2xl border border-border bg-surface p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="max-w-xl">
          <p className="font-semibold">🤖 Books from Claude</p>
          <p className="mt-0.5 text-muted">
            Let Claude add finished stories to your library — the pages, cover details, back-cover blurb and Amazon
            keywords — from your phone or computer. You paint the pictures here. Setting up takes about 5 minutes.
          </p>
        </div>
        <button onClick={startSetup} className={btn}>
          {open ? 'Hide steps' : 'Set up'}
        </button>
      </div>
      {open && newKey && (
        <ol className="mt-3 list-decimal space-y-3 pl-5">
          <li>
            In <span className="font-semibold">Vercel</span>, open the viola-house project →{' '}
            <span className="font-semibold">Storage</span> → Create Database →{' '}
            <span className="font-semibold">Upstash for Redis</span> (free plan) → connect it to viola-house. This is
            the small inbox where books wait until Viola picks them up.
          </li>
          <li>
            In Vercel → Settings → <span className="font-semibold">Environment Variables</span>, add{' '}
            <code className="rounded bg-background px-1">VIOLA_CONNECTOR_KEY</code> with this value:
            <CopyField value={newKey} label="Key" />
            Then Deployments → ⋯ → <span className="font-semibold">Redeploy</span> so it takes effect.
          </li>
          <li>
            <button onClick={() => saveKey(newKey)} className="rounded-xl bg-accent px-3.5 py-2 font-semibold text-accent-fg">
              Save this key in Viola
            </button>{' '}
            <span className="text-muted">(do this on the computer where you make the books)</span>
          </li>
          <li>
            In <span className="font-semibold">Claude</span>: Settings → Connectors → Add custom connector. Name it
            “Viola House” and paste this as the URL — it works on your phone and computer:
            <CopyField value={link} label="Connector link" />
          </li>
          <li className="text-muted">
            Already set up somewhere else? Paste the key or connector link:
            <div className="mt-1.5 flex gap-2">
              <input
                value={pasted}
                onChange={(e) => setPasted(e.target.value)}
                placeholder="Key or connector link"
                className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm"
              />
              <button onClick={() => saveKey(pasted)} disabled={!pasted.trim()} className={btn}>
                Save
              </button>
            </div>
          </li>
        </ol>
      )}
    </div>
  )
}
