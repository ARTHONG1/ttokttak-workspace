// Browser test page: a stand-in for a NEIS entry screen with its student grid.
// ?stuck=N makes Tab stay on row N (0 first); ?filled=1 puts a text into the first row.
import { mountFakeNeis } from './fake-neis-grid'

const q = new URLSearchParams(location.search)
function showGrid() {
  const stuck = q.get('stuck')
  const noEditor = q.get('noEditor')
  const mode = q.get('mode')
  const column =
    mode === 'behavior'
      ? '행동특성 및 종합의견'
      : mode === 'activity'
        ? '자율활동 특기사항'
        : '세부능력 및 특기사항'
  const title = document.createElement('h1')
  title.textContent =
    mode === 'behavior'
      ? '행동특성 및 종합의견'
      : mode === 'activity'
        ? '자율활동관리'
        : '과목별 세부능력 및 특기사항'
  document.body.append(title)
  const tab = document.createElement('div')
  tab.setAttribute('role', 'tab')
  tab.setAttribute('aria-selected', 'true')
  tab.textContent = '학생부자료기록'
  document.body.append(tab)
  for (const [name, value] of [
    ['학년', '3학년'],
    ['학급', '3반'],
    ['학기', '2학기'],
    ['과목', '과학'],
  ]) {
    const select = document.createElement('select')
    select.setAttribute('aria-label', name)
    select.add(new Option(value, value))
    document.body.append(select)
  }
  const fake = mountFakeNeis(
    document,
    [
      { name: '김하늘', text: q.get('filled') === '1' ? '지난 학기 글.' : '' },
      { name: '이바다' },
      { name: '박나래' },
      { name: '최우주' },
    ],
    {
      column,
      ...(stuck === null ? {} : { stuckAt: Number(stuck) }),
      ...(noEditor === null ? {} : { noEditorAt: Number(noEditor) }),
    },
  )
  Object.assign(window, { __neis: fake })
  document.documentElement.setAttribute('data-ttok-fake-neis', '')
}

addEventListener('DOMContentLoaded', () => {
  if (!q.has('login')) return showGrid()
  const login = document.createElement('button')
  login.textContent = '로그인'
  login.addEventListener('click', () => {
    login.remove()
    showGrid()
  })
  document.body.append(login)
})
