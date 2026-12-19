const LOCAL_MEDIA =
  /^\/__web\/popup-media\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpg|webp|gif)$/i
let dialogNumber = 0

function hasControlChar(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function safeUrl(value) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (LOCAL_MEDIA.test(raw)) return raw
  if (!/^https:\/\//i.test(raw) || /[\s\\]/.test(raw) || hasControlChar(raw)) return null
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

function youtubeUrl(value) {
  const safe = safeUrl(value)
  if (!safe || safe.startsWith('/')) return null
  const url = new URL(safe)
  if (url.port) return null
  let id
  if (url.hostname === 'youtu.be') {
    id = url.pathname.match(/^\/([\w-]{11})\/?$/)?.[1]
  } else if (
    [
      'youtube.com',
      'www.youtube.com',
      'm.youtube.com',
      'www.youtube-nocookie.com',
      'youtube-nocookie.com',
    ].includes(url.hostname)
  ) {
    id =
      url.pathname === '/watch'
        ? url.searchParams.get('v')
        : url.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]{11})\/?$/)?.[1]
  }
  return /^[\w-]{11}$/.test(id || '')
    ? `https://www.youtube-nocookie.com/embed/${id}?autoplay=0&rel=0`
    : null
}

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function today(promo = false) {
  const date = new Date()
  if (promo) return date.toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' })
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
}

