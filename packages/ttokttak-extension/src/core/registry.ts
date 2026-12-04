/**
 * The tasks of 똑딱작업실, in the order the popup shows them. Adding a task is one line here
 * plus its folder in src/features/<id>/ (see ADDING-A-FEATURE.ko.md). Only names live here:
 * the page part is joined in src/ext/page-main.ts, so the background and the popup stay free
 * of task code.
 */
import type { FeatureInfo, SiteId } from './feature'

export const FEATURES: readonly FeatureInfo[] = [
  {
    id: 'neis-record',
    title: '생기부',
    site: 'neis',
    send: '나이스로 보내기',
    before: '어느 화면에서 눌러도 나이스 입력 화면까지 이동해 채워요.',
  },
  {
    id: 'edufine-pumui',
    title: '품의',
    site: 'edufine',
    send: 'K-에듀파인으로 보내기',
    before: 'K-에듀파인 품의등록 화면에서 예산 줄과 물품·용역 구분을 고른 뒤',
  },
]

export const featuresOf = (site: SiteId): FeatureInfo[] => FEATURES.filter((f) => f.site === site)

export const featureInfo = (id: string): FeatureInfo | undefined =>
  FEATURES.find((f) => f.id === id)
