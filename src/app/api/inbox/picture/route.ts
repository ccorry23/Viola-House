import { NextResponse } from 'next/server'
import { connectorProblems, keyMatches, pictures } from '@/lib/connector/store'
import { sniffImage } from '@/lib/connector/fetchImage'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * One waiting picture's file, for Viola to put in a book. POST { key, id }
 * (POST so the service worker never caches it). Viola acknowledges it through
 * /api/inbox afterwards, which removes it.
 */
export async function POST(request: Request) {
  let body: { key?: string; id?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  }
  const problems = connectorProblems()
  if (problems.length) return NextResponse.json({ problems }, { status: 503 })
  if (!keyMatches(body.key)) return NextResponse.json({ error: 'wrong-key' }, { status: 401 })
  if (typeof body.id !== 'string' || !body.id) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  try {
    const data = await pictures.data(body.id)
    if (!data) return NextResponse.json({ error: 'gone' }, { status: 404 })
    const bytes = Buffer.from(data, 'base64')
    return new Response(new Uint8Array(bytes), {
      headers: { 'Content-Type': sniffImage(bytes) ?? 'application/octet-stream', 'Cache-Control': 'no-store' },
    })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Inbox error' }, { status: 502 })
  }
}
