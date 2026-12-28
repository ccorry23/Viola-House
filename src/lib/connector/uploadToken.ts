import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Short-lived upload links. A link is signed with VIOLA_CONNECTOR_KEY (which it
 * never contains) and only lets its holder send pictures for one book.
 */

export const UPLOAD_HOURS = 3

function sign(payload: string): Buffer | null {
  const key = process.env.VIOLA_CONNECTOR_KEY
  return key ? createHmac('sha256', key).update(`viola-upload:${payload}`).digest() : null
}

export function makeUploadToken(bookId: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ b: bookId, e: now + UPLOAD_HOURS * 3600_000 })).toString('base64url')
  const sig = sign(payload)
  if (!sig) throw new Error('The connector key is not set up')
  return `${payload}.${sig.toString('base64url')}`
}

/** The book this link is for, or why it can't be used. */
export function readUploadToken(token: string, now = Date.now()): { bookId: string } | 'bad' | 'expired' {
  const [payload, sig, extra] = token.split('.')
  if (!payload || !sig || extra !== undefined) return 'bad'
  const want = sign(payload)
  const got = Buffer.from(sig, 'base64url')
  if (!want || got.length !== want.length || !timingSafeEqual(got, want)) return 'bad'
  try {
    const { b, e } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { b?: unknown; e?: unknown }
    if (typeof b !== 'string' || typeof e !== 'number') return 'bad'
    return now > e ? 'expired' : { bookId: b }
  } catch {
    return 'bad'
  }
}
