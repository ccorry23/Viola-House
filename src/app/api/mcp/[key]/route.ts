import { NextResponse } from 'next/server'
import {
  cleanFields,
  mergeFields,
  type BookFields,
  type IncomingBook,
  type LibraryEntry,
} from '@/lib/connector/types'
import { connectorProblems, inbox, keyMatches, library, pictures, updates } from '@/lib/connector/store'
import { fetchPicture, PictureError } from '@/lib/connector/fetchImage'
import { pictureSpot, savePicture } from '@/lib/connector/savePicture'
import { makeUploadToken, UPLOAD_HOURS } from '@/lib/connector/uploadToken'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * The Viola House connector for Claude: a small MCP server (Streamable HTTP,
 * stateless, plain JSON responses). Its address carries the secret key
 * (VIOLA_CONNECTOR_KEY): https://…/api/mcp/<key>. Claude writes books into the
 * online inbox; Viola on the author's computer picks them up.
 */

const SERVER = { name: 'viola-house', title: 'Viola House', version: '1.0.0' }
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']

const INSTRUCTIONS = [
  'Viola House turns stories into illustrated picture books for Amazon KDP.',
  'Use create_book to add a finished story to the author’s library: the title, each page’s text in order, ' +
    'and as much as you can of the art style, the front-cover characters, the recurring characters (with ' +
    'how they look), the back-cover blurb and the Amazon description, subtitle and 7 keywords.',
  'Viola can paint the pictures itself. If pictures for a book were already made elsewhere, send each one ' +
    'with add_picture: the book id, where it goes (a page number — 1 is the first story page — or "cover" or ' +
    '"back_cover"), and a direct https link to the image file (PNG, JPEG or WebP, up to 4 MB). If the pictures ' +
    'are files on your own computer, call add_picture once with image_url "upload": it returns a private upload ' +
    'link and a curl command that sends the files straight to Viola. Never put them on a public file host.',
  'New books wait in an inbox until Viola is next open on the author’s computer, then appear in the library. ' +
    'Use list_books to see the library and the inbox, and update_book to change or fill in a book later.',
  'Picture books usually have 24–32 pages with one or two short sentences each.',
].join('\n')

// ---- Tool definitions --------------------------------------------------------

const FIELD_PROPS = {
  title: { type: 'string', description: 'The book title.' },
  author: { type: 'string', description: 'Author name for the cover and title page.' },
  trim_size: {
    type: 'string',
    enum: ['8.5x8.5', '8x10', '7x10'],
    description: 'Print size in inches. Default 8.5x8.5 (square).',
  },
  pages: {
    type: 'array',
    items: { type: 'string' },
    description: 'The story text of each page, in order — one entry per page (usually 24–32 pages).',
  },
  art_style: {
    type: 'string',
    description: 'The illustration style for the whole book, e.g. "soft watercolor, warm evening light, rounded shapes".',
  },
  palette: { type: 'string', description: 'Optional colour palette hint.' },
  cover_characters: {
    type: 'string',
    description: 'Who is on the front cover and exactly how they look (age, hair, skin, clothes), and the cover scene.',
  },
  characters: {
    type: 'array',
    description: 'Recurring characters, each with a specific look an illustrator can keep the same on every page.',
    items: {
      type: 'object',
      properties: { name: { type: 'string' }, description: { type: 'string' } },
      required: ['name'],
    },
  },
  back_cover_blurb: { type: 'string', description: 'The back-cover description (a short, warm paragraph or two).' },
  amazon: {
    type: 'object',
    description: 'Amazon KDP listing details.',
    properties: {
      description: { type: 'string', description: 'The Amazon book description.' },
      subtitle: { type: 'string', description: 'Book subtitle.' },
      keywords: {
        type: 'array',
        items: { type: 'string' },
        description: 'Up to 7 KDP keyword boxes, each at most 50 characters.',
      },
    },
  },
}

