import { MAX_PICTURE_BYTES, PictureError, sniffImage } from './fetchImage'
import { inbox, library, pictures } from './store'
import { parseTarget, targetLabel, type IncomingPicture, type PictureTarget } from './types'

/** Check the book exists and has this page. Throws PictureError with a plain reason. */
export async function pictureSpot(bookId: string, page: unknown): Promise<{ title: string; target: PictureTarget }> {
  const target = parseTarget(page)
  if (!target) throw new PictureError('page must be a page number like "3", or "cover", or "back_cover".')
  const waiting = await inbox.get(bookId)
  const entry = waiting ? null : await library.get(bookId)
  if (!waiting && !entry) throw new PictureError(`No book with id ${bookId}. Use list_books to find it.`)
  const title = waiting?.title ?? entry!.title
  const pageCount = waiting ? waiting.pages.length : entry!.pageCount
  if (typeof target === 'number' && target > pageCount) {
    throw new PictureError(`“${title}” has ${pageCount} pages, so there is no page ${target}.`)
  }
  return { title, target }
}

/** Put a picture in the inbox for Viola to pick up; returns the message to show. */
export async function savePicture(
  bookId: string,
  spot: { title: string; target: PictureTarget },
  bytes: Uint8Array
): Promise<string> {
  if (!bytes.length) throw new PictureError('The picture file was empty.')
  if (bytes.length > MAX_PICTURE_BYTES) {
    throw new PictureError('That picture is over 4 MB. Send a JPEG or a smaller version.')
  }
  const type = sniffImage(bytes)
  if (!type) throw new PictureError('That file isn’t a PNG, JPEG, WebP or GIF picture.')
  const p: IncomingPicture = {
    id: crypto.randomUUID(),
    bookId,
    target: spot.target,
    type,
    size: bytes.length,
    addedAt: Date.now(),
  }
  await pictures.put(p, Buffer.from(bytes).toString('base64'))
  return (
    `Got it — the picture for ${targetLabel(spot.target)} of “${spot.title}” (${Math.max(1, Math.round(p.size / 1024))} KB) ` +
    'will be put in the book next time Viola is open on the author’s computer.'
  )
}
