/**
 * Server-side YouTube learning-source reader for the light 똑딱퀴즈 page (/ttokquiz).
 * 1) Tries direct caption extraction (matches apps/shell/src/main/quiz-source.ts, zero cost).
 * 2) When cloud datacenter IPs cannot read YouTube captions directly (or a public video has
 *    no captions), verifies public availability via oEmbed and falls back to Google Vertex AI's
 *    official multimodal YouTube URL support (fileData.fileUri).
 */

const PLAYER_URL = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false'
const OEMBED_URL = 'https://www.youtube.com/oembed?format=json&url='
const CART_TEXT_MAX_CHARS = 30_000
const ANDROID = {
  ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)',
  context: {
    client: { clientName: 'ANDROID', clientVersion: '20.10.38', androidSdkVersion: 34, hl: 'ko' },
  },
}

const VERTEX_YOUTUBE_PROMPT =
  '이 유튜브 영상의 음성 대사와 화면에 나오는 핵심 설명을 퀴즈 출제용 한국어 학습 자료 텍스트로 빠짐없이 정리해 주세요. 마크다운 기호(**, ##, - 목록 기호 등) 없이 자연스러운 한국어 문단으로 본문만 출력하세요.'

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

async function fetchOembedTitle(id, fetchImpl, signal) {
  try {
    const watchUrl = `https://www.youtube.com/watch?v=${id}`
    const res = await fetchImpl(OEMBED_URL + encodeURIComponent(watchUrl), {
      redirect: 'error',
      signal,
    })
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      return { publicVideo: false, title: null }
    }
    if (!res.ok) return { publicVideo: true, title: null }
    const data = await res.json().catch(() => null)
    return {
      publicVideo: true,
      title: typeof data?.title === 'string' && data.title.trim() ? data.title.trim() : null,
    }
  } catch {
    return { publicVideo: true, title: null }
  }
}

async function readYoutubeViaVertex(id, title, vertex, fetchImpl, signal) {
  const models = vertex.chain()
  if (!models?.length) return null
  const watchUrl = `https://www.youtube.com/watch?v=${id}`
  let authorization = 'Bearer ' + (await vertex.token())
  let retriedAuth = false
  for (let i = 0; i < models.length; i++) {
    signal?.throwIfAborted()
    const model = models[i]
    let res
    try {
      res = await fetchImpl(vertex.baseUrl + '/models/' + model + ':generateContent', {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/json', Authorization: authorization },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                { fileData: { fileUri: watchUrl, mimeType: 'video/mp4' } },
                { text: VERTEX_YOUTUBE_PROMPT },
              ],
            },
          ],
          generationConfig: { maxOutputTokens: 4000 },
        }),
      })
    } catch {
      signal?.throwIfAborted()
      continue
    }
    if (res.status === 401 && !retriedAuth && vertex.onUnauthorized) {
      retriedAuth = true
      vertex.onUnauthorized()
      authorization = 'Bearer ' + (await vertex.token())
      i -= 1
      continue
    }
    if (res.status === 429) {
      vertex.onRefused?.(model)
      continue
    }
    if (res.status === 503 || res.status >= 500) continue
    if (!res.ok) return null
    const body = await res.json().catch(() => null)
    const parts = body?.candidates?.[0]?.content?.parts ?? []
    const text = parts
      .filter((part) => !part.thought && typeof part.text === 'string')
      .map((part) => part.text)
      .join('')
      .trim()
    if (!text) continue
    vertex.onSuccess?.(model)
    return {
      ok: true,
      name: title || id,
      text: text.length > CART_TEXT_MAX_CHARS ? text.slice(0, CART_TEXT_MAX_CHARS) : text,
      truncated: text.length > CART_TEXT_MAX_CHARS,
    }
  }
  return null
}

export async function readYoutubeTranscript(url, fetchImpl = globalThis.fetch, signal, deps = {}) {
  const id = youtubeIdOf(url)
  if (!id) return { ok: false, error: '유튜브 주소를 확인해 주세요.' }
  let directError
  let directTitle = null
  try {
    const player = await fetchImpl(PLAYER_URL, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { 'content-type': 'application/json', 'user-agent': ANDROID.ua },
      body: JSON.stringify({ context: ANDROID.context, videoId: id }),
    })
    if (player.ok) {
      const info = await player.json().catch(() => null)
      directTitle = info?.videoDetails?.title || null
      const tracks = info?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? []
      const track = pickTrack(tracks)
      if (track && isAllowedCaptionUrl(track.baseUrl)) {
        const res = await fetchImpl(track.baseUrl, {
          redirect: 'error',
          signal,
          headers: { 'user-agent': ANDROID.ua },
        })
        const text = res.ok ? captionText(await res.text()) : ''
        if (text) {
          return {
            ok: true,
            name: directTitle || id,
            text: text.length > CART_TEXT_MAX_CHARS ? text.slice(0, CART_TEXT_MAX_CHARS) : text,
            truncated: text.length > CART_TEXT_MAX_CHARS,
          }
        }
        directError = '영상 자막을 읽지 못했어요.'
      } else {
        directError =
          info?.playabilityStatus?.status === 'OK'
            ? '이 영상에는 자막이 없어요. 자막이 있는 영상을 골라 주세요.'
            : '영상을 열 수 없어요. 공개된 영상인지 확인해 주세요.'
      }
    } else {
      directError = '유튜브에서 영상 정보를 받지 못했어요.'
    }
  } catch {
    signal?.throwIfAborted()
    directError = '유튜브에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.'
  }

  if (deps.vertex) {
    const oembed = await fetchOembedTitle(id, fetchImpl, signal)
    if (!oembed.publicVideo) {
      return { ok: false, error: '영상을 열 수 없어요. 공개된 영상인지 확인해 주세요.' }
    }
    const viaVertex = await readYoutubeViaVertex(
      id,
      oembed.title || directTitle,
      deps.vertex,
      fetchImpl,
      signal,
    )
    if (viaVertex) return viaVertex
  }

  return { ok: false, error: directError }
}
