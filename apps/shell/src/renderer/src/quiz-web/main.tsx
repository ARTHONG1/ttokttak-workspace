import React from 'react'
import { createRoot } from 'react-dom/client'
import { LocaleProvider } from '../locale'
import { QuizGenerator } from '../QuizGenerator'
import { installQuizWebBridge } from './bridge'
import '@genoffice/ui/tokens.css'
import '@genoffice/ui/screentip.css'
import '../special-features.css'
import '../quiz-generator.css'
import './quiz-web.css'

// the light 똑딱퀴즈 page at /ttokquiz (gateway.mjs): the quiz screen with no work space
// quiz-web.html names the page HangulAIWorkbench before any script runs, like every window
document.title = '똑딱 퀴즈'
installQuizWebBridge()

const Studio = React.lazy(() => import('./worksheet/WorksheetStudio'))
function Worksheet(props: React.ComponentProps<typeof Studio>) {
  return (
    <React.Suspense fallback={<div role="status">학습지 디자인실을 열고 있어요…</div>}>
      <Studio {...props} />
    </React.Suspense>
  )
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LocaleProvider initial="ko">
      <div className="sf sf-web">
        <QuizGenerator
          onBack={() => window.location.assign('/')}
          backLabel="똑딱작업실 전체 기능"
          showAiPicker={false}
          Worksheet={Worksheet}
        />
      </div>
    </LocaleProvider>
  </React.StrictMode>,
)
