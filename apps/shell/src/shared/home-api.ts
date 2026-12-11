import type {
  AiChatResponse,
  AiMediaProviderConfig,
  AiMediaProviderId,
  AiMediaProviderMeta,
  AiProviderMeta,
  AiSearchProviderId,
  AiSearchProviderMeta,
  AiSettings,
  AiStreamChunk,
  AiStreamRequest,
  CodexModelCatalog,
  FreeAiConnectResult,
  FreeAiProviderId,
  FreeAiQuota,
} from '@genoffice/ai-provider'
import type { UpdateChannel, UpdateUiState } from './update-api'
import type {
  OrganizeOpenResult,
  OrganizeProgress,
  OrganizeRunRequest,
  OrganizeRunResult,
  OrganizeUnitsResult,
} from './organize-api'
import type { ShownNotices } from './notices'
import type {
  ConvertFormat,
  ConvertOpenResult,
  ConvertProgress,
  ConvertRunResult,
} from './convert-api'
import type { KbFileInfo, KbReadPage, KbSearchHit } from '@genoffice/agent-core'
import type { AiPanelPrefs } from '@genoffice/ui/ai-panel-prefs'
import type { DirectTransfer, DirectFeature, DirectTransferProgress } from './direct-transfer-api'

/** UI language; kept self-contained here (mirrors Lang in @genoffice/i18n) */

export type UiLanguage =
  | 'zh'
  | 'en'
  | 'ja'
  | 'ko'
  | 'fr'
  | 'de'
  | 'es'
  | 'th'
  | 'id'
  | 'ru'
  | 'ar'
  | 'pt'
  | 'it'
  | 'pl'
  | 'cs'
  | 'nl'
  | 'ms'
  | 'he'
  | 'hi'
  | 'zh-TW'
  | 'vi'

/** UI theme preference */
export type UiTheme = 'light' | 'dark' | 'system'

/**
 * Document page theme preference (genoffice#1811): what the editors' canvas/paper does
 * relative to the UI theme. 'follow' reproduces the previous single-theme
 * behavior; 'light'/'dark' pin the paper regardless of the UI theme.
 */
export type DocTheme = 'follow' | 'light' | 'dark'

/** mirrors AUTHOR_NAME_MAX in @genoffice/electron-utils (the renderer cannot import it) */
export const AUTHOR_NAME_MAX = 120

export interface AuthorNameSetting {
  /** stored override; '' means "use fallback" */
  value: string
  /** the OS account name */
  fallback: string
}

/** shell-wide AutoSave default for every editor; updatedAt is 0 until first set */
export interface AutoSaveDefault {
  on: boolean
  updatedAt: number
}

/** local MCP server state (persisted in userData/app-settings.json) */
export interface McpStatus {
  running: boolean
  enabled: boolean
  port: number
  /** headless generation (create_docx without opening the UI) is allowed */
  background: boolean
  /** server/tool activity is recorded to the local log file */
  logging: boolean
  /** base URL when running, else null */
  url: string | null
  /** capability families the running build exposes, e.g. ['docs', 'slides'] */
  capabilities: string[]
  /** present when the last start attempt failed (e.g. port in use) */
  error?: string
}

/** a recent file entry shown on the home screen; type derives from the extension */
/** what 특화 기능 > 품의서 생성 reads a cart from (the original's 이미지·한글·PDF·엑셀 buttons) */
export type CartFileKind = 'image' | 'hwp' | 'pdf' | 'excel'

/** a cart read from a file: its text, or an image for the AI to read */
export type CartFileResult =
  | { ok: true; kind: 'text'; name: string; text: string; truncated: boolean }
  | { ok: true; kind: 'image'; name: string; mime: string; base64: string }
  | { ok: false; error: string }

/** 특화 기능 > 퀴즈 생성기: the 학습 자료 read from a file or a YouTube video */
export type QuizSourceResult =
  { ok: true; name: string; text: string; truncated: boolean } | { ok: false; error: string }

/**
 * 똑딱업무 > 똑딱서명: the picked document as a PDF to sign. `name` is the file's name
 * without its extension; `converted` says the PDF was made from another format.
 */
export type SignDocumentResult =
  | {
      ok: true
      name: string
      bytes: Uint8Array
      converted: boolean
      /** what the conversion left out (e.g. a workbook's sheets too large for a PDF) */
      notes?: string[]
    }
  | { ok: false; error: string }

