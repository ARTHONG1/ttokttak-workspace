import React from 'react'
import { createRoot } from 'react-dom/client'
import { productName } from '@genoffice/i18n'
import { TrialHome } from '../TrialHome'
import { GO_HOME_EVENT } from '../desktop-start'
import type { WorkFeatureId } from '../edition'
import { installHomeWebBridge } from './bridge'
import '@genoffice/ui/tokens.css'
import '@genoffice/ui/screentip.css'
import '../home.css'
import rabbit from './ace-rabbit.png'
import './home-web.css'

// the light home page at / (gateway.mjs): renders TrialHome, 똑딱업무 list and 똑딱수업 with
// no work space behind them. Only document editing / conversion / organization open /app.
// home-web.html names the page HangulAIWorkbench before any script runs, like every window.
const name = productName('ko')
document.title = name
installHomeWebBridge()

const LIGHT_FEATURE_PATHS: Partial<Record<WorkFeatureId, string>> = {
  record: '/saenggibu',
  proposal: '/ttokpumui',
  sign: '/ttoksign',
  rename: '/ttokrename',
  quiz: '/ttokquiz',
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
    <div className="home-web-frame">
      <header className="home-web-bar">
        <button
          type="button"
          className="home-web-brand"
          title="처음 화면"
          aria-label={`${name} 처음 화면`}
          data-testid="home-web-tab"
          onClick={() => {
            window.dispatchEvent(new Event(GO_HOME_EVENT))
            document.querySelector('.home-web-content > .trial')?.scrollTo(0, 0)
          }}
        >
          <img src={rabbit} width="36" height="36" alt="" draggable={false} />
          <span>{name}</span>
        </button>
        <a className="home-web-intro" data-testid="tab-intro" href="/intro">
          소개 및 다운로드
        </a>
      </header>
      <div className="home-web-content">
        <TrialHome onOpenWorkFeature={openWorkFeatureFromLightHome} />
      </div>
    </div>
  </React.StrictMode>,
)
