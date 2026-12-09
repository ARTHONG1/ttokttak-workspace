import React from 'react'
import { createRoot } from 'react-dom/client'
import { LocaleProvider } from '../locale'
import { TrialHome } from '../TrialHome'
import { GO_HOME_EVENT } from '../desktop-start'
import type { WorkFeatureId } from '../edition'
import { installHomeWebBridge } from './bridge'
import '@genoffice/ui/tokens.css'
import '@genoffice/ui/screentip.css'
import '../home.css'
import '../tabbar.css'
import './home-web.css'

// the light home page at / (gateway.mjs): renders TrialHome, 똑딱업무 list and 똑딱수업 with
// no work space behind them. Only document editing / conversion / organization / quiz open /app.
// home-web.html names the page HangulAIWorkbench before any script runs, like every window.
document.title = '똑딱작업실'
installHomeWebBridge()

const LIGHT_FEATURE_PATHS: Partial<Record<WorkFeatureId, string>> = {
  record: '/saenggibu',
  proposal: '/ttokpumui',
  sign: '/ttoksign',
}

function openWorkFeatureFromLightHome(id: WorkFeatureId): void {
  const lightPath = LIGHT_FEATURE_PATHS[id]
  if (lightPath) {
    window.location.assign(lightPath)
    return
  }
  window.location.assign('/app?open=' + encodeURIComponent(id))
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LocaleProvider initial="ko">
      <div className="home-web-frame">
        <div className="tab-bar home-web-bar" role="tablist" aria-label="똑딱작업실">
          <div className="tab-strip">
            <button
              type="button"
              role="tab"
              aria-selected="true"
              className="tab-item tab-home active"
              title="처음 화면"
              data-testid="home-web-tab"
              onClick={() => window.dispatchEvent(new Event(GO_HOME_EVENT))}
            >
              <span className="tab-title">똑딱작업실</span>
            </button>
          </div>
          <button
            type="button"
            className="tab-intro-btn"
            data-testid="tab-intro"
            onClick={() => window.location.assign('/intro')}
          >
            소개 및 다운로드
          </button>
        </div>
        <div className="home-web-content">
          <TrialHome onOpenWorkFeature={openWorkFeatureFromLightHome} />
        </div>
      </div>
    </LocaleProvider>
  </React.StrictMode>,
)
