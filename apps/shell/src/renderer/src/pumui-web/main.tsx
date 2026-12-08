import React from 'react'
import { createRoot } from 'react-dom/client'
import { LocaleProvider } from '../locale'
import { ProposalGenerator } from '../SpecialFeatures'
import { installPumuiWebBridge } from './bridge'
import '@genoffice/ui/tokens.css'
import '@genoffice/ui/screentip.css'
import '../special-features.css'
import './pumui-web.css'

// the light 품의서 생성 page at /ttokpumui (gateway.mjs): the 품의서 screen with no work space
// pumui-web.html names the page HangulAIWorkbench before any script runs, like every window
document.title = '똑딱 품의'
installPumuiWebBridge()

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LocaleProvider initial="ko">
      <div className="sf sf-web">
        <ProposalGenerator
          onBack={() => window.location.assign('/')}
          backLabel="똑딱작업실 전체 기능"
          showAiPicker={false}
          defaultExtractMode="v3"
        />
      </div>
    </LocaleProvider>
  </React.StrictMode>,
)
