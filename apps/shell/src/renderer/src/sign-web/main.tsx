import React from 'react'
import { createRoot } from 'react-dom/client'
import { LocaleProvider } from '../locale'
import { TtokSign } from '../sign/TtokSign'
import { installSignWebBridge } from './bridge'
import '@genoffice/ui/tokens.css'
import '@genoffice/ui/screentip.css'
import '../special-features.css'
import './sign-web.css'

// the light 똑딱서명 page at /ttoksign (gateway.mjs): the 똑딱서명 screen with no work space,
// and no document sent to the server (bridge.ts)
// sign-web.html names the page HangulAIWorkbench before any script runs, like every window
document.title = '똑딱서명'
installSignWebBridge()

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LocaleProvider initial="ko">
      <div className="sf sf-web">
        <TtokSign
          onBack={() => window.location.assign('/')}
          backLabel="똑딱작업실 전체 기능"
          documentHint="PDF나 한글(HWP·HWPX) 문서를 올리면 이 컴퓨터 안에서 PDF로 바꿔서 보여 드려요. 문서는 서버로 보내지 않아요."
          convertHint="한글 문서는 처음 한 번 준비하느라 조금 더 걸려요."
        />
      </div>
    </LocaleProvider>
  </React.StrictMode>,
)
