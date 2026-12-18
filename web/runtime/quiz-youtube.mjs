/**
 * Server-side YouTube caption reader for the light 똑딱퀴즈 page (/ttokquiz).
 * Matches apps/shell/src/main/quiz-source.ts so browsers never reach YouTube directly.
 */

const PLAYER_URL = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false'
const CART_TEXT_MAX_CHARS = 30_000
const ANDROID = {
  ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)',
  context: {
    client: { clientName: 'ANDROID', clientVersion: '20.10.38', androidSdkVersion: 34, hl: 'ko' },
  },
}

/** Extract an 11-character YouTube video id from a URL or bare id. */
export function youtubeIdOf(input) {
  if (typeof input !== 'string') return null
  const m = input.match(
    /^.*(youtu.be\/|v\/|u\/\w\/|embed\/|watch\?v=|&v=|live\/|shorts\/)([^#&?]*).*/,
  )
  if (m && m[2].length === 11) return m[2]
  return /^[\w-]{11}$/.test(input.trim()) ? input.trim() : null
}

const decodeEntities = (s) =>
  s
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

/** Extract spoken caption text from timedtext XML (<p> or <text> nodes). */
export function captionText(xml) {
  const blocks = [...xml.matchAll(/<(p|text)\b[^>]*>([\s\S]*?)<\/\1>/g)].map((m) =>
    decodeEntities(m[2].replace(/<[^>]+>/g, ''))
      .replace(/\s+/g, ' ')
      .trim(),
  )
  return blocks.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
}

function isAllowedCaptionUrl(raw) {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    return (
      host === 'youtube.com' || host.endsWith('.youtube.com') || host.endsWith('.googlevideo.com')
    )
  } catch {
    return false
  }
}

function pickTrack(tracks) {
  const score = (t) => (t.languageCode?.startsWith('ko') ? 2 : 0) + (t.kind === 'asr' ? 0 : 1)
  return [...tracks].sort((a, b) => score(b) - score(a))[0]
}

export async function readYoutubeTranscript(url, fetchImpl = globalThis.fetch, signal) {
  const id = youtubeIdOf(url)
  if (!id) return { ok: false, error: '유튜브 주소를 확인해 주세요.' }
  try {
    const player = await fetchImpl(PLAYER_URL, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { 'content-type': 'application/json', 'user-agent': ANDROID.ua },
      body: JSON.stringify({ context: ANDROID.context, videoId: id }),
    })
    if (!player.ok) return { ok: false, error: '유튜브에서 영상 정보를 받지 못했어요.' }
    const info = await player.json()
    const tracks = info?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? []
    const track = pickTrack(tracks)
    if (!track || !isAllowedCaptionUrl(track.baseUrl)) {
      return {
        ok: false,
        error:
          info?.playabilityStatus?.status === 'OK'
            ? '이 영상에는 자막이 없어요. 자막이 있는 영상을 골라 주세요.'
            : '영상을 열 수 없어요. 공개된 영상인지 확인해 주세요.',
      }
    }
    const res = await fetchImpl(track.baseUrl, {
      redirect: 'error',
      signal,
      headers: { 'user-agent': ANDROID.ua },
    })
    const text = res.ok ? captionText(await res.text()) : ''
    if (!text) return { ok: false, error: '영상 자막을 읽지 못했어요.' }
    return {
      ok: true,
      name: info?.videoDetails?.title || id,
      text: text.length > CART_TEXT_MAX_CHARS ? text.slice(0, CART_TEXT_MAX_CHARS) : text,
      truncated: text.length > CART_TEXT_MAX_CHARS,
    }
  } catch {
    return { ok: false, error: '유튜브에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.' }
  }
}