/** what a quiz is saved as: the bytes the page made, under the name it suggests */
export interface QuizSaveRequest {
  name: string
  /** the filter shown in the save dialog, e.g. 'PDF' with ['pdf'] */
  filterName: string
  extensions: string[]
  bytes: Uint8Array
}

export interface RecentEntry {
  path: string
  name: string
  /** lowercased extension without the dot ('docx' | 'xlsx' | 'pptx') */
  ext: string
  /** last-modified time, ms since epoch */
  mtimeMs: number
  /** file size in bytes */
  sizeBytes: number
  /** whether the user starred this file */
  starred: boolean
  /** the starred group this file belongs to (absent when ungrouped); only
      populated by the starred() query — the other list queries omit it */
  group?: string
  /** the path failed to stat (disconnected drive, moved, deleted) — kept
      listed like Word's recents instead of silently dropped (r158) */
  missing?: boolean
}

/** paged query for the home file lists */
export interface RecentQuery {
  /** number of entries to skip (default 0) */
  offset?: number
  /** page size; 0 returns no entries but still reports totals (default 50) */
  limit?: number
  /** restrict to one extension ('docx' | 'xlsx' | 'pptx'); omit for all */
  ext?: string
  /** starred() only: restrict to one starred group; omit for all */
  group?: string
}

export interface RecentPage {
  entries: RecentEntry[]
  /** total matching the query's ext filter */
  total: number
  /** total ignoring the ext filter (for the sidebar counters) */
  totalAll: number
}

/** local file search over names, folders and extracted text */
export interface FileSearchQuery {
  q: string
  /** sidebar filter key ('docx' | 'xlsx' | ...); omit for all */
  ext?: string
  offset?: number
  limit?: number
}

export interface FileSearchSnippetPart {
  text: string
  hit: boolean
}

export interface FileSearchHit extends RecentEntry {
  /** excerpt around the first content match; null when only the name or folder matched */
  snippet: FileSearchSnippetPart[] | null
  /** folded query fragments the file matched; highlight them in the name and folder */
  needles: string[]
}

/**
 * Endpoints the search reranker can judge against. The hosted Jev routes are
 * OpenRouter and TypeSafe's own API; Perplexity, Cloudflare and Liquid AI host
 * their own decision models; Kev and Rizzo Flow are local /v1/systemone
 * servers; `custom` points at any other /v1/systemone-compatible server.
 */
export type DecisionEndpoint =
  'openrouter' | 'direct' | 'perplexity' | 'liquid' | 'cloudflare' | 'kev' | 'rizzo' | 'custom'

/** home search options persisted in app-settings.json under `fileSearch` */
export interface FileSearchSettings {
  /** send the top local hits to a decision model for reranking; default off */
  rerank: boolean
  endpoint: DecisionEndpoint
  /** one API key per endpoint; local endpoints (kev/rizzo/custom) may stay empty */
  keys: Record<DecisionEndpoint, string>
  /** `custom` endpoint only: base URL of a /v1/systemone-compatible server */
  customBaseUrl: string
  /** `custom` endpoint only: model id the server expects */
  customModel: string
  /** `cloudflare` endpoint only: Workers AI account id */
  cloudflareAccountId: string
  /** `cloudflare` endpoint only: Workers AI model path, e.g. @cf/cloudflare/clef or @cf/cloudflare/clef-omni */
  cloudflareModel: string
}

export interface FileSearchRerank {
  /** paths in the decision model's order, most relevant first; paths not judged keep their local order after these */
  order: string[]
  /** calibrated 0–2 relevance per judged path */
  scores: Record<string, number>
}

export interface FileSearchPage {
  hits: FileSearchHit[]
  total: number
  index: {
    indexed: number
    pending: number
    scanning: boolean
  }
}

/**
 * Default-app ownership of the Office document types. `others` lists the apps
 * (display names) currently holding at least one type; `manualOnly` means the
 * platform (Windows) only lets us open the system page.
 */
export interface DefaultAppStatus {
  state: 'unsupported' | 'unknown' | 'default' | 'other'
  others: string[]
  manualOnly: boolean
}

