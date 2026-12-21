import React from 'react'
import { createRoot } from 'react-dom/client'
import { LocaleProvider } from '../locale'
import { TtokRename } from './TtokRename'
import '@genoffice/ui/tokens.css'
import '@genoffice/ui/screentip.css'
import '../special-features.css'
// The shared video dialog uses the modal styles defined with the quiz tools.
import '../quiz-generator.css'
import './rename-web.css'

// the light 똑딱파일명 page at /ttokrename (gateway.mjs): files are renamed and saved in the
// browser; only their names (numbers masked) and the request go to /__web/rename-ai
// rename-web.html names the page HangulAIWorkbench before any script runs, like every window
document.title = '똑딱파일명'

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LocaleProvider initial="ko">
      <div className="sf sf-web">
        <TtokRename onBack={() => window.location.assign('/')} backLabel="똑딱작업실 전체 기능" />
      </div>
    </LocaleProvider>
  </React.StrictMode>,
)
