import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

/**
 * Download a picture from a link someone (Grok, Claude…) sent, for the inbox.
 * Only public https addresses, only real PNG / JPEG / WebP / GIF files, and at
 * most MAX_PICTURE_BYTES (Viola picks each one up in a single response).
 */

export const MAX_PICTURE_BYTES = 4 * 1024 * 1024

export class PictureError extends Error {}

function privateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const s = ip.toLowerCase()
    if (s === '::1' || s === '::' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe80')) return true
    const v4 = s.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    return v4 ? privateAddress(v4[1]) : false
  }
  const [a, b] = ip.split('.').map(Number)
  return (
    a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
  )
}

async function checkUrl(raw: string): Promise<URL> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new PictureError('That isn’t a web address. Send the direct https link to the picture file.')
  }
  if (url.protocol !== 'https:') throw new PictureError('The picture link must start with https://')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new PictureError('That address isn’t on the public internet.')
  }
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => [])
  if (!addrs.length) throw new PictureError(`Couldn’t find the site ${host}.`)
  if (addrs.some((a) => privateAddress(a.address))) throw new PictureError('That address isn’t on the public internet.')
  return url
}

export function sniffImage(bytes: Uint8Array): string | null {
  const b = bytes
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
  return null
}

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`

export async function fetchPicture(raw: string): Promise<{ bytes: Uint8Array; type: string }> {
  let url = await checkUrl(raw)
  let res: Response | null = null
  for (let hop = 0; hop < 4; hop++) {
    res = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
      headers: { Accept: 'image/png,image/jpeg,image/webp,image/*;q=0.8' },
      cache: 'no-store',
    }).catch((e) => {
      throw new PictureError(`Couldn’t download the picture (${e instanceof Error ? e.message : 'network error'}).`)
    })
    const loc = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && loc) {
      url = await checkUrl(new URL(loc, url).toString())
      continue
    }
    break
  }
  if (!res || !res.ok) {
    throw new PictureError(
      `Couldn’t download the picture (the site answered ${res?.status ?? 'nothing'}). ` +
        'The link has to open the picture itself, without signing in, and must not have expired.'
    )
  }
  const declared = Number(res.headers.get('content-length')) || 0
  if (declared > MAX_PICTURE_BYTES) {
    throw new PictureError(`That picture is ${mb(declared)}; Viola takes up to ${mb(MAX_PICTURE_BYTES)}. Send a JPEG or a smaller version.`)
  }
  const reader = res.body?.getReader()
  if (!reader) throw new PictureError('The picture link sent back nothing.')
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_PICTURE_BYTES) {
      await reader.cancel().catch(() => {})
      throw new PictureError(`That picture is over ${mb(MAX_PICTURE_BYTES)}. Send a JPEG or a smaller version.`)
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    bytes.set(c, at)
    at += c.length
  }
  const type = sniffImage(bytes)
  if (!type) {
    throw new PictureError(
      'That link didn’t give a picture file (it may be a web page showing the picture). ' +
        'Send the direct link to the image itself — PNG, JPEG or WebP.'
    )
  }
  return { bytes, type }
}
