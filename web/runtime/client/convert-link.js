// The light home and the full web workspace render the same work cards. Keep the
// installed app's labels, commands and editor navigation entirely independent.
;(() => {
  const card = '.sf-work-card-convert'
  const list = '[data-hub="work"] .hub-list'
  // Match the other work cards without loading a YouTube player before a click.
  function addTutorial(visual) {
    const id = 'e57qD-8DrYc'
    const start = 3
    const title = '똑딱변환 사용법 영상'
    const video = document.createElement('div')
    video.className = 'sf-work-video'
    video.innerHTML = `
      <button type="button" class="sf-work-video-preview" aria-label="${title} 재생" data-testid="convert-video-card">
        <img loading="lazy" src="https://i.ytimg.com/vi/${id}/hqdefault.jpg" alt="">
        <span class="sf-work-play">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="7.2" fill="currentColor" />
            <path d="M6.4 5.2v5.6L10.9 8z" fill="var(--sf-card)" />
          </svg>
        </span>
        <span class="sf-work-video-label">${title}</span>
      </button>
      <a class="sf-work-youtube" target="_blank" rel="noopener noreferrer"
        href="https://www.youtube.com/watch?v=${id}&amp;t=${start}s">유튜브에서 보기 ↗</a>`
    const preview = video.querySelector('button')
    preview.addEventListener('click', () => {
      const player = document.createElement('div')
      player.className = 'sf-work-player'
      player.dataset.testid = 'convert-video-player'
      const frame = document.createElement('iframe')
      frame.title = title
      frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'
      frame.referrerPolicy = 'strict-origin-when-cross-origin'
      frame.src = `https://www.youtube.com/embed/${id}?rel=0&autoplay=1&start=${start}`
      frame.addEventListener('load', () => frame.focus(), { once: true })
      player.append(frame)
      preview.replaceWith(player)
    })
    visual.replaceWith(video)
  }
  const update = (root) => {
    const title = root.querySelector(card + ' .sf-card-title')
    if (title && title.textContent !== '똑딱변환') {
      title.textContent = '똑딱변환'
    }
    const visual = root.querySelector(card + ' .sf-work-visual')
    if (visual) addTutorial(visual)
    const tools = root.querySelector(list)
    if (tools?.textContent.includes('문서 변환')) {
      tools.textContent = tools.textContent.replace('문서 변환', '똑딱변환')
    }
  }
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue
        if (node.matches(card + ', ' + list)) update(node.parentElement || document)
        else if (node.childElementCount) update(node)
      }
    }
  }).observe(document, { childList: true, subtree: true })
  update(document)
  document.addEventListener(
    'click',
    (event) => {
      if (!event.target.closest?.(card + ' .sf-work-body')) return
      event.preventDefault()
      event.stopPropagation()
      window.top.location.assign('/ttokconvert')
    },
    true,
  )
})()
