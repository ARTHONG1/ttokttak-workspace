import React from 'react'
import { createRoot } from 'react-dom/client'
import { LocaleProvider } from '../locale'
import { SchoolRecord } from '../record/SchoolRecord'
import { installRecordWebBridge } from './bridge'
import '@genoffice/ui/tokens.css'
import '@genoffice/ui/screentip.css'
import '../special-features.css'
import './record-web.css'

// the light 생기부 page at /saenggibu (gateway.mjs): the 생기부 screen with no work space
// record-web.html names the page HangulAIWorkbench before any script runs, like every window
document.title = '똑딱 생기부'
installRecordWebBridge()

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LocaleProvider initial="ko">
      <div className="sf sf-web">
        <SchoolRecord
          onBack={() => window.location.assign('/')}
          backLabel="똑딱작업실 전체 기능"
          showAiPicker={false}
        />
      </div>
    </LocaleProvider>
  </React.StrictMode>,
)