const TOOLS = [
  {
    name: 'create_book',
    title: 'Add a book to Viola',
    description:
      'Add a new picture book to the author’s Viola library. It waits in the inbox until Viola is next open, ' +
      'then appears in the library ready to illustrate. Returns the book id.',
    inputSchema: { type: 'object', properties: FIELD_PROPS, required: ['title', 'pages'] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'update_book',
    title: 'Change a book',
    description:
      'Change or fill in a book by id: only the fields you give change. Works for books still in the inbox and ' +
      'for books already in the library (applied next time Viola is open). Page text of a library book only ' +
      'changes if none of its pages has a picture yet.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'The book id from create_book or list_books.' }, ...FIELD_PROPS },
      required: ['id'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'add_picture',
    title: 'Add a picture to a book',
    description:
      'Put a finished picture on a page, the front cover or the back cover of a book (in the library or the ' +
      'inbox). Give a direct https link to the image file itself (PNG, JPEG or WebP, up to 4 MB) — not a web ' +
      'page that shows it. If the picture is a file on your computer instead, give image_url "upload" to get an ' +
      'upload link and curl command that work for every picture of that book. Viola downloads it now and puts it in the book next time Viola is open; an earlier ' +
      'picture on that page is kept in its undo history. Send one call per picture.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The book id from create_book or list_books.' },
        page: {
          type: 'string',
          description: 'Where it goes: a page number like "1" (the first story page), or "cover", or "back_cover".',
        },
        image_url: { type: 'string', description: 'Direct https link to the image file, or "upload" to send files from your computer.' },
      },
      required: ['id', 'page'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'list_books',
    title: 'List books',
    description:
      'List the books in the author’s Viola library (as last reported by Viola) and the new books still ' +
      'waiting in the inbox, with ids, page counts and what’s filled in.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_book',
    title: 'Read a book',
    description: 'Read one book by id: its page text, blurb, Amazon details and progress.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'delete_book',
    title: 'Remove a book from the inbox',
    description:
      'Remove a book that is still waiting in the inbox (not yet in the library). Books already in the ' +
      'library can only be deleted in Viola.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
]

// ---- Tool handlers -------------------------------------------------------------

class ToolError extends Error {}

function describeFields(f: BookFields): string[] {
  const bits: string[] = []
  if (f.pages?.length) bits.push(`${f.pages.length} pages`)
  if (f.art_style) bits.push('art style')
  if (f.cover_characters) bits.push('cover characters')
  if (f.characters?.length) bits.push(`${f.characters.length} characters`)
  if (f.back_cover_blurb) bits.push('back-cover blurb')
  if (f.amazon?.description) bits.push('Amazon description')
  if (f.amazon?.subtitle) bits.push('subtitle')
  if (f.amazon?.keywords?.length) bits.push(`${f.amazon.keywords.length} keywords`)
  return bits
}

function libraryLine(e: LibraryEntry): string {
  const art = e.pageCount ? `${e.pagesWithPictures}/${e.pageCount} pages illustrated` : 'no pages yet'
  const extras = [e.hasCover ? 'cover' : 'no cover', e.hasBlurb ? 'blurb' : 'no blurb', `${e.keywordCount} keywords`]
  return `- ${e.title}${e.author ? ` by ${e.author}` : ''} (id ${e.id}) — ${e.status}; ${art}; ${extras.join(', ')}`
}

/** How to send picture files straight from the caller's computer. */
function uploadHelp(bookId: string, title: string, origin: string): string {
  const url = `${origin}/api/upload/${makeUploadToken(bookId)}`
  return [
    `To send picture files from your computer straight into “${title}”, run this in a terminal, once per picture:`,
    `curl -sS --data-binary @cover.jpg "${url}?page=cover"`,
    'Change the file name and the page each time: page=1 is the first story page, then page=2 and so on, plus ' +
      'page=cover and page=back_cover. PNG, JPEG or WebP, up to 4 MB each.',
    'Each one answers {"ok":true,…} when Viola has it, or {"ok":false,"error":…} saying what to fix.',
    `The link works for this book only, for ${UPLOAD_HOURS} hours. Keep it private.`,
  ].join('\n')
}

async function callTool(name: string, args: Record<string, unknown>, origin: string): Promise<string> {
  const id = typeof args.id === 'string' ? args.id.trim() : ''

  if (name === 'create_book') {
    const f = cleanFields(args)
    if (!f.title) throw new ToolError('A title is required.')
    if (!f.pages?.length) throw new ToolError('At least one page of text is required (pages: one string per page).')
    const now = Date.now()
    const book: IncomingBook = { ...f, id: crypto.randomUUID(), title: f.title, pages: f.pages, createdAt: now, updatedAt: now }
    await inbox.put(book)
    return (
      `Added “${book.title}” (id ${book.id}) with ${describeFields(book).join(', ')}. ` +
      'It will appear in the Viola library the next time Viola is open on the author’s computer.'
    )
  }

  if (name === 'update_book') {
    if (!id) throw new ToolError('Give the book id.')
    const f = cleanFields(args)
    if (!Object.keys(f).length) throw new ToolError('Nothing to change — give at least one field.')
    if (f.pages && !f.pages.length) throw new ToolError('pages can’t be empty.')
    const waiting = await inbox.get(id)
    if (waiting) {
      await inbox.put({ ...mergeFields(waiting, f), updatedAt: Date.now() })
      return `Updated “${f.title ?? waiting.title}” in the inbox (${describeFields(f).join(', ') || 'details'}).`
    }
    const entry = await library.get(id)
    if (!entry) throw new ToolError(`No book with id ${id}. Use list_books to find it.`)
    const pending = await updates.get(id)
    await updates.put({ ...mergeFields(pending ?? { id, updatedAt: 0 }, f), id, updatedAt: Date.now() })
    const pagesNote =
      f.pages && entry.pagesWithPictures > 0
        ? ' Note: this book already has pictures, so its page text will NOT be changed.'
        : ''
    return `Saved changes to “${entry.title}”; Viola will apply them next time it’s open.${pagesNote}`
  }

  if (name === 'add_picture') {
    if (!id) throw new ToolError('Give the book id.')
    const link = typeof args.image_url === 'string' ? args.image_url.trim() : ''
    try {
      const spot = await pictureSpot(id, args.page)
      if (!/^https?:/i.test(link)) return uploadHelp(id, spot.title, origin)
      try {
        return await savePicture(id, spot, (await fetchPicture(link)).bytes)
      } catch (e) {
        if (e instanceof PictureError) throw new ToolError(`${e.message}\n\n${uploadHelp(id, spot.title, origin)}`)
        throw e
      }
    } catch (e) {
      if (e instanceof PictureError) throw new ToolError(e.message)
      throw e
    }
  }

  if (name === 'list_books') {
    const [lib, waiting, at, pics] = await Promise.all([library.list(), inbox.list(), library.reportedAt(), pictures.list()])
    const lines: string[] = []
    lines.push(
      waiting.length
        ? `Waiting in the inbox (${waiting.length}):\n` +
            waiting.map((b) => `- ${b.title} (id ${b.id}) — ${describeFields(b).join(', ')}`).join('\n')
        : 'Inbox: empty.'
    )
    lines.push(
      at
        ? `Library (${lib.length} books, as of ${new Date(at).toISOString()}):\n` +
            lib.sort((a, b) => b.updatedAt - a.updatedAt).map(libraryLine).join('\n')
        : 'Library: Viola hasn’t reported its library yet (it does when it’s open with the connector set up).'
    )
    if (pics.length) lines.push(`Pictures waiting to be put in books: ${pics.length}.`)
    return lines.join('\n\n')
  }

  if (name === 'get_book') {
    if (!id) throw new ToolError('Give the book id.')
    const waiting = await inbox.get(id)
    if (waiting) return `Waiting in the inbox:\n${JSON.stringify(waiting, null, 1)}`
    const entry = await library.get(id)
    if (!entry) throw new ToolError(`No book with id ${id}. Use list_books to find it.`)
    const pending = await updates.get(id)
    return (
      `In the library: ${libraryLine(entry).slice(2)}\n\nPages:\n` +
      entry.pages.map((t, i) => `${i + 1}. ${t}`).join('\n') +
      (pending ? `\n\nChanges waiting to be applied: ${JSON.stringify(pending)}` : '')
    )
  }

  if (name === 'delete_book') {
    if (!id) throw new ToolError('Give the book id.')
    if (await inbox.remove(id)) return `Removed book ${id} from the inbox.`
    if (await library.get(id)) throw new ToolError('That book is already in the library; delete it in Viola.')
    throw new ToolError(`No book with id ${id} in the inbox.`)
  }

  throw new ToolError(`Unknown tool: ${name}`)
}

// ---- JSON-RPC --------------------------------------------------------------------

type RpcRequest = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }

const rpcError = (id: RpcRequest['id'], code: number, message: string) => ({
  jsonrpc: '2.0',
  id: id ?? null,
  error: { code, message },
})

async function handle(req: RpcRequest, origin: string): Promise<object | null> {
  const isNotification = req.id === undefined || req.id === null
  const result = async (): Promise<unknown> => {
    switch (req.method) {
      case 'initialize': {
        const asked = typeof req.params?.protocolVersion === 'string' ? req.params.protocolVersion : ''
        return {
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER,
          instructions: INSTRUCTIONS,
        }
      }
      case 'ping':
        return {}
      case 'tools/list':
        return { tools: TOOLS }
      case 'tools/call': {
        const name = typeof req.params?.name === 'string' ? req.params.name : ''
        const args = (req.params?.arguments ?? {}) as Record<string, unknown>
        try {
          const text = await callTool(name, args, origin)
          return { content: [{ type: 'text', text }] }
        } catch (e) {
          const msg = e instanceof ToolError ? e.message : `Viola couldn’t do that: ${e instanceof Error ? e.message : 'unknown error'}`
          return { content: [{ type: 'text', text: msg }], isError: true }
        }
      }
      default:
        throw Object.assign(new Error(`Method not found: ${req.method}`), { code: -32601 })
    }
  }
  if (isNotification) return null // notifications/initialized etc.
  try {
    return { jsonrpc: '2.0', id: req.id, result: await result() }
  } catch (e) {
    const code = (e as { code?: number }).code ?? -32603
    return rpcError(req.id, code, e instanceof Error ? e.message : 'Internal error')
  }
}

async function authorized(ctx: RouteContext<'/api/mcp/[key]'>) {
  const { key } = await ctx.params
  return keyMatches(decodeURIComponent(key))
}

export async function POST(request: Request, ctx: RouteContext<'/api/mcp/[key]'>) {
  if (!(await authorized(ctx))) return NextResponse.json(rpcError(null, -32001, 'Not found'), { status: 404 })
  const problems = connectorProblems()
  if (problems.length) {
    return NextResponse.json(rpcError(null, -32002, 'The Viola connector storage is not set up yet.'), { status: 503 })
  }
  const origin = new URL(request.url).origin
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json(rpcError(null, -32700, 'Parse error'), { status: 400 })
  }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((r) => handle(r as RpcRequest, origin)))).filter(Boolean)
    return out.length ? NextResponse.json(out) : new Response(null, { status: 202 })
  }
  const out = await handle(body as RpcRequest, origin)
  return out ? NextResponse.json(out) : new Response(null, { status: 202 })
}

/** No server-to-client stream: this server only answers requests. */
export async function GET(_: Request, ctx: RouteContext<'/api/mcp/[key]'>) {
  if (!(await authorized(ctx))) return new Response('Not found', { status: 404 })
  return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } })
}

export async function DELETE(_: Request, ctx: RouteContext<'/api/mcp/[key]'>) {
  if (!(await authorized(ctx))) return new Response('Not found', { status: 404 })
  return new Response(null, { status: 405, headers: { Allow: 'POST' } })
}
