// The light home and the full web workspace render the same work cards. Keep the
// installed app's labels, commands and editor navigation entirely independent.
;(() => {
  const card = '.sf-work-card-convert'
  const list = '[data-hub="work"] .hub-list'
  const update = (root) => {
    const title = root.querySelector(card + ' .sf-card-title')
    if (title && title.textContent !== '똑딱변환') {
      title.textContent = '똑딱변환'
      root.querySelector(card + ' .sf-work-visual')?.setAttribute('aria-label', '똑딱변환 열기')
    }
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
      if (!event.target.closest?.(card + ' button')) return
      event.preventDefault()
      event.stopPropagation()
      window.top.location.assign('/ttokconvert')
    },
    true,
  )
})()