/** today as 'YYYY-MM-DD', the form of an item's startsAt and endsAt */
function day() {
  const date = new Date()
  const two = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

function inDates(item) {
  const now = day()
  if (typeof item.startsAt === 'string' && item.startsAt && now < item.startsAt) return false
  return !(typeof item.endsAt === 'string' && item.endsAt && now > item.endsAt)
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const hideLabels = {
  ko: ['오늘 하루 보지 않기', '일주일 동안 보지 않기'],
  en: ['Hide for today', 'Hide for a week'],
  zh: ['今天不再显示', '一周内不再显示'],
  'zh-TW': ['今天不再顯示', '一週內不再顯示'],
  ja: ['今日は表示しない', '1週間表示しない'],
  fr: ['Masquer pour aujourd’hui', 'Masquer pendant 7 jours'],
  de: ['Heute ausblenden', 'Eine Woche ausblenden'],
  es: ['Ocultar por hoy', 'Ocultar una semana'],
  th: ['ซ่อนวันนี้', 'ซ่อน 7 วัน'],
  id: ['Sembunyikan hari ini', 'Sembunyikan 7 hari'],
  ru: ['Скрыть на сегодня', 'Скрыть на неделю'],
  ar: ['إخفاء لبقية اليوم', 'إخفاء لمدة أسبوع'],
  pt: ['Ocultar hoje', 'Ocultar por 7 dias'],
  it: ['Nascondi per oggi', 'Nascondi per 7 giorni'],
  pl: ['Ukryj na dziś', 'Ukryj na tydzień'],
  cs: ['Skrýt pro dnešek', 'Skrýt na týden'],
  nl: ['Vandaag verbergen', 'Een week verbergen'],
  ms: ['Sembunyikan hari ini', 'Sembunyikan seminggu'],
  he: ['הסתרה להיום', 'הסתרה לשבוע'],
  hi: ['आज के लिए छिपाएँ', 'एक हफ़्ते के लिए छिपाएँ'],
  vi: ['Ẩn hôm nay', 'Ẩn trong một tuần'],
}

function dismissed(id, promo = false) {
  try {
    const saved = localStorage.getItem(`pp-hide:${id}`)
    if (promo && saved?.startsWith('until:')) {
      const until = Number(saved.slice(6))
      return Number.isSafeInteger(until) && Date.now() < until
    }
    return saved === today(promo)
  } catch {
    return false
  }
}

function ensureStyles() {
  if (document.querySelector('link[data-popup-styles], link[href="/__web/announcements.css"]'))
    return
  const link = element('link')
  link.rel = 'stylesheet'
  link.href = '/__web/announcements.css'
  link.dataset.popupStyles = ''
  document.head.append(link)
}

function appendMedia(container, item) {
  if (!item.mediaType || item.mediaType === 'none') return
  const url = item.mediaType === 'youtube' ? youtubeUrl(item.mediaUrl) : safeUrl(item.mediaUrl)
  const failure = () => {
    container.replaceChildren(
      element(
        'p',
        'pp-media-error',
        '미디어를 표시할 수 없습니다. 주소와 연결 상태를 확인해 주세요.',
      ),
    )
  }
  if (!url) {
    failure()
    return
  }
  let media
  if (item.mediaType === 'image') {
    media = element('img')
    media.alt = item.title || '안내 이미지'
    media.decoding = 'async'
    media.referrerPolicy = 'no-referrer'
  } else if (item.mediaType === 'youtube') {
    media = element('iframe')
    media.title = `${item.title || '안내'} 동영상`
    media.allow = 'fullscreen; encrypted-media; picture-in-picture'
    media.allowFullscreen = true
    media.referrerPolicy = 'strict-origin-when-cross-origin'
    media.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation')
  } else if (item.mediaType === 'video') {
    media = element('video')
    media.controls = true
    media.playsInline = true
    media.preload = 'metadata'
    media.muted = true
    media.setAttribute('aria-label', `${item.title || '안내'} 동영상`)
  } else return
  media.addEventListener('error', failure, { once: true })
  media.src = url
  container.append(media)
}

function externalLink(className, label, url) {
  const link = element('a', className, label)
  link.href = url
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  link.setAttribute('aria-label', `${label} (새 창)`)
  return link
}

// Size the media after wrapping the actual title, description and controls. Keep
// a separate scroll area for zoomed posters so closing never requires scrolling.
function fitPromo(dialog, media, promo) {
  const { image, shorts } = promo
  const ratio = image ? image.naturalWidth / image.naturalHeight : shorts ? 9 / 16 : 16 / 9
  dialog.style.setProperty('--pp-ratio', String(ratio))
  const fit = () => {
    if (!dialog.open) return
    const chrome = Array.from(dialog.children).reduce((sum, el) => sum + el.offsetHeight, 2)
    const height = Math.floor(
      parseFloat(getComputedStyle(dialog).maxHeight) - chrome + media.offsetHeight,
    )
    if (image) {
      media.style.setProperty('--pp-space', `${Math.max(64, height)}px`)
      return
    }
    const width = Math.floor(Math.min(media.clientWidth, Math.min(height, 380) * ratio))
    const playable = Math.min(width, width / ratio) >= 200
    if (playable && !media.firstChild) appendMedia(media, promo)
    if (!playable) media.replaceChildren()
    else media.firstChild.style.width = `${width}px`
  }
  fit()
  let frame
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(fit)
  })
  for (const child of dialog.children) observer.observe(child)
  window.addEventListener('resize', fit)
  dialog.addEventListener(
    'close',
    () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', fit)
    },
    { once: true },
  )
}

function appendPromo(content, dialog, promo) {
  const media = element('div', 'pp-media')
  content.append(media)
  if (promo.image) {
    const zoom = element('button', 'pp-zoom', '크게 보기')
    zoom.type = 'button'
    zoom.setAttribute('aria-pressed', 'false')
    zoom.addEventListener('click', () => {
      const large = dialog.classList.toggle('pp-enlarged')
      zoom.textContent = large ? '전체 보기' : '크게 보기'
      zoom.setAttribute('aria-pressed', String(large))
      media.scrollTop = 0
    })
    media.append(promo.image)
    content.append(zoom)
  } else {
    if (promo.shorts) media.classList.add('pp-shorts')
    content.append(externalLink('pp-youtube', '유튜브에서 보기', promo.mediaUrl))
  }
  return media
}

