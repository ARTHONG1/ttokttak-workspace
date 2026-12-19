// Local preview of the web edition: the same desktop shell and editors (apps/*/out) that the
// Cloud Run service and the installed app run, served on http://127.0.0.1:5188 for the editor preview.
// AI goes to Vertex Gemini with the signed-in gcloud account (gcloud auth print-access-token).
// Usage: GOOGLE_CLOUD_PROJECT=<your-project> node web/scripts/local-preview.mjs
// (VERTEX_GCLOUD=<path to gcloud> when gcloud is not on PATH)
import { homedir } from 'node:os'
import { join } from 'node:path'

if (!process.env.GOOGLE_CLOUD_PROJECT) {
  console.error('Set GOOGLE_CLOUD_PROJECT to the Google Cloud project that runs Vertex AI.')
  process.exit(1)
}
process.env.PORT ||= '5188'
process.env.WEB_HOST ||= '127.0.0.1'
// Only the local preview opens the 알림·홍보 관리 screen (popup-routes.mjs).
process.env.WEB_POPUP_EDITOR = '1'
// the checked-out 알림·홍보 목록 (ARTHONG1/ttokttak-notice): the 관리 screen saves into it, and
// 게시하기 pushes it to GitHub, where the web and the desktop app read it
process.env.WEB_NOTICE_REPO ||= join(homedir(), 'Documents', 'ttokttak-notice')
process.env.VERTEX_LOCATION ||= 'global'
process.env.WEB_SESSIONS_ROOT ||= '/tmp/hs-preview'
if (!process.env.VERTEX_ACCESS_TOKEN) process.env.VERTEX_GCLOUD ||= 'gcloud'
// each session runs with its own HOME, so point gcloud at the real account's config
process.env.CLOUDSDK_CONFIG ||= join(homedir(), '.config', 'gcloud')

await import('./build-convert.mjs')
await import('../runtime/gateway.mjs')
