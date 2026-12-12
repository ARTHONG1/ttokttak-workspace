import type { Lang } from '@genoffice/i18n'
import { isWebEdition } from './edition'
import { useI18n } from './locale'
import './web-maker-banner.css'

const developer: Record<Lang, string> = {
  zh: '开发者',
  en: 'Developer',
  ja: '開発者',
  ko: '개발자',
  fr: 'Développeur',
  de: 'Entwickler',
  es: 'Desarrollador',
  th: 'ผู้พัฒนา',
  id: 'Pengembang',
  ru: 'Разработчик',
  ar: 'المطوّر',
  pt: 'Desenvolvedor',
  it: 'Sviluppatore',
  pl: 'Twórca',
  cs: 'Vývojář',
  nl: 'Ontwikkelaar',
  ms: 'Pembangun',
  he: 'מפתח',
  hi: 'डेवलपर',
  'zh-TW': '開發者',
  vi: 'Nhà phát triển',
}

export function WebMakerBanner() {
  const { lang } = useI18n()
  if (!isWebEdition()) return null

  return (
    <div className="web-maker">
      <a href="https://classddok.com/about" target="_blank" rel="noopener noreferrer">
        <span className="web-maker-mark" aria-hidden="true">
          똑
        </span>
        <span>{developer[lang]} AI찬우쌤</span>
        <span aria-hidden="true">↗</span>
      </a>
      <a
        className="web-maker-ace"
        href="https://www.instagram.com/ace_teachers/"
        target="_blank"
        rel="noopener noreferrer"
      >
        ACE 연구회 <span aria-hidden="true">↗</span>
      </a>
    </div>
  )
}