export interface HomeApi {
  /** Desktop-only deterministic browser input; never invokes AI or an extension. */
  directTransfer: DirectTransfer
  onDirectTransferProgress(handler: (progress: DirectTransferProgress) => void): () => void
  cancelDirectTransfer(requestId: string): Promise<boolean>
  getDirectTransferOrigin(feature: DirectFeature): Promise<string | null>
  setDirectTransferOrigin(feature: DirectFeature, origin: string | null): Promise<boolean>
  /** unified recents across document types, newest first (paged) */
  recents(query?: RecentQuery): Promise<RecentPage>
  /** search indexed files by name, folder and content */
  searchFiles(query: FileSearchQuery): Promise<FileSearchPage>
  /** decision-model order for the hits currently shown (≤ 20 paths); null when reranking is off or unavailable */
  rerankSearch(query: { q: string; paths: string[] }): Promise<FileSearchRerank | null>
  getFileSearchSettings(): Promise<FileSearchSettings>
  setFileSearchSettings(patch: Partial<FileSearchSettings>): Promise<FileSearchSettings>
  /** one two-document judgement against the (possibly unsaved) settings */
  testFileSearchRerank(settings: FileSearchSettings): Promise<{ ok: boolean; error?: string }>
  /** starred files (independent of the recent list), newest first (paged) */
  starred(query?: RecentQuery): Promise<RecentPage>
  /** starred group names that currently have at least one file, in creation order */
  starredGroups(): Promise<string[]>
  /** put each starred path into `group` (null = remove from its group) */
  setStarredGroup(paths: string[], group: string | null): Promise<void>
  /** stat a specific set of paths (project view); unstat-able files come back flagged `missing` */
  statPaths(paths: string[]): Promise<RecentEntry[]>
  /** star / unstar a file */
  toggleStar(path: string): Promise<void>
  // ---- knowledge-base ask panel: the reader's starred corpus, askable ----
  /** the starred corpus as the AI's knowledge base (`scope`: only the run's group, see kbOpenScope) */
  kbList(scope?: string): Promise<KbFileInfo[]>
  /** full-text search over the corpus (`scope`: only the run's group) */
  kbSearch(query: { q: string; limit?: number }, scope?: string): Promise<KbSearchHit[]>
  /** one page of a corpus file's parsed text (path must be in kbList; with `scope`, in the run's group) */
  kbRead(path: string, offset: number, scope?: string): Promise<KbReadPage>
  /** open a run narrowed to one starred group; main mints the scope and keeps the narrowing.
   *  Rejects when the group has no starred files (the run must not widen to all) */
  kbOpenScope(group: string): Promise<string>
  /** the narrowed run is over */
  kbCloseScope(scope: string): Promise<void>
  /** write the AI's markdown as a new .md / .docx in the save folder; resolves to its path */
  kbCreateDocument(request: {
    title: string
    format: 'md' | 'docx'
    content: string
  }): Promise<{ path: string }>
  /** the user's AI provider settings (shared with every app's panel) */
  aiGetSettings(): Promise<AiSettings>
  /** one streamed model turn over the shared ai:stream handler */
  aiStream(request: AiStreamRequest): Promise<void>
  aiStreamCancel(requestId: string): Promise<void>
  /** subscribe to stream chunks; returns unsubscribe */
  onAiStream(handler: (chunk: AiStreamChunk) => void): () => void
  /** 특화 기능 > 품의서 생성: pick a file of one kind and read its cart text (null = canceled) */
  readCartFile(kind: CartFileKind): Promise<CartFileResult | null>
  /** 특화 기능 > 퀴즈 생성기: pick a PDF or Hangul file and read its text (null = canceled) */
  readQuizFile(kind: 'pdf' | 'hwp'): Promise<QuizSourceResult | null>
  /** 특화 기능 > 퀴즈 생성기: the captions of a YouTube video */
  readYoutubeTranscript(url: string): Promise<QuizSourceResult>
  /** 똑딱서명: pick a document and get it as a PDF (null = canceled) */
  openSignDocument(): Promise<SignDocumentResult | null>
  /** 똑딱서명: a document dropped on the page (a path from pathForFile) */
  openSignPath(paths: string[]): Promise<SignDocumentResult>
  /** 문서 변환: pick a document and get the formats it can be made into (null = canceled) */
  openConvertDocument(): Promise<ConvertOpenResult | null>
  /** 문서 변환: a document dropped on the page (a path from pathForFile) */
  openConvertPath(paths: string[]): Promise<ConvertOpenResult>
  /** 문서 변환: make the picked document (by its token) into one format */
  runConvert(token: string, format: ConvertFormat): Promise<ConvertRunResult>
  /** 문서 변환: which step of the running conversion has started; returns the unsubscribe */
  onConvertProgress(handler: (progress: ConvertProgress) => void): () => void
  /** 똑딱정리: pick documents (one, or several of one kind) and get the cards they can have (null = canceled) */
  openOrganizeDocuments(): Promise<OrganizeOpenResult | null>
  /** 똑딱정리: more documents of the same kind, for a join (null = canceled) */
  addOrganizeDocuments(token: string): Promise<OrganizeOpenResult | null>
  /** 똑딱정리: documents dropped on the page (paths from pathForFile) */
  openOrganizePaths(paths: string[]): Promise<OrganizeOpenResult>
  /** 똑딱정리: documents dropped on the page while some are up, for a join */
  addOrganizePaths(token: string, paths: string[]): Promise<OrganizeOpenResult>
  /** 똑딱정리: the pages (slides, parts) of one picked document, for the picker */
  organizeUnits(token: string, fileId: string): Promise<OrganizeUnitsResult>
  /** 똑딱정리: a picked PDF's bytes, for the picker's page pictures */
  organizePdfBytes(token: string, fileId: string): Promise<Uint8Array | null>
  /** 똑딱정리: one page of a picked Hangul document as SVG, for the picker */
  organizePageSvg(token: string, fileId: string, page: number): Promise<string | null>
  /** 똑딱정리: do one tidy-up and get the result to save */
  runOrganize(request: OrganizeRunRequest): Promise<OrganizeRunResult>
  /** 똑딱정리: what the running tidy-up is doing; returns the unsubscribe */
  onOrganizeProgress(handler: (progress: OrganizeProgress) => void): () => void
  /** 똑딱정리: the page went away; the picked files are let go */
  closeOrganize(token: string): Promise<void>
  /** 특화 기능: save bytes the page made where the user picks; resolves to the path (null = canceled) */
  saveFeatureFile(request: QuizSaveRequest): Promise<string | null>
  /** the home: today's promos (and the desktop app's popups) from the 알림·홍보 목록 */
  notices(): Promise<ShownNotices>
  /** 특화 기능: the bytes of a template the app ships (quiz worksheets, the QuizN sheet) */
  readFeatureAsset(name: string): Promise<Uint8Array | null>
  /** 특화 기능 · 똑딱수업: open one of the fixed partner or class-tool sites in the browser */
  openFeatureLink(
    site:
      | 'blooket'
      | 'quizn'
      | 'aceCanvas'
      | 'aceCanvasVideo'
      | 'banjjak'
      | 'banjjakVideo'
      | 'ttokSignVideo'
      | 'recordVideo'
      | 'pumuiVideo'
      | 'recordDesktopVideo'
      | import('./intro-links').IntroLinkKey,
  ): Promise<void>
  /** open the in-app manual, at `topic` (a help topic id) when given */
  openHelp(topic?: string): Promise<void>
  /** open an existing file, routing to the right module by extension; false if unavailable */
  openPath(path: string): Promise<boolean>
  /** file picker accepting every supported extension, then routes */
  browse(): Promise<void>
  /** open a docs window at its start screen; `dir` = folder the first save should land in */
  newDoc(opts?: NewFileOpts): Promise<void>
  /** open a sheets window */
  newSheet(opts?: NewFileOpts): Promise<void>
  /** open a slides tab at its start screen (open-a-pptx) */
  newSlide(opts?: NewFileOpts): Promise<void>
  /** open a blank markdown editor tab */
  newMarkdown(opts?: NewFileOpts): Promise<void>
  /** open a blank html editor tab */
  newHtml(opts?: NewFileOpts): Promise<void>
  /** open a new, untitled mind map tab */
  newMindmap(opts?: NewFileOpts): Promise<void>
  /** open a blank HWP editor tab; the file is named at its first save */
  newHwp(opts?: NewFileOpts): Promise<void>
  /** create a blank single-page PDF in the default save folder and open it */
  newPdf(opts?: NewFileOpts): Promise<void>
  /** drop entries from the recent list (does not touch the files) */
  removeRecent(paths: string[]): Promise<void>
  /** unstar files in bulk (Starred view selection bar); the recents list and the files are untouched */
  unstarPaths(paths: string[]): Promise<void>
  /** reveal the file in Finder / Explorer */
  revealPath(path: string): Promise<void>
  /** rename the file on disk (same directory) and update the recent list */
  renameFile(path: string, newName: string): Promise<RenameResult>
  /** copy the file next to itself (localized "copy" suffix before .ext) and record it as recent */
  duplicateFile(path: string): Promise<void>
  /** move files to the trash and drop them from the recent list */
  deleteFiles(paths: string[]): Promise<void>
  /** open the OS trash, where deleted files can be restored */
  openTrash(): Promise<void>
  /** the tree roots: the default save folder first, then the folders the user added */
  folderRoots(): Promise<FolderRoot[]>
  /** directory picker; the chosen folder joins the tree in place (nothing is copied or moved) */
  addFolderRoot(): Promise<FolderRoot | null>
  /** OS paths dropped on the Folders panel: folders join the tree, documents open */
  dropFolderRoots(paths: string[]): Promise<FolderRoot[]>
  /** take an added folder off the list; the disk is untouched */
  removeFolderRoot(path: string): Promise<void>
  /** absolute path of a File from an OS drag (Electron webUtils) */
  pathForFile(file: File): string
  /** one level of the tree: sub-folders + supported files directly inside `dir` */
  listFolder(dir: string): Promise<FolderListing>
  /** create `parent/name`; resolves to the new path */
  createFolder(parent: string, name: string): Promise<RenameResult>
  /** rename a folder in place (files inside keep their recents/stars/chat history) */
  renameFolder(dir: string, newName: string): Promise<RenameResult>
  /** move files and/or folders into `targetDir` */
  movePaths(paths: string[], targetDir: string, onConflict: MoveConflictPolicy): Promise<MoveResult>
  /** move a folder (and everything inside) to the trash */
  deleteFolder(dir: string): Promise<void>
  /** a folder under the root changed on disk (created/renamed/deleted/moved, from anywhere) */
  onFolderChanged(handler: (dirs: string[]) => void): () => void
  /** current UI language (persisted in userData/app-settings.json) */
  getLanguage(): Promise<UiLanguage>
  /** switch + persist the UI language; main rebuilds its menus to match */
  setLanguage(lang: UiLanguage): Promise<void>
  /** current update channel (persisted in userData/app-settings.json; default 'stable') */
  getUpdateChannel(): Promise<UpdateChannel>
  /** switch + persist the update channel; triggers an immediate update check */
  setUpdateChannel(channel: UpdateChannel): Promise<void>
  /** whether the launch and periodic background update checks run (default on) */
  getAutoUpdateCheck(): Promise<boolean>
  setAutoUpdateCheck(on: boolean): Promise<void>
  /** a tab asked for the settings modal (composer model chip → AI Model section) */
  onOpenSettings(handler: (target: { section: string }) => void): () => void
  /** app version (from package.json / electron app.getVersion) */
  getAppVersion(): Promise<string>
  /** live updater state (null until an update was first seen); Settings → About */
  getUpdateState(): Promise<UpdateUiState | null>
  /** re-open the (minimized) update dialog; a not-yet-started download also starts */
  openUpdateDialog(): Promise<boolean>
  /** Settings → About: check the release feed now; the main process shows the outcome */
  checkForUpdates(): Promise<void>
  onUpdateStateChanged(handler: (state: UpdateUiState) => void): () => void
  /** whether the first-run onboarding has been completed or skipped (persisted in userData/app-settings.json) */
  onboardingSeen(): Promise<boolean>
  /** mark onboarding done */
  setOnboardingSeen(): Promise<boolean>
  /** current UI theme preference (persisted in userData/app-settings.json) */
  getTheme(): Promise<UiTheme>
  /** switch + persist the UI theme; broadcasts 'app:theme-changed' to all web contents */
  setTheme(theme: UiTheme): Promise<void>
  /** current document page theme preference (genoffice#1811, persisted in userData/app-settings.json) */
  getDocumentTheme(): Promise<DocTheme>
  /** switch + persist the document page theme; broadcasts 'app:document-theme-changed' to all web contents */
  setDocumentTheme(theme: DocTheme): Promise<void>
  /** AutoSave default applied by every editor window (persisted in userData/app-settings.json) */
  getAutoSaveDefault(): Promise<AutoSaveDefault>
  /** persist the AutoSave default; broadcasts 'app:auto-save-default-changed' to all web contents */
  setAutoSaveDefault(on: boolean): Promise<void>
  /** current local MCP server state (running/enabled/port/url) */
  getMcpStatus(): Promise<McpStatus>
  /** enable/disable the MCP server and/or change its port/background/logging; applies and persists, returns the new state */
  setMcpSettings(patch: {
    enabled?: boolean
    port?: number
    background?: boolean
    logging?: boolean
  }): Promise<McpStatus>
  /** last MCP log lines (empty when logging has never been on) */
  getMcpLogs(): Promise<string[]>
  /** truncate the MCP log file */
  clearMcpLogs(): Promise<void>
  /** reveal the MCP log file in the file manager (created empty when missing) */
  openMcpLogFile(): Promise<void>
  /** name on comments and tracked changes; `value` is the stored override ('' = use `fallback`, the OS account) */
  getAuthorName(): Promise<AuthorNameSetting>
  /** persist; broadcasts 'app:author-name-changed' (the effective name) to all web contents */
  setAuthorName(value: string): Promise<AuthorNameSetting>
  /** AI panel text size + chat-input spellcheck (persisted in userData/app-settings.json) */
  getAiPanelPrefs(): Promise<AiPanelPrefs>
  /** merge + persist; broadcasts 'app:ai-panel-prefs-changed' to all web contents */
  setAiPanelPrefs(patch: Partial<AiPanelPrefs>): Promise<AiPanelPrefs>
  /** effective default save folder for new/untitled files (configured in userData/app-settings.json, falls back to <Documents>/GenOffice) */
  getDefaultSaveDir(): Promise<string>
  /** directory picker to change the default save folder; resolves to the new folder, or null when canceled or the pick was unusable */
  pickDefaultSaveDir(): Promise<string | null>
  /** who opens .docx/.xlsx/.pptx today (Settings → General "default app" row) */
  getDefaultAppStatus(): Promise<DefaultAppStatus>
  /** claim the Office types (mac/linux) or open the system Default Apps page (win); resolves to the refreshed status */
  setDefaultApp(): Promise<DefaultAppStatus>
  /** theme switched anywhere (broadcast from the main process) */
  onThemeChanged(handler: (theme: UiTheme) => void): () => void
  /** document page theme switched anywhere (broadcast from the main process) */
  onDocumentThemeChanged(handler: (theme: DocTheme) => void): () => void
  /** open the public GitHub repository in the default browser */
  openGitHubRepo(): Promise<void>
  /**
   * Show what the app would contribute (version, OS, UI language), copy it,
   * and open the feedback survey in the browser. The app sends nothing itself.
   */
  openFeedbackSurvey(): Promise<void>
  /** open the bundled license and copyright notices (THIRD-PARTY-NOTICES.txt) */
  openLicenseNotices(): Promise<void>
  /** start an e-mail to the trademark and copyright contact address */
  openRightsContact(): Promise<void>
  /** AI settings (userData/ai-settings.json, shared by every editor) */
  getAiSettings(): Promise<AiSettings>
  /** persist AI settings; every renderer gets ai:settings-changed and re-reads */
  setAiSettings(settings: AiSettings): Promise<void>
  /** ai-settings.json was rewritten by any renderer (composer model chip, another window) */
  onAiSettingsChanged(handler: () => void): () => void
  /** 똑딱AI's model files (downloaded once): null where the built-in AI cannot run */
  getLocalAiModels?(): Promise<LocalAiModelsInfo | null>
  onLocalAiModelsChanged?(handler: (info: LocalAiModelsInfo | null) => void): () => void
  /** start (or go on with) downloading them */
  downloadLocalAiModels?(): Promise<void>
  /** [파일로 넣기]: pick the model release's .gguf files downloaded by hand */
  importLocalAiModels?(): Promise<{ ok: boolean; canceled?: boolean; error?: string }>
  /** the model release page, for downloading the files by hand */
  openLocalAiModelPage?(): Promise<void>
  /** provider catalog with each fixed endpoint's default base URL (empty for custom) */
  getAiProviders(): AiCatalogEntry[]
  /** live Codex model catalog discovered through the current or overridden app-server */
  getCodexModels(cliPath?: string): Promise<CodexModelCatalog>
  /** live model list advertised by a user-hosted OpenAI-compatible endpoint; empty when it cannot answer */
  getCustomModels(baseUrl: string, apiKey?: string): Promise<CodexModelCatalog>
  /** one-shot round trip against the given (possibly unsaved) settings — the settings-UI connection test */
  testAiSettings(settings: AiSettings): Promise<AiChatResponse>
  /** image generation / media analysis provider catalog */
  getAiMediaProviders(): AiMediaProviderMeta[]
  /** credential check for a (possibly unsaved) media provider */
  testAiMediaSettings(input: {
    provider: AiMediaProviderId
    config: AiMediaProviderConfig
  }): Promise<{ ok: boolean; error?: string }>
  /** web search provider catalog */
  getAiSearchProviders(): AiSearchProviderMeta[]
  /** one minimal query against the given key */
  testAiSearchSettings(input: {
    provider: AiSearchProviderId
    apiKey: string
  }): Promise<{ ok: boolean; error?: string }>
  /**
   * Make a free connection: OpenRouter through its browser sign-in (resolves
   * once the browser came back, failed or was cancelled), Gemini by checking a
   * pasted key. On success the main process has stored it as the AI in use.
   */
  connectFreeAi(
    input: { provider: 'openrouter' } | { provider: 'gemini'; apiKey: string },
  ): Promise<FreeAiConnectResult>
  /** stop an OpenRouter browser sign-in that is still waiting */
  cancelFreeAiConnect(): Promise<void>
  /** forget a free connection's key; a selection of it goes back to auto */
  disconnectFreeAi(provider: FreeAiProviderId): Promise<void>
  /** today's free requests, when the provider reports them (OpenRouter) */
  getFreeAiQuota(provider: FreeAiProviderId): Promise<FreeAiQuota | null>
  /** open the provider's page where a key is made */
  openFreeAiKeyPage(provider: FreeAiProviderId): Promise<void>
}

