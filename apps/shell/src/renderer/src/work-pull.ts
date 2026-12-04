/**
 * [웹앱에서 가져오기] in the 똑딱작업실 extension reads the work this page has ready through
 * window.__ttokttakWork (web edition only). A page that makes school work offers its
 * current work while it is open; the newest page comes first. Nothing is sent from here.
 */
export interface OfferedWork {
  /** the task id in the extension (neis-record, edufine-pumui) */
  feature: string
  text: string
}

type Offer = () => OfferedWork | null

const offers: Offer[] = []

/** offer this page's work to the extension; returns what withdraws the offer */
export function offerWork(offer: Offer): () => void {
  offers.unshift(offer)
  ;(window as unknown as { __ttokttakWork?: () => OfferedWork[] }).__ttokttakWork = () =>
    offers.flatMap((take) => {
      try {
        return take() ?? []
      } catch {
        return []
      }
    })
  return () => {
    const at = offers.indexOf(offer)
    if (at >= 0) offers.splice(at, 1)
  }
}