// Returns the dialog so callers may close it programmatically.
export function showPopup(item, { preview = false, onClose, promo = false } = {}) {
  ensureStyles()
  const previousFocus = document.activeElement
  const dialog = element('dialog', promo ? 'pp-dialog pp-promo' : 'pp-dialog')
  const titleId = `pp-title-${++dialogNumber}`
  dialog.setAttribute('aria-labelledby', titleId)
  const header = element('header', 'pp-header')
  const previewNote = '방문자의 숨김 설정에는 영향이 없습니다.'
  const heading =
    preview && promo ? `미리보기 · ${previewNote}` : preview ? '미리보기' : '새로운 소식'
  header.append(element('span', 'pp-eyebrow', heading))
  const close = element('button', 'pp-icon-close', '×')
  close.type = 'button'
  close.setAttribute('aria-label', '팝업 닫기')
  close.autofocus = true
  close.addEventListener('click', () => dialog.close())
  header.append(close)
  const content = element('div', 'pp-content')
  const title = element('h2', 'pp-title', item.title || '안내')
  title.id = titleId
  content.append(title)
  if (item.body) content.append(element('p', 'pp-body', item.body))
  const promoMedia = promo && appendPromo(content, dialog, item)
  if (!promo && item.mediaType && item.mediaType !== 'none') {
    const media = element('div', 'pp-media')
    appendMedia(media, item)
    content.append(media)
  }
  const linkUrl = safeUrl(item.linkUrl)
  if (linkUrl && (!promo || linkUrl.startsWith('https://')))
    content.append(externalLink('pp-link', item.linkLabel || '자세히 보기', linkUrl))
  const footer = element('footer', 'pp-footer')
  let hide
  function saveDismissal(value) {
    if (preview || !item.id) return
    try {
      localStorage.setItem(`pp-hide:${item.id}`, value)
    } catch {
      // Storage may be unavailable in private or restricted browsing.
    }
  }
  if (promo) {
    const lang = document.documentElement.lang
    const key = lang === 'zh-TW' ? lang : lang.split('-')[0]
    const labels = Object.hasOwn(hideLabels, key) ? hideLabels[key] : hideLabels.ko
    const choices = element('div', 'pp-periods')
    const addChoice = (label, value) => {
      const button = element('button', 'pp-period', label)
      button.type = 'button'
      button.addEventListener('click', () => {
        saveDismissal(value())
        dialog.close()
      })
      choices.append(button)
    }
    addChoice(labels[0], () => today(true))
    addChoice(labels[1], () => `until:${Date.now() + WEEK_MS}`)
    footer.append(choices)
  } else if (!preview) {
    hide = element('input')
    hide.type = 'checkbox'
    const label = element('label', 'pp-hide')
    label.append(hide, document.createTextNode('오늘 하루 보지 않기'))
    footer.append(label)
  } else footer.append(element('span', 'pp-preview-note', previewNote))
  const done = element('button', 'pp-close', '닫기')
  done.type = 'button'
  done.addEventListener('click', () => dialog.close())
  footer.append(done)
  dialog.append(header, content, footer)
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault()
    dialog.close()
  })
  dialog.addEventListener(
    'close',
    () => {
      if (hide?.checked) saveDismissal(today())
      dialog.querySelectorAll('video').forEach((video) => video.pause())
      dialog.remove()
      if (previousFocus?.isConnected && typeof previousFocus.focus === 'function')
        previousFocus.focus({ preventScroll: true })
      onClose?.()
    },
    { once: true },
  )
  document.body.append(dialog)
  try {
    dialog.showModal()
    if (promo) fitPromo(dialog, promoMedia, item)
    close.focus({ preventScroll: true })
  } catch (error) {
    dialog.remove()
    throw error
  }
  return dialog
}

function waitForOpening() {
  return new Promise((resolve) => {
    const started = performance.now()
    const check = () => {
      const root = document.documentElement
      const overlay = document.querySelector('.opening, #opening')
      const style = overlay && getComputedStyle(overlay)
      const visible =
        style &&
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        Number(style.opacity) > 0
      if ((!root.classList.contains('op') && !visible) || performance.now() - started >= 7900)
        resolve()
      else setTimeout(check, 100)
    }
    check()
  })
}

function promoPage(path, params) {
  if (params.has('new') || params.has('openPendingFile')) return false
  if (
    !['', '/index.html', '/app', '/ttokpumui', '/ttoksign', '/ttokrename', '/ttokconvert'].includes(
      path,
    )
  )
    return false
  return (
    !params.has('open') ||
    ['record', 'proposal', 'sign', 'rename', 'quiz', 'convert', 'organize'].includes(
      params.get('open'),
    )
  )
}