export interface AiCatalogEntry extends AiProviderMeta {
  /** default endpoint for fixed-endpoint providers ('' = model-dependent or user-supplied) */
  defaultBaseUrl: string
}

export interface RenameResult {
  ok: boolean
  /** the new absolute path when ok */
  path?: string
  error?: string
}

export interface NewFileOpts {
  /** folder the new file's first save should land in (defaults to the save folder root) */
  dir?: string
}

// ── Folder tree (home "Folders" panel: the default save folder plus any folder the user added) ──

export interface FolderRoot {
  path: string
  /** folder name shown on the root row */
  name: string
  /** false when the folder does not exist and cannot be created, or is read-only */
  usable: boolean
  /** the folder exists and can be listed (a read-only or unplugged root is still shown) */
  readable: boolean
  /** an added folder: can be taken off the list; the default save folder cannot */
  removable: boolean
}

export interface FolderEntry {
  path: string
  name: string
  mtimeMs: number
  /** whether it contains at least one visible sub-folder (drives the expand chevron) */
  hasSubfolders: boolean
}

/** a document file listed by the tree (same shape as the home recents rows) */
export interface FileEntry {
  path: string
  name: string
  /** lowercased extension without the dot */
  ext: string
  mtimeMs: number
  sizeBytes: number
  starred: boolean
  /** the path failed to stat */
  missing?: boolean
}

