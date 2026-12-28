import { NextResponse } from 'next/server'
import { MAX_PICTURE_BYTES, PictureError } from '@/lib/connector/fetchImage'
import { pictureSpot, savePicture } from '@/lib/connector/savePicture'
import { connectorProblems } from '@/lib/connector/store'
import { readUploadToken } from '@/lib/connector/uploadToken'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Send a picture file straight to a book: POST/PUT the file to
 * /api/upload/<link>?page=<number|cover|back_cover>, as the raw body or as a
 * form file. The add_picture tool hands out the link (one book, a few hours).
 */
async function receive(request: Request, ctx: RouteContext<'/api/upload/[token]'>) {
  const fail = (status: number, error: string) => NextResponse.json({ ok: false, error }, { status })
  if (connectorProblems().length) return fail(503, 'The Viola connector is not set up yet.')
  const { token } = await ctx.params
  const link = readUploadToken(token)
  if (link === 'bad') return fail(404, 'That upload link isn’t right. Copy it exactly, or ask add_picture for a new one.')
  if (link === 'expired') return fail(410, 'That upload link has expired. Ask add_picture for a new one.')
  if (Number(request.headers.get('content-length')) > MAX_PICTURE_BYTES + 10_000) {
    return fail(413, 'That picture is over 4 MB. Send a JPEG or a smaller version.')
  }
  try {
    const spot = await pictureSpot(link.bookId, new URL(request.url).searchParams.get('page'))
    let bytes: Uint8Array
    if (request.headers.get('content-type')?.startsWith('multipart/form-data')) {
      const file = [...(await request.formData()).values()].find((v): v is File => typeof v !== 'string')
      if (!file) return fail(400, 'No picture file was in the form.')
      bytes = new Uint8Array(await file.arrayBuffer())
    } else {
      bytes = new Uint8Array(await request.arrayBuffer())
    }
    return NextResponse.json({ ok: true, message: await savePicture(link.bookId, spot, bytes) })
  } catch (e) {
    if (e instanceof PictureError) return fail(400, e.message)
    return fail(502, `Viola couldn’t save the picture: ${e instanceof Error ? e.message : 'unknown error'}`)
  }
}

export const POST = receive
export const PUT = receive
