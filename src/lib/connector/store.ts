import { timingSafeEqual } from 'node:crypto'
import type { BookUpdate, IncomingBook, IncomingPicture, LibraryEntry } from './types'

/**
 * The online inbox between Claude and Viola, kept in Upstash Redis (added to
 * the Vercel project from its Storage tab, which sets the URL/token env vars).
 * It only holds books until Viola picks them up, the pending changes to books
 * already in Viola, and a summary of the library Viola reports back.
 *
 * Keys: viola:inbox (hash id → IncomingBook), viola:updates (hash id →
 * BookUpdate), viola:library (hash id → LibraryEntry), viola:library:at,
 * viola:pictures (hash id → IncomingPicture) with each picture's bytes under
 * viola:pic:<id> (base64) until Viola picks it up.
 */

const INBOX = 'viola:inbox'
const UPDATES = 'viola:updates'
const LIBRARY = 'viola:library'
const LIBRARY_AT = 'viola:library:at'
const PICTURES = 'viola:pictures'
const picKey = (id: string) => `viola:pic:${id}`

function redisEnv() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN
  return url && token ? { url: url.replace(/\/$/, ''), token } : null
}

/** What's missing before the connector can work (empty = ready). */
export function connectorProblems(): string[] {
  const out: string[] = []
  if (!redisEnv()) out.push('storage')
  if (!process.env.VIOLA_CONNECTOR_KEY || process.env.VIOLA_CONNECTOR_KEY.length < 16) out.push('key')
  return out
}

/** Does this key match VIOLA_CONNECTOR_KEY? (constant-time) */
export function keyMatches(key: string | null | undefined): boolean {
  const want = process.env.VIOLA_CONNECTOR_KEY
  if (!want || !key) return false
  const a = Buffer.from(key)
  const b = Buffer.from(want)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function pipeline(commands: (string | number)[][]): Promise<unknown[]> {
  const env = redisEnv()
  if (!env) throw new Error('The inbox storage is not set up')
  if (!commands.length) return []
  const res = await fetch(`${env.url}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
    cache: 'no-store',
  })
  if (!res.ok) throw new Error(`Inbox storage error (${res.status})`)
  const out = (await res.json()) as { result?: unknown; error?: string }[]
  const err = out.find((r) => r.error)
  if (err) throw new Error(`Inbox storage error: ${err.error}`)
  return out.map((r) => r.result)
}

async function one(command: (string | number)[]): Promise<unknown> {
  return (await pipeline([command]))[0]
}

function parseHash<T>(flat: unknown): T[] {
  const arr = Array.isArray(flat) ? (flat as string[]) : []
  const out: T[] = []
  for (let i = 1; i < arr.length; i += 2) {
    try {
      out.push(JSON.parse(arr[i]) as T)
    } catch {
      // skip a damaged entry
    }
  }
  return out
}

async function getOne<T>(hash: string, id: string): Promise<T | null> {
  const raw = await one(['HGET', hash, id])
  if (typeof raw !== 'string') return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

// ---- Inbox (new books) ----

export const inbox = {
  list: async () => parseHash<IncomingBook>(await one(['HGETALL', INBOX])),
  get: (id: string) => getOne<IncomingBook>(INBOX, id),
  put: (b: IncomingBook) => one(['HSET', INBOX, b.id, JSON.stringify(b)]),
  remove: async (id: string) => Number(await one(['HDEL', INBOX, id])) > 0,
}

// ---- Pending changes to books already in Viola ----

export const updates = {
  list: async () => parseHash<BookUpdate>(await one(['HGETALL', UPDATES])),
  get: (id: string) => getOne<BookUpdate>(UPDATES, id),
  put: (u: BookUpdate) => one(['HSET', UPDATES, u.id, JSON.stringify(u)]),
}

/** Remove picked-up books/changes, but only the versions Viola actually got
 *  (a change Claude made in the meantime stays for the next pickup). */
export async function acknowledge(
  books: { id: string; updatedAt: number }[],
  changes: { id: string; updatedAt: number }[]
) {
  for (const [hash, list] of [
    [INBOX, books],
    [UPDATES, changes],
  ] as const) {
    for (const a of list) {
      const cur = await getOne<{ updatedAt: number }>(hash, a.id)
      if (cur && cur.updatedAt <= a.updatedAt) await one(['HDEL', hash, a.id])
    }
  }
}

// ---- Library summary reported by Viola ----

export const library = {
  list: async () => parseHash<LibraryEntry>(await one(['HGETALL', LIBRARY])),
  get: (id: string) => getOne<LibraryEntry>(LIBRARY, id),
  reportedAt: async () => Number(await one(['GET', LIBRARY_AT])) || undefined,
  /** Replace the whole summary (books deleted in Viola disappear). */
  replace: async (entries: LibraryEntry[]) => {
    const cmds: (string | number)[][] = [['DEL', LIBRARY]]
    // Small batches keep each request well under the storage's size limit.
    let batch: (string | number)[] = ['HSET', LIBRARY]
    let size = 0
    for (const e of entries) {
      const json = JSON.stringify(e)
      if (batch.length > 2 && size + json.length > 400_000) {
        cmds.push(batch)
        batch = ['HSET', LIBRARY]
        size = 0
      }
      batch.push(e.id, json)
      size += json.length
    }
    if (batch.length > 2) cmds.push(batch)
    cmds.push(['SET', LIBRARY_AT, Date.now()])
    // DEL + first HSET together; the rest one by one (each under the limit).
    await pipeline(cmds.slice(0, 2))
    for (const c of cmds.slice(2)) await one(c)
  },
}

// ---- Pictures sent for a book (cover, back cover or a page) ----

export const pictures = {
  list: async () => parseHash<IncomingPicture>(await one(['HGETALL', PICTURES])),
  /** Store a picture; one sent earlier for the same spot (not picked up yet) is replaced. */
  put: async (p: IncomingPicture, base64: string) => {
    const old = (await pictures.list()).filter((x) => x.bookId === p.bookId && x.target === p.target)
    await pipeline([
      ['SET', picKey(p.id), base64],
      ['HSET', PICTURES, p.id, JSON.stringify(p)],
    ])
    if (old.length) await pictures.remove(old.map((x) => x.id))
  },
  data: async (id: string) => {
    const raw = await one(['GET', picKey(id)])
    return typeof raw === 'string' ? raw : null
  },
  remove: async (ids: string[]) => {
    if (!ids.length) return
    await pipeline([['HDEL', PICTURES, ...ids], ['DEL', ...ids.map(picKey)]])
  },
}
