import { createHash } from 'node:crypto'
import { isIP } from 'node:net'

const RANGE = encodeURIComponent("'설문지 응답 시트1'!A:H")
const HEADER = [
  '타임스탬프',
  '제목',
  '내용',
  '이미지',
  '유튜브 링크',
  '버튼 이름',
  '버튼 링크',
  '게시 중단',
]
const METADATA =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token'
const IAM = 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/'
const SCOPE = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/spreadsheets.readonly',
]
const MAX_BYTES = 10 * 1024 * 1024
const MAX_IMAGE_ATTEMPTS = 5
const TTL = 30_000
const sha256 = (data) => createHash('sha256').update(data).digest('hex')

// Links are for the client only. Never follow a URL from the sheet, even for an upload.
function external(value) {
  if (value.length > 2048 || !/^https:\/\/[^/]/i.test(value) || /[\s\\\p{Cc}]/u.test(value))
    return null
  if (!URL.canParse(value)) return null
  const url = new URL(value)
  const host = url.hostname.replace(/\.$/, '')
  if (url.username || url.password || url.port || !host.includes('.') || isIP(host)) return null
  if (host.startsWith('[') || /\.(localhost|local|internal)$/.test(host)) return null
  return url
}

function video(value) {
  const url = external(value)
  if (!url) return false
  if (url.hostname === 'youtu.be') return /^\/[\w-]{11}\/?$/.test(url.pathname)
  if (!['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)) return false
  if (url.pathname !== '/watch') return /^\/shorts\/[\w-]{11}\/?$/.test(url.pathname)
  const ids = url.searchParams.getAll('v')
  return ids.length === 1 && /^[\w-]{11}$/.test(ids[0])
}

function uploadId(value) {
  const url = external(value)
  if (url?.hostname !== 'drive.google.com' || value.includes(',')) return null
  if (url.pathname === '/open') {
    const ids = url.searchParams.getAll('id')
    return ids.length === 1 && /^[\w-]+$/.test(ids[0]) ? ids[0] : null
  }
  return /^\/file\/d\/([\w-]+)(?:\/view)?\/?$/.exec(url.pathname)?.[1]
}

function submission(row) {
  const [stamp] = row
  if (!Number.isFinite(stamp) || stamp <= 0) return null
  const cells = row.slice(1, 7)
  if (cells.some((v) => typeof v !== 'string' && !Number.isFinite(v))) return null
  const [title, body = '', image = '', youtubeUrl = '', label = '', buttonUrl = ''] = cells.map(
    (v) => String(v).trim(),
  )
  if (!title || title.length > 120 || body.length > 4000 || !!image === !!youtubeUrl) return null
  if (label.length > 80 || (buttonUrl ? !external(buttonUrl) : label)) return null
  const item = { title, body }
  if (buttonUrl) Object.assign(item, { buttonLabel: label || '자세히 보기', buttonUrl })
  if (youtubeUrl) {
    if (!video(youtubeUrl)) return null
    return { item: { ...item, youtubeUrl } }
  }
  const fileId = uploadId(image)
  if (!fileId || Object.values(item).some((text) => text.includes(fileId))) return null
  return { item, fileId }
}

function signature(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (/^GIF8[79]a/.test(bytes.toString('latin1', 0, 6))) return 'image/gif'
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP')
    return 'image/webp'
  return null
}

async function readPicture(response, size) {
  // Enforce the limit while streaming, even if the file changed after the metadata request.
  const bytes = Buffer.alloc(size)
  let offset = 0
  for await (const chunk of response.body) {
    if (offset + chunk.length > size) return null
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return offset === size ? bytes : null
}

export function createPromoFeed({ env = process.env, fetchImpl = fetch, now = Date.now } = {}) {
  const { WEB_PROMO_SHEET_ID: sheet, WEB_PROMO_FOLDER_ID: folder, WEB_PROMO_READER: reader } = env
  const enabled =
    /^[\w-]+$/.test(sheet || '') &&
    /^[\w-]+$/.test(folder || '') &&
    /^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(reader || '')
  let token, savedImage, pending
  let cached = null
  let refreshAt = 0

  async function request(stage, url, signal, options, read = (res) => res.json()) {
    let code = 'network'
    try {
      const res = await fetchImpl(url, { ...options, redirect: 'error', signal })
      if (res.ok) return await read(res)
      code = res.status
      await res.body?.cancel()
      if (code === 401) token = null
      throw new Error('Promo request failed')
    } catch (error) {
      console.warn('[promo]', stage, signal.aborted ? 'timeout' : code)
      if (code === 404 && stage.startsWith('drive-')) return null
      throw error
    }
  }

  async function authorization(signal) {
    if (token && Date.parse(token.expireTime) > now() + 60_000) return token.accessToken
    // Cloud Run supplies a cloud-platform token. Only the read-only delegate accesses data.
    const { access_token } = await request('metadata', METADATA, signal, {
      headers: { 'Metadata-Flavor': 'Google' },
    })
    if (!access_token) throw new Error('Missing runtime token')
    token = await request('iam', `${IAM}${reader}:generateAccessToken`, signal, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: SCOPE, lifetime: '3600s' }),
    })
    if (!token?.accessToken) {
      token = null
      throw new Error('Missing reader token')
    }
    return token.accessToken
  }

  async function picture(fileId, get) {
    const base = `https://www.googleapis.com/drive/v3/files/${fileId}`
    const fields = 'parents,trashed,mimeType,size,sha256Checksum,version'
    const meta = await get('drive-metadata', `${base}?fields=${fields}`)
    if (!Array.isArray(meta?.parents) || !meta.parents.includes(folder) || meta.trashed) return null
    const size = Number(meta.size)
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_BYTES) return null
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(meta.mimeType)) return null
    const revision = meta.sha256Checksum || meta.version
    const key = JSON.stringify([fileId, revision, size, meta.mimeType])
    if (revision && savedImage?.key === key) return savedImage
    const bytes = await get('drive-media', `${base}?alt=media`, (res) => readPicture(res, size))
    if (!bytes || signature(bytes) !== meta.mimeType) return null
    const digest = sha256(bytes)
    if (meta.sha256Checksum && meta.sha256Checksum !== digest) return null
    return { key, digest, picture: { bytes, type: meta.mimeType } }
  }

  async function refresh() {
    const signal = AbortSignal.timeout(8_000)
    const bearer = await authorization(signal)
    const headers = { Authorization: `Bearer ${bearer}` }
    const get = (stage, url, read) => request(stage, url, signal, { headers }, read)
    const base = `https://sheets.googleapis.com/v4/spreadsheets/${sheet}/values/${RANGE}`
    const { values } = await get('sheets', `${base}?valueRenderOption=UNFORMATTED_VALUE`)
    if (
      !Array.isArray(values) ||
      !HEADER.every((name, i) => String(values[0]?.[i]).trim() === name)
    )
      return null

    // Forms appends responses. A checked row is a barrier, not a row to skip.
    let attempts = 0
    for (let i = values.length - 1; i > 0; i--) {
      const row = values[i]
      if (row[7] === true) return null
      const candidate = submission(row)
      if (!candidate) continue
      const { item, fileId } = candidate
      let image
      if (fileId) {
        if (++attempts > MAX_IMAGE_ATTEMPTS) return null
        image = await picture(fileId, get)
        signal.throwIfAborted()
        if (!image) continue
      }
      const id = 'promo-' + sha256(JSON.stringify([row[0], item, fileId, image?.digest]))
      savedImage = image
      if (!image) return { item: { id, ...item } }
      return { item: { id, ...item, imageUrl: '/__web/promo-media/' + id }, picture: image.picture }
    }
    return null
  }

  async function current() {
    if (!enabled || now() < refreshAt) return cached
    pending ??= refresh()
      .catch(() => null)
      .then((result) => {
        if (!result) savedImage = null
        cached = result
        refreshAt = now() + TTL
        pending = null
        return cached
      })
    return pending
  }

  return { current }
}
