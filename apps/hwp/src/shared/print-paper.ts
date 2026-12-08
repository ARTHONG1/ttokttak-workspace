/** Paper sides in mm: ISO A3–A5, JIS B4–B5, US Letter, Legal and Tabloid. */
const PAPER_SIDES_MM = [148, 182, 210, 215.9, 257, 279.4, 297, 355.6, 364, 420, 431.8]
/**
 * A side within this of a paper side is that side. The file keeps lengths in whole
 * HWPUNIT and the editor gives pages to a tenth of a pixel, so an A4 page comes out
 * 296.99 mm; printed so, a printer takes it for a paper it does not have.
 */
const PAPER_SNAP_MM = 0.05

/**
 * A page side in CSS pixels as mm, on the paper side it is meant to be when it is one.
 * Shared by the editor's print (main/print-document.ts) and the web 똑딱서명 page, which
 * draws the same print pages in the browser (apps/shell sign-web/hwp-to-pdf.ts).
 */
export function sideMm(px: number): number {
  const mm = (px * 25.4) / 96
  const paper = PAPER_SIDES_MM.find((side) => Math.abs(side - mm) <= PAPER_SNAP_MM)
  return paper ?? Math.round(mm * 1000) / 1000
}