export interface FolderListing {
  dir: string
  folders: FolderEntry[]
  /** supported document files directly inside `dir`, newest first */
  files: FileEntry[]
  /** the directory could not be read (deleted or moved outside the app) */
  missing?: boolean
}

/** what to do when a moved item's name already exists in the target */
export type MoveConflictPolicy = 'ask' | 'replace' | 'keepBoth' | 'skip'

export interface MoveResult {
  /** old path → new path for everything that moved */
  moved: Array<{ from: string; to: string }>
  /** items skipped because the name exists in the target (policy 'ask'/'skip') */
  conflicts: string[]
  /** items that failed for another reason */
  failed: Array<{ path: string; error: string }>
}

export const HOME_CHANNELS = {
  openHelp: 'home:open-help',
  recents: 'home:recents',
  searchFiles: 'home:search-files',
  rerankSearch: 'home:rerank-search',
  getFileSearchSettings: 'home:get-file-search-settings',
  setFileSearchSettings: 'home:set-file-search-settings',
  testFileSearchRerank: 'home:test-file-search-rerank',
  starred: 'home:starred',
  statPaths: 'home:stat-paths',
  toggleStar: 'home:toggle-star',
  unstarPaths: 'home:unstar-paths',
  starredGroups: 'home:starred-groups',
  setStarredGroup: 'home:set-starred-group',
  openPath: 'home:open-path',
  browse: 'home:browse',
  readCartFile: 'home:read-cart-file',
  directTransfer: 'home:direct-transfer',
  directTransferProgress: 'home:direct-transfer-progress',
  directTransferCancel: 'home:direct-transfer-cancel',
  directTransferGetOrigin: 'home:direct-transfer-get-origin',
  directTransferSetOrigin: 'home:direct-transfer-set-origin',
  readQuizFile: 'home:read-quiz-file',
  readYoutubeTranscript: 'home:read-youtube-transcript',
  openSignDocument: 'home:open-sign-document',
  openSignPath: 'home:open-sign-path',
  openConvertDocument: 'home:open-convert-document',
  openConvertPath: 'home:open-convert-path',
  runConvert: 'home:run-convert',
  convertProgress: 'home:convert-progress',
  organizeOpen: 'home:organize-open',
  organizeAdd: 'home:organize-add',
  organizeOpenPaths: 'home:organize-open-paths',
  organizeAddPaths: 'home:organize-add-paths',
  organizeUnits: 'home:organize-units',
  organizePdfBytes: 'home:organize-pdf-bytes',
  organizePageSvg: 'home:organize-page-svg',
  organizeRun: 'home:organize-run',
  organizeProgress: 'home:organize-progress',
  organizeClose: 'home:organize-close',
  saveFeatureFile: 'home:save-feature-file',
  notices: 'home:notices',
  readFeatureAsset: 'home:read-feature-asset',
  openFeatureLink: 'home:open-feature-link',
  newDoc: 'home:new-doc',
  newSheet: 'home:new-sheet',
  newSlide: 'home:new-slide',
  newMarkdown: 'home:new-markdown',
  newHtml: 'home:new-html',
  newMindmap: 'home:new-mindmap',
  newHwp: 'home:new-hwp',
  newPdf: 'home:new-pdf',
  removeRecent: 'home:remove-recent',
  revealPath: 'home:reveal-path',
  renameFile: 'home:rename-file',
  duplicateFile: 'home:duplicate-file',
  deleteFiles: 'home:delete-files',
  openTrash: 'home:open-trash',
  folderRoots: 'home:folder-roots',
  addFolderRoot: 'home:folder-root-add',
  dropFolderRoots: 'home:folder-root-drop',
  removeFolderRoot: 'home:folder-root-remove',
  listFolder: 'home:folder-list',
  createFolder: 'home:folder-create',
  renameFolder: 'home:folder-rename',
  movePaths: 'home:move-paths',
  deleteFolder: 'home:folder-delete',
  folderChanged: 'home:folder-changed',
  getLanguage: 'home:get-language',
  setLanguage: 'home:set-language',
  getUpdateChannel: 'home:get-update-channel',
  setUpdateChannel: 'home:set-update-channel',
  getAutoUpdateCheck: 'home:get-auto-update-check',
  setAutoUpdateCheck: 'home:set-auto-update-check',
  openSettings: 'home:open-settings',
  getAppVersion: 'home:get-app-version',
  onboardingSeen: 'home:onboarding-seen',
  setOnboardingSeen: 'home:set-onboarding-seen',
  getTheme: 'home:get-theme',
  setTheme: 'home:set-theme',
  getDocumentTheme: 'home:get-document-theme',
  setDocumentTheme: 'home:set-document-theme',
  getAutoSaveDefault: 'home:get-auto-save-default',
  setAutoSaveDefault: 'home:set-auto-save-default',
  getMcpStatus: 'home:get-mcp-status',
  setMcpSettings: 'home:set-mcp-settings',
  getMcpLogs: 'home:get-mcp-logs',
  clearMcpLogs: 'home:clear-mcp-logs',
  openMcpLogFile: 'home:open-mcp-log-file',
  getAuthorName: 'home:get-author-name',
  setAuthorName: 'home:set-author-name',
  getAiPanelPrefs: 'home:get-ai-panel-prefs',
  setAiPanelPrefs: 'home:set-ai-panel-prefs',
  getDefaultSaveDir: 'home:get-default-save-dir',
  getDefaultAppStatus: 'home:get-default-app-status',
  setDefaultApp: 'home:set-default-app',
  pickDefaultSaveDir: 'home:pick-default-save-dir',
  openGitHubRepo: 'home:open-github-repo',
  openFeedbackSurvey: 'home:open-feedback-survey',
  openLicenseNotices: 'home:open-license-notices',
  openRightsContact: 'home:open-rights-contact',
} as const

/** 똑딱AI's model files, as apps/docs/src/main/local-ai-models-ipc.ts reports them */
export type LocalAiModelsInfo = {
  state: 'checking' | 'idle' | 'downloading' | 'verifying' | 'ready' | 'failed'
  /** the server runs whose files are all here ('main': the base and every feature adapter) */
  ready: string[]
  received?: number
  total?: number
  /** bytes per second, 0 until known */
  rate?: number
  message?: string
  /** a dropped connection: the download goes on by itself */
  retrying?: boolean
  /** all the files together */
  totalBytes: number
}
