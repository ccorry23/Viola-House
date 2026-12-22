import { NextResponse } from 'next/server'
import { acknowledge, connectorProblems, inbox, keyMatches, library, updates } from '@/lib/connector/store'
import type { LibraryEntry } from '@/lib/connector/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Viola's side of the Claude connector (POST only, so the service worker never
 * caches it). Body: { key, ack?, library? }.
 *  - ack: the books / changes Viola has just added, removed from the inbox.
 *  - library: a summary of Viola's library, so Claude can see it.
 * Returns whatever is waiting: new books and changes to existing books.
 */
export async function POST(request: Request) {
  let body: {
    key?: string
    ack?: { books?: { id: string; updatedAt: number }[]; updates?: { id: string; updatedAt: number }[] }
    library?: LibraryEntry[]
  }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  }
  const problems = connectorProblems()
  if (problems.length) return NextResponse.json({ problems }, { status: 503 })
  if (!keyMatches(body.key)) return NextResponse.json({ error: 'wrong-key' }, { status: 401 })

  try {
    const okId = (x: { id?: unknown; updatedAt?: unknown }) => typeof x?.id === 'string' && typeof x.updatedAt === 'number'
    if (body.ack) {
      await acknowledge((body.ack.books ?? []).filter(okId), (body.ack.updates ?? []).filter(okId))
    }
    if (Array.isArray(body.library)) await library.replace(body.library.filter((e) => typeof e?.id === 'string'))
    const [books, changes] = await Promise.all([inbox.list(), updates.list()])
    return NextResponse.json({ books, updates: changes }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Inbox error' }, { status: 502 })
  }
}