async function loadPromo(signal, preview) {
  const response = await fetch('/__web/promo.json', {
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
  })
  if (!response.ok) return null
  const { item } = await response.json()
  if (
    typeof item?.id !== 'string' ||
    !/^promo-[a-f0-9]{64}$/.test(item.id) ||
    typeof item.title !== 'string' ||
    !item.title.trim() ||
    typeof item.body !== 'string' ||
    !!item.imageUrl === !!item.youtubeUrl ||
    (!preview && dismissed(item.id, true))
  )
    return null
  const promo = {
    id: item.id,
    title: item.title,
    body: item.body,
    linkLabel: typeof item.buttonLabel === 'string' ? item.buttonLabel : '',
    linkUrl: item.buttonUrl,
  }
  if (item.imageUrl) {
    if (item.imageUrl !== `/__web/promo-media/${item.id}`) return null
    const image = element('img')
    image.alt = item.title
    image.referrerPolicy = 'no-referrer'
    image.src = item.imageUrl
    await image.decode()
    if (!image.naturalWidth || !image.naturalHeight) return null
    return { ...promo, image }
  }
  const embed = youtubeUrl(item.youtubeUrl)
  if (!embed) return null
  const shorts = new URL(item.youtubeUrl).pathname.startsWith('/shorts/')
  const id = new URL(embed).pathname.split('/').pop()
  return {
    ...promo,
    shorts,
    mediaType: 'youtube',
    mediaUrl: `https://www.youtube.com/watch?v=${id}`,
  }
}

async function init() {
  if (window.self !== window.top) return
  const params = new URLSearchParams(window.location.search)
  if (params.get('nopopup') === '1' || params.get('embed') === '1') return
  const path = window.location.pathname.replace(/\/$/, '')
  if (path === '/saenggibu' || (path === '/app' && params.get('open') === 'record')) return
  const placement = document.documentElement.dataset.popupPlacement
  if (!['home', 'app'].includes(placement)) return
  const allowPromo = placement === 'app' && promoPage(path, params)
  const preview = allowPromo && params.get('promoPreview') === '1'
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)
  let interacted = false
  const onInput = (event) => {
    if (event.isTrusted) interacted = true
  }
  if (allowPromo) {
    window.addEventListener('pointerdown', onInput, true)
    window.addEventListener('keydown', onInput, true)
  }
  try {
    // Fetch independently: an unavailable notice feed must not block a new promo,
    // and a slow or undecodable poster must not suppress regular notices.
    const notices = fetch('/__web/announcements.json', {
      signal: controller.signal,
      cache: 'no-cache',
      credentials: 'same-origin',
    })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null)
    const expired = new Promise((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(null), { once: true })
    })
    const [promo] = await Promise.all([
      allowPromo
        ? Promise.race([loadPromo(controller.signal, preview).catch(() => null), expired])
        : null,
      waitForOpening(),
    ])
    if (promo && !controller.signal.aborted && (preview || !dismissed(promo.id, true))) {
      if (interacted || document.querySelector('dialog[open], .dlg-back, #ended:not([hidden])'))
        return
      showPopup(promo, { promo: true, preview })
      return
    }
    if (preview) return
    const config = await notices
    if (config?.version !== 1 || !Array.isArray(config.items)) return
    for (const item of config.items.slice(0, 12)) {
      if (
        !item ||
        item.enabled !== true ||
        !Array.isArray(item.placements) ||
        !item.placements.includes(placement) ||
        !inDates(item) ||
        typeof item.id !== 'string' ||
        dismissed(item.id)
      )
        continue
      await new Promise((resolve) => showPopup(item, { onClose: resolve }))
    }
  } catch {
    // Announcements must never prevent the host application from opening.
  } finally {
    window.removeEventListener('pointerdown', onInput, true)
    window.removeEventListener('keydown', onInput, true)
    clearTimeout(timeout)
  }
}

if (document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', init, { once: true })
else void init()
