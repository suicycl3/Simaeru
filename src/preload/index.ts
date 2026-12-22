import { contextBridge, ipcRenderer } from 'electron';
import type { DictionaryView, PurchaseStats, RaceData, RaceOptions, StatsFilter, UsageStats } from '@shared/purchaseStats';
import type { ExportOptions } from '@shared/statsExport';
import type { TierAddResult, TierBoard, TierLayout, TierListSummary, TierUpload } from '@shared/tierList';
import type { ImageFormat } from '@shared/share';
import type { PlayKind, PlayTimeSummary } from '@shared/playTime';
import type { DictionaryEdit, TagRuleOverrides } from '@shared/tagRules';
import type {
  CompilationCandidate,
  PatchBaseCandidate,
  PatchStatus,
  CompilationInfo,
  CompilationOverrideAction,
  ProductBrief,
  FloorInfo,
  DgpStatus,
  DgpSummary,
  LibraryPage,
  LibraryQuery,
  CredentialSummary,
  DownloadRow,
  DownloadSettings,
  EnqueueEstimate,
  Playlist,
  ScanFile,
  ScanResult,
  LocalFile,
  LoginStatus,
  MakerFilter,
  MetaStatus,
  McpStatus,
  StartupSettings,
  Product,
  TagFilter,
  SyncProgress,
  SyncResultSummary,
  ContentIndex,
  FlacEstimate,
  FlacOriginal,
  InstallAnalysis,
  InstalledProgram,
  JobRow,
  PostProcessSettings,
  ToolStatus,
  ToolName,
  ToolInstallProgress,
  InstalledToolInfo,
  RefreshProgress,
  RelocationPlan,
  TrashPlan,
  TrashResult,
  IndexFilter,
  CreatorCount,
} from '@shared/types';

/** 聴いた位置・読んだ位置（作品ごと） */
export interface PlayerState {
  trackUrl?: string;
  time?: number;
  groupFolder?: string;
  /** ビューア: 最後に開いていたページ（imageFolder のフォルダの中での位置） */
  imageIndex?: number;
  /** ビューア: 最後に開いていたフォルダ（画像のフォルダが複数あるとき、どのフォルダの imageIndex か） */
  imageFolder?: string;
  updatedAt?: number;
}

const api = {
  /** 画面の言語（'ja' | 'en'）。読み込み時に同期で決める */
  lang: ipcRenderer.sendSync('app:langSync') as string,
  setLanguage: (lang: string): Promise<string> => ipcRenderer.invoke('app:setLanguage', lang),
  /** ウィンドウを閉じたとき: ask（毎回たずねる）/ tray（タスクトレイに格納）/ quit（終了） */
  closeAction: (): Promise<'ask' | 'tray' | 'quit'> => ipcRenderer.invoke('app:closeAction'),
  setCloseAction: (action: 'ask' | 'tray' | 'quit'): Promise<'ask' | 'tray' | 'quit'> => ipcRenderer.invoke('app:setCloseAction', action),
  /** Windows の起動時に起動するか */
  startup: (): Promise<StartupSettings> => ipcRenderer.invoke('app:startup'),
  setStartup: (next: Partial<Pick<StartupSettings, 'openAtLogin' | 'startInTray'>>): Promise<StartupSettings> => ipcRenderer.invoke('app:setStartup', next),
  /** アプリを終了する（restart なら起動し直す）。動いている処理があれば確かめ、取りやめたら false */
  quit: (restart: boolean): Promise<boolean> => ipcRenderer.invoke('app:quit', restart),
  /** タスクトレイ・ジャンプリストから「設定を開く」と頼まれていれば、開く見出し（'default' は既定の見出し）。一度取ったら消える */
  takeOpenSettings: (): Promise<string | null> => ipcRenderer.invoke('app:takeOpenSettings'),
  appInfo: (): Promise<{ appName: string; sites: Array<{ siteId: string; label: string }> }> =>
    ipcRenderer.invoke('app:info'),

  /** 版・データの置き場所・使っているソフトウェアのライセンス */
  aboutInfo: (): Promise<{ version: string; userData: string; notices: string }> => ipcRenderer.invoke('app:about'),
  /** アプリログをファイルに書き出す。戻り値は保存先（取り消したら null） */
  saveLog: (): Promise<string | null> => ipcRenderer.invoke('app:saveLog'),
  /** 新しい版があるかを GitHub のリリースに問い合わせる（押したときだけ） */
  checkUpdate: (): Promise<{ current: string; latest: string; newer: boolean; url: string | null; publishedAt: string | null }> =>
    ipcRenderer.invoke('app:checkUpdate'),
  /** データのフォルダを消す処理を残して、アプリを終了する。戻り値は消すフォルダ */
  deleteUserDataAndQuit: (): Promise<string> => ipcRenderer.invoke('app:deleteUserDataAndQuit'),

  auth: {
    diagnostics: (): Promise<string | null> => ipcRenderer.invoke('auth:diagnostics'),
    status: (): Promise<LoginStatus[]> => ipcRenderer.invoke('auth:status'),
    /** service を渡すとサービス別ログイン（'video' = FANZA動画）を開く */
    login: (siteId: string, service?: string): Promise<boolean> =>
      ipcRenderer.invoke('auth:login', siteId, service),
    logout: (siteId: string): Promise<boolean> => ipcRenderer.invoke('auth:logout', siteId)
  },

  library: {
    backup: (): Promise<string | null> => ipcRenderer.invoke('library:backup'),
    restore: (): Promise<boolean> => ipcRenderer.invoke('library:restore'),
    floors: (): Promise<{ floors: FloorInfo[]; counts: Record<string, number> }> =>
      ipcRenderer.invoke('library:floors'),
    query: (q: LibraryQuery): Promise<LibraryPage> => ipcRenderer.invoke('library:query', q),
    /** 絞り込みに合う作品すべての ID（スクロールで読み込んでいない続きも含む） */
    queryIds: (q: LibraryQuery): Promise<number[]> => ipcRenderer.invoke('library:queryIds', q),
    makers: (filter?: MakerFilter): Promise<Array<{ maker: string; count: number }>> =>
      ipcRenderer.invoke('library:makers', filter),
    tags: (filter?: TagFilter): Promise<Array<{ tag: string; count: number }>> =>
      ipcRenderer.invoke('library:tags', filter),
    /** 索引の「人」の一覧（役割ごとの作品数） */
    creators: (filter?: IndexFilter): Promise<CreatorCount[]> => ipcRenderer.invoke('library:creators', filter),
    workTypes: (filter?: TagFilter): Promise<Array<{ workType: string; count: number }>> =>
      ipcRenderer.invoke('library:workTypes', filter),
    facets: (): Promise<{
      categories: Array<{ category: string; count: number }>;
      sites: Array<{ siteId: string; count: number }>;
      favorites: number;
      used: number;
      local: { have: number; none: number; installed: number; notInstalled: number; linkable: number; broken: number };
    }> => ipcRenderer.invoke('library:facets'),
    product: (id: number): Promise<Product | null> => ipcRenderer.invoke('library:product', id),
    /** お気に入りの登録・解除。更新後の作品を返す */
    setFavorite: (id: number, favorite: boolean): Promise<Product | null> =>
      ipcRenderer.invoke('library:setFavorite', id, favorite),
    /** ♡「使った」。お気に入りとは別に、最後に使った日を付ける・外す */
    /** 閲覧したら自動で「使った」にするか（既定はオン） */
    autoUsed: (): Promise<boolean> => ipcRenderer.invoke('library:autoUsed'),
    setAutoUsed: (on: boolean): Promise<boolean> => ipcRenderer.invoke('library:setAutoUsed', on),
    setUsed: (id: number, used: boolean): Promise<Product | null> => ipcRenderer.invoke('library:setUsed', id, used),
    /** force: true で取得済みでも取り直す */
    detail: (id: number, opts?: { force?: boolean }): Promise<unknown> =>
      ipcRenderer.invoke('library:detail', id, opts),
    files: (id: number): Promise<unknown> => ipcRenderer.invoke('library:files', id),
    /** 総集編の収録作品と、この作品を収録している総集編 */
    compilation: (id: number): Promise<CompilationInfo> => ipcRenderer.invoke('library:compilation', id),
    /** 同人・CG などの総集編の収録作品を推定するか（実験的） */
    compilationGuess: (): Promise<boolean> => ipcRenderer.invoke('library:compilationGuess'),
    setCompilationGuess: (on: boolean): Promise<boolean> => ipcRenderer.invoke('library:setCompilationGuess', on),
    /** 収録作品に手で結び付けるときの候補（タイトルの近い順） */
    compilationCandidates: (compilationRef: number, entryTitle: string): Promise<CompilationCandidate[]> =>
      ipcRenderer.invoke('library:compilationCandidates', compilationRef, entryTitle),
    /** 収録作品の結び付けを手で直す（set: 候補から選ぶ / none: 外す / clear: 自動に戻す）。直したあとの収録作品を返す */
    setCompilationOverride: (
      compilationRef: number,
      entryTitle: string,
      action: CompilationOverrideAction,
      productId?: string
    ): Promise<CompilationInfo> =>
      ipcRenderer.invoke('library:setCompilationOverride', compilationRef, entryTitle, action, productId),
    /** 総集編のサークルの作品一覧を取り直す */
    refreshCatalog: (compilationRef: number): Promise<CompilationInfo> => ipcRenderer.invoke('library:refreshCatalog', compilationRef),
    /** 収録作品のストアのページを外部ブラウザで開く */
    openCompilationItem: (compilationRef: number, url: string): Promise<void> =>
      ipcRenderer.invoke('library:openCompilationItem', compilationRef, url)
  },

  sync: {
    history: (): Promise<import('@shared/types').SyncHistoryEntry[]> => ipcRenderer.invoke('sync:history'),
    /** full: true で全件取り直す。既定は差分（新しいぶんだけ） */
    start: (floorKeys: string[], opts?: { full?: boolean }): Promise<SyncResultSummary> =>
      ipcRenderer.invoke('sync:start', floorKeys, opts),
    cancel: (): Promise<boolean> => ipcRenderer.invoke('sync:cancel'),
    lastAt: (): Promise<number | null> => ipcRenderer.invoke('sync:lastAt')
  },

  /** 作品メタの裏取得 */
  meta: {
    status: (): Promise<MetaStatus> => ipcRenderer.invoke('meta:status'),
    setEnabled: (enabled: boolean): Promise<MetaStatus> =>
      ipcRenderer.invoke('meta:setEnabled', enabled),
    /** 取得の速さ。1件ごとの待ち時間(ms)と並列数 */
    setSpeed: (intervalMs: number, concurrency: number): Promise<MetaStatus> =>
      ipcRenderer.invoke('meta:setSpeed', intervalMs, concurrency),
    /** 残りを今すぐ取りにいく（オフでも動かす） */
    runNow: (): Promise<MetaStatus> => ipcRenderer.invoke('meta:runNow'),
    /** すべての作品のタグ情報を取り直す（全部を未取得に戻して、裏の取得を始める） */
    refetchAll: (): Promise<{ count: number; status: MetaStatus }> => ipcRenderer.invoke('meta:refetchAll')
  },

  /** MCP サーバー（AI のアプリからライブラリを使う）。この PC の中だけで待ち受ける */
  mcp: {
    status: (): Promise<McpStatus> => ipcRenderer.invoke('mcp:status'),
    setEnabled: (enabled: boolean): Promise<McpStatus> => ipcRenderer.invoke('mcp:setEnabled', enabled),
    /** 止めてから待ち受け直す（オフなら何もしない） */
    restart: (): Promise<McpStatus> => ipcRenderer.invoke('mcp:restart'),
    setPort: (port: number): Promise<McpStatus> => ipcRenderer.invoke('mcp:setPort', port),
    /** 鍵を作り直す（前の鍵は使えなくなる） */
    regenerateToken: (): Promise<McpStatus> => ipcRenderer.invoke('mcp:regenerateToken')
  },

  /**
   * ログイン情報。パスワードは reveal を呼んだときだけ返る。
   * 保存はOSの保護領域で暗号化される（available:false の環境では保存しない）。
   */
  credentials: {
    list: (): Promise<{ available: boolean; items: CredentialSummary[] }> =>
      ipcRenderer.invoke('credentials:list'),
    get: (siteId: string): Promise<CredentialSummary> => ipcRenderer.invoke('credentials:get', siteId),
    reveal: (siteId: string): Promise<{ loginId: string | null; password: string | null }> =>
      ipcRenderer.invoke('credentials:reveal', siteId),
    save: (siteId: string, loginId: string, password: string): Promise<CredentialSummary> =>
      ipcRenderer.invoke('credentials:save', siteId, loginId, password),
    clear: (siteId: string): Promise<CredentialSummary> =>
      ipcRenderer.invoke('credentials:clear', siteId)
  },

  /** ダウンロード */
  download: {
    enqueue: (ids: number[]): Promise<number> => ipcRenderer.invoke('download:enqueue', ids),
    /** 動画を画質を選んで積む（qualityKey は導線の quality.key） */
    enqueueVideo: (id: number, qualityKey: string): Promise<number> => ipcRenderer.invoke('download:enqueueVideo', id, qualityKey),
    /** ダウンロード済みの作品をもう一度落として、手元のファイルと置き換える */
    redownload: (id: number): Promise<number> => ipcRenderer.invoke('download:redownload', id),
    list: (): Promise<DownloadRow[]> => ipcRenderer.invoke('download:list'),
    /** 積む前の見積もり（必要容量と空き容量） */
    estimate: (ids: number[]): Promise<EnqueueEstimate> =>
      ipcRenderer.invoke('download:estimate', ids),
    pause: (id: number): Promise<void> => ipcRenderer.invoke('download:pause', id),
    resume: (id: number): Promise<void> => ipcRenderer.invoke('download:resume', id),
    cancel: (id: number): Promise<void> => ipcRenderer.invoke('download:cancel', id),
    retry: (id: number): Promise<void> => ipcRenderer.invoke('download:retry', id),
    remove: (id: number): Promise<void> => ipcRenderer.invoke('download:remove', id),
    resumeAll: (): Promise<number> => ipcRenderer.invoke('download:resumeAll'),
    pauseAll: (): Promise<number> => ipcRenderer.invoke('download:pauseAll'),
    clearFinished: (): Promise<number> => ipcRenderer.invoke('download:clearFinished'),
    settings: (): Promise<DownloadSettings> => ipcRenderer.invoke('download:settings'),
    saveSettings: (next: Partial<DownloadSettings>): Promise<DownloadSettings> =>
      ipcRenderer.invoke('download:saveSettings', next),
    pickRoot: (): Promise<DownloadSettings> => ipcRenderer.invoke('download:pickRoot'),
    /** 今の保存先・フォルダ構成に合わせて移すものの計画 */
    relocationPlan: (): Promise<RelocationPlan> => ipcRenderer.invoke('download:relocationPlan'),
    /** 計画のうち選んだものを移す（ジョブとして進む） */
    relocate: (froms: string[]): Promise<number | null> => ipcRenderer.invoke('download:relocate', froms),
    /** 手元の状態をまとめて最新にする */
    refreshLocal: (): Promise<{ products: number; missing: number; errors: number; linked: number; pending: number }> =>
      ipcRenderer.invoke('library:refreshLocal')
  },

  /** プレイリスト（自分で作る一覧） */
  tiers: {
    list: (): Promise<TierListSummary[]> => ipcRenderer.invoke('tiers:list'),
    get: (id: number): Promise<TierBoard | null> => ipcRenderer.invoke('tiers:get', id),
    create: (name: string): Promise<TierBoard> => ipcRenderer.invoke('tiers:create', name),
    duplicate: (id: number): Promise<TierBoard | null> => ipcRenderer.invoke('tiers:duplicate', id),
    rename: (id: number, name: string): Promise<void> => ipcRenderer.invoke('tiers:rename', id, name),
    remove: (id: number): Promise<void> => ipcRenderer.invoke('tiers:delete', id),
    /** 未分類に足す */
    add: (id: number, productRefs: number[]): Promise<TierAddResult> => ipcRenderer.invoke('tiers:add', id, productRefs),
    /** 自分の画像を未分類に足す（PNG・JPEG・WebP・GIF） */
    addImages: (id: number, files: TierUpload[]): Promise<TierAddResult> => ipcRenderer.invoke('tiers:addImages', id, files),
    /** 文字だけの項目を未分類に足す */
    addText: (id: number, text: string): Promise<TierAddResult> => ipcRenderer.invoke('tiers:addText', id, text),
    save: (id: number, layout: TierLayout): Promise<void> => ipcRenderer.invoke('tiers:save', id, layout),
    /** 画像に書き出すための画像（項目の id ごとの data: URL） */
    covers: (id: number): Promise<Record<number, string>> => ipcRenderer.invoke('tiers:covers', id)
  },
  /** 結果の画像を共有する（ティア表・統計） */
  share: {
    /** 保存先を選ばせて書く。取り消したら null */
    saveImage: (image: Uint8Array, defaultName: string, format: ImageFormat): Promise<string | null> =>
      ipcRenderer.invoke('share:saveImage', image, defaultName, format),
    /** クリップボードに画像を置く（PNG・JPEG） */
    copyImage: (image: Uint8Array): Promise<boolean> => ipcRenderer.invoke('share:copyImage', image)
  },
  playlists: {
    list: (): Promise<Playlist[]> => ipcRenderer.invoke('playlists:list'),
    /** 作る（同じ名前があればそれを使う）。作品を渡すとそのまま入れる */
    create: (name: string, productRefs: number[] = []): Promise<Playlist> =>
      ipcRenderer.invoke('playlists:create', name, productRefs),
    rename: (id: number, name: string): Promise<Playlist | null> => ipcRenderer.invoke('playlists:rename', id, name),
    remove: (id: number): Promise<boolean> => ipcRenderer.invoke('playlists:delete', id),
    /** 末尾に足す。戻り値は足した数（すでに入っているものは数えない） */
    add: (id: number, productRefs: number[]): Promise<number> => ipcRenderer.invoke('playlists:add', id, productRefs),
    removeItems: (id: number, productRefs: number[]): Promise<number> => ipcRenderer.invoke('playlists:remove', id, productRefs),
    of: (productRef: number): Promise<Playlist[]> => ipcRenderer.invoke('playlists:of', productRef)
  },

  /** 手元のファイルの取り込み */
  importFiles: {
    folders: (): Promise<string[]> => ipcRenderer.invoke('import:folders'),
    addFolder: (): Promise<string[]> => ipcRenderer.invoke('import:addFolder'),
    removeFolder: (folder: string): Promise<string[]> =>
      ipcRenderer.invoke('import:removeFolder', folder),
    scan: (): Promise<ScanResult> => ipcRenderer.invoke('import:scan'),
    link: (filePath: string, productRef: number | null, sizeBytes: number | null): Promise<boolean> =>
      ipcRenderer.invoke('import:link', filePath, productRef, sizeBytes),
    linkMany: (files: ScanFile[], productRef: number | null): Promise<number> =>
      ipcRenderer.invoke('import:linkMany', files, productRef)
  },

  /** 閲覧 */
  viewer: {
    neeview: (): Promise<string | null> => ipcRenderer.invoke('viewer:neeview'),
    /** ビューアを別のウィンドウで開く（いくつでも同時に開ける） */
    popup: (spec: {
      kind: 'images' | 'pdf' | 'video' | 'voice' | 'text';
      productId: number;
      entryUrl?: string | null;
      title?: string | null;
    }): Promise<number> => ipcRenderer.invoke('viewer:popup', spec),
    setNeeView: (exePath: string): Promise<string | null> =>
      ipcRenderer.invoke('viewer:setNeeView', exePath),
    open: (filePath: string, prefer: 'neeview' | 'default'): Promise<unknown> =>
      ipcRenderer.invoke('viewer:open', filePath, prefer),
    /** ダウンロードした DRM 付きの動画を DMM Player で開く */
    openDmmPlayer: (productRef: number, filePath: string): Promise<void> =>
      ipcRenderer.invoke('viewer:openDmmPlayer', productRef, filePath)
  },

  /** ダウンロードのあとの処理（展開・FLAC 変換） */
  jobs: {
    list: (): Promise<JobRow[]> => ipcRenderer.invoke('jobs:list'),
    settings: (): Promise<{ settings: PostProcessSettings; tools: ToolStatus }> =>
      ipcRenderer.invoke('jobs:settings'),
    saveSettings: (next: Partial<PostProcessSettings>): Promise<{ settings: PostProcessSettings; tools: ToolStatus }> =>
      ipcRenderer.invoke('jobs:saveSettings', next),
    pickTool: (kind: 'sevenZip' | 'ffmpeg'): Promise<{ settings: PostProcessSettings; tools: ToolStatus }> =>
      ipcRenderer.invoke('jobs:pickTool', kind),
    /** archived: 圧縮したまま持つ作品を、あえて展開して使う */
    extract: (productRef: number, archive: string, archived?: boolean): Promise<number> =>
      ipcRenderer.invoke('jobs:extract', productRef, archive, archived),
    flacEstimate: (productRef: number, target: string): Promise<FlacEstimate> =>
      ipcRenderer.invoke('jobs:flacEstimate', productRef, target),
    flac: (productRef: number, target: string, original: FlacOriginal): Promise<number> =>
      ipcRenderer.invoke('jobs:flac', productRef, target, original),
    /** MP3 などがある WAV / FLAC を消す（アーカイブは作り直す） */
    lossyOnly: (productRef: number, target: string, original: FlacOriginal): Promise<number> =>
      ipcRenderer.invoke('jobs:lossyOnly', productRef, target, original),
    stripPdf: (productRef: number, target: string, original: FlacOriginal): Promise<number> =>
      ipcRenderer.invoke('jobs:stripPdf', productRef, target, original),
    /** PDF しか入っていない作品の PDF を、ページごとの画像にする */
    pdfToImages: (productRef: number, target: string, original: FlacOriginal): Promise<number> =>
      ipcRenderer.invoke('jobs:pdfToImages', productRef, target, original),
    cancel: (id: number): Promise<void> => ipcRenderer.invoke('jobs:cancel', id),
    retry: (id: number): Promise<void> => ipcRenderer.invoke('jobs:retry', id),
    remove: (id: number): Promise<void> => ipcRenderer.invoke('jobs:remove', id),
    forProduct: (productRef: number): Promise<JobRow[]> => ipcRenderer.invoke('jobs:forProduct', productRef),
    /** 展開したフォルダを消す（元のアーカイブが残っているときだけ。ごみ箱へ） */
    removeExtracted: (productRef: number, folder: string): Promise<boolean> =>
      ipcRenderer.invoke('jobs:removeExtracted', productRef, folder)
  },

  /** PDF を画像にする隠しウィンドウ専用（ほかの窓から呼んでも受け手が無い。main の media/pdfToImages.ts） */
  pdfJob: {
    open: (): Promise<{ size: number; jpeg: boolean }> => ipcRenderer.invoke('pdfjob:open'),
    read: (begin: number, end: number): Promise<Uint8Array> => ipcRenderer.invoke('pdfjob:read', begin, end),
    page: (page: number, total: number, bytes: Uint8Array): Promise<void> => ipcRenderer.invoke('pdfjob:page', page, total, bytes),
    end: (error: string | null): Promise<void> => ipcRenderer.invoke('pdfjob:end', error)
  },

  /** 外部ツール（7-Zip / ffmpeg / NeeView）。設定画面から配布元より取得して入れられる */
  tools: {
    status: (): Promise<{ status: ToolStatus; installed: Record<ToolName, InstalledToolInfo | null> }> =>
      ipcRenderer.invoke('tools:status'),
    plan: (tool: ToolName): Promise<{ version: string; assets: Array<{ name: string; size: number }>; source: string }> =>
      ipcRenderer.invoke('tools:plan', tool),
    install: (tool: ToolName): Promise<ToolStatus> => ipcRenderer.invoke('tools:install', tool),
    uninstall: (tool: ToolName): Promise<ToolStatus> => ipcRenderer.invoke('tools:uninstall', tool),
    pick: (tool: ToolName): Promise<ToolStatus> => ipcRenderer.invoke('tools:pick', tool),
    clearPath: (tool: ToolName): Promise<ToolStatus> => ipcRenderer.invoke('tools:clearPath', tool),
    openDir: (): Promise<string> => ipcRenderer.invoke('tools:openDir'),
    /** NeeView に見開き・サブフォルダーを読み込む設定を入れる */
    neeviewDefaults: (): Promise<'created' | 'merged' | 'unchanged'> => ipcRenderer.invoke('tools:neeviewDefaults')
  },

  /** 購入履歴の統計と、件数の移り変わりの動画・GIF の書き出し（設定の「統計・書き出し」） */
  stats: {
    summary: (filter: StatsFilter): Promise<PurchaseStats> => ipcRenderer.invoke('stats:summary', filter),
    race: (options: RaceOptions): Promise<RaceData> => ipcRenderer.invoke('stats:race', options),
    /** 利用時間の集計（期間は使った月で絞る） */
    usage: (filter: StatsFilter): Promise<UsageStats> => ipcRenderer.invoke('stats:usage', filter),
    tagRules: (): Promise<TagRuleOverrides> => ipcRenderer.invoke('stats:tagRules'),
    /** 一覧のカードに出すタグを決めるための上書き（宣伝文句も含む） */
    attributeRules: (): Promise<TagRuleOverrides> => ipcRenderer.invoke('stats:attributeRules'),
    /** タグを外す・数えるに戻す・既定に戻す（key は名寄せの鍵） */
    setTagRule: (key: string, action: 'exclude' | 'include' | 'reset'): Promise<TagRuleOverrides> =>
      ipcRenderer.invoke('stats:setTagRule', key, action),
    /** 自分で外したタグをすべて数えるに戻す */
    clearExcluded: (): Promise<TagRuleOverrides> => ipcRenderer.invoke('stats:clearExcluded'),
    /** 名寄せの辞典（グループと、台帳にあるタグの件数） */
    dictionary: (): Promise<DictionaryView> => ipcRenderer.invoke('stats:dictionary'),
    /** 名寄せの辞典を 1 か所直す（reset で既定に戻す） */
    editDictionary: (edit: DictionaryEdit | { type: 'reset' }): Promise<DictionaryView> =>
      ipcRenderer.invoke('stats:editDictionary', edit),
    /** 名寄せ辞典の「寄せる候補」から 1 組を外す */
    dismissSuggestion: (id: string): Promise<DictionaryView> => ipcRenderer.invoke('stats:dismissSuggestion', id),
    /** 保存先を選ばせて書き出しを始める。取り消したら null */
    exportBegin: (options: ExportOptions, defaultName: string): Promise<{ id: string; path: string } | null> =>
      ipcRenderer.invoke('stats:exportBegin', options, defaultName),
    /** 1 コマ（RGBA）を渡す。受け取られるまで待つ */
    exportFrame: (id: string, rgba: Uint8Array): Promise<void> => ipcRenderer.invoke('stats:exportFrame', id, rgba),
    /** 書き終わり。仕上げて保存先へ写し、そのパスを返す */
    exportEnd: (id: string): Promise<string> => ipcRenderer.invoke('stats:exportEnd', id),
    exportCancel: (id: string): Promise<void> => ipcRenderer.invoke('stats:exportCancel', id)
  },

  /** 作品の中身（プレイヤー・ビューア） */
  content: {
    index: (productRef: number): Promise<ContentIndex> => ipcRenderer.invoke('content:index', productRef),
    /** ファイルの有無を確かめる（変わっていれば裏で作り直し、content:updated で知らせる） */
    verify: (productRef: number): Promise<boolean> => ipcRenderer.invoke('content:verify', productRef),
    getState: (productRef: number): Promise<PlayerState | null> => ipcRenderer.invoke('player:getState', productRef),
    setState: (productRef: number, state: PlayerState): Promise<void> =>
      ipcRenderer.invoke('player:setState', productRef, state)
  },

  /** 画像の一覧用に縮めたもの（url は mylib:// の画像）。無ければ null */
  thumbs: {
    get: (url: string): Promise<Uint8Array | null> => ipcRenderer.invoke('thumbs:get', url),
    put: (url: string, data: Uint8Array): Promise<boolean> => ipcRenderer.invoke('thumbs:put', url, data)
  },

  /** 利用時間（ゲーム・内部ビューア） */
  play: {
    summary: (productRef: number): Promise<PlayTimeSummary> => ipcRenderer.invoke('play:summary', productRef),
    settings: (): Promise<{ enabled: boolean }> => ipcRenderer.invoke('play:settings'),
    setEnabled: (on: boolean): Promise<{ enabled: boolean }> => ipcRenderer.invoke('play:setEnabled', on),
    /** その作品の記録を消す（確かめてから） */
    clear: (productRef: number): Promise<PlayTimeSummary> => ipcRenderer.invoke('play:clear', productRef)
  },

  /** 内部ビューアで見ている・再生している時間（使っている間 beat を送り、やめたら end） */
  usage: {
    beat: (productRef: number, kind: PlayKind): Promise<void> => ipcRenderer.invoke('usage:beat', productRef, kind),
    end: (productRef: number, kind: PlayKind, at: number): Promise<void> => ipcRenderer.invoke('usage:end', productRef, kind, at)
  },

  /** 追加パッチ・DLC を本体に当てる */
  patch: {
    status: (productRef: number): Promise<PatchStatus> => ipcRenderer.invoke('patch:status', productRef),
    /** 当てる本体の候補（近い順） */
    candidates: (patchRef: number): Promise<PatchBaseCandidate[]> => ipcRenderer.invoke('patch:candidates', patchRef),
    link: (patchRef: number, baseRef: number): Promise<PatchStatus> => ipcRenderer.invoke('patch:link', patchRef, baseRef),
    unlink: (patchRef: number): Promise<PatchStatus> => ipcRenderer.invoke('patch:unlink', patchRef),
    /** 当てる（exe 型は確かめてからアップデータを起動する） */
    apply: (patchRef: number): Promise<{ status: PatchStatus; message: string | null }> => ipcRenderer.invoke('patch:apply', patchRef),
    /** 重ねる型を外す */
    undo: (patchRef: number): Promise<{ status: PatchStatus; message: string | null }> => ipcRenderer.invoke('patch:undo', patchRef)
  },

  /** インストール・起動（Phase 2） */
  install: {
    /** DMM Player（動画の公式プレイヤー）が入っているか */
    dmmPlayerStatus: (): Promise<{ installed: boolean; exe: string | null }> => ipcRenderer.invoke('install:dmmPlayerStatus'),
    analyze: (productRef: number): Promise<InstallAnalysis[]> => ipcRenderer.invoke('install:analyze', productRef),
    runInstaller: (productRef: number, installer: string): Promise<string> =>
      ipcRenderer.invoke('install:runInstaller', productRef, installer),
    useFolder: (productRef: number, folder: string, exe: string): Promise<Product | null> =>
      ipcRenderer.invoke('install:useFolder', productRef, folder, exe),
    pickFolder: (): Promise<InstallAnalysis | null> => ipcRenderer.invoke('install:pickFolder'),
    pickExe: (defaultPath?: string): Promise<string | null> => ipcRenderer.invoke('install:pickExe', defaultPath),
    folderCandidates: (folder: string): Promise<InstallAnalysis | null> =>
      ipcRenderer.invoke('install:folderCandidates', folder),
    linkInstalled: (productRef: number, folder: string, exe: string): Promise<Product | null> =>
      ipcRenderer.invoke('install:linkInstalled', productRef, folder, exe),
    programs: (productRef: number): Promise<InstalledProgram[]> => ipcRenderer.invoke('install:programs', productRef),
    programExes: (program: InstalledProgram): Promise<{ folder: string | null; executables: string[] }> =>
      ipcRenderer.invoke('install:programExes', program),
    linkExisting: (productRef: number, program: InstalledProgram, exe: string | null): Promise<Product | null> =>
      ipcRenderer.invoke('install:linkExisting', productRef, program, exe),
    unlink: (productRef: number): Promise<Product | null> => ipcRenderer.invoke('install:unlink', productRef),
    /** 導入済みプログラムと紐付けた作品を、そのソフトのアンインストーラでアンインストールする（確かめてから）。登録が消えたら紐付けも外す */
    uninstall: (productRef: number): Promise<{ product: Product | null; result: 'removed' | 'kept' | 'canceled' }> =>
      ipcRenderer.invoke('install:uninstall', productRef),
    launch: (productRef: number): Promise<Product | null> => ipcRenderer.invoke('install:launch', productRef),
    /** DMM GAMES PLAYER が入っているか・入っているゲーム（作品に近い順） */
    dgpStatus: (productRef: number): Promise<DgpStatus> => ipcRenderer.invoke('install:dgpStatus', productRef),
    linkDgp: (productRef: number, dgpProductId: string): Promise<Product | null> =>
      ipcRenderer.invoke('install:linkDgp', productRef, dgpProductId),
    openDgp: (): Promise<void> => ipcRenderer.invoke('install:openDgp'),
    /** DMM GAMES PLAYER が要る作品の数と、DMM GAMES PLAYER の有無 */
    dgpSummary: (): Promise<DgpSummary> => ipcRenderer.invoke('install:dgpSummary'),
    /** 紐付けの候補を探し直す。@returns 候補のある作品数 */
    refreshCandidates: (): Promise<number> => ipcRenderer.invoke('install:refreshCandidates'),
    /** 今の紐付けの候補を「違う」として外す（この作品にはもう出さない）。ほかの候補を探し直した後の作品を返す */
    rejectCandidate: (productRef: number): Promise<Product | null> => ipcRenderer.invoke('install:rejectCandidate', productRef),
    /** 紐付けが生きているかを確かめ直す（変わっていれば更新後の作品、変わらなければ null） */
    checkLink: (productRef: number): Promise<Product | null> => ipcRenderer.invoke('install:checkLink', productRef)
  },

  /** 中身を見た（内蔵ビューア・プレイヤー・NeeView）。「最近見た順」に使う */
  markViewed: (productRef: number): Promise<void> => ipcRenderer.invoke('library:markViewed', productRef),

  /** 手元のファイル */
  files: (id: number): Promise<{ files: LocalFile[]; downloadable: number }> =>
    ipcRenderer.invoke('library:files2', id),

  /** 台帳から外す（ファイルは消さない） */
  removeFile: (productRef: number, filePath: string): Promise<boolean> =>
    ipcRenderer.invoke('library:removeFile', productRef, filePath),
  /** 手元のファイルをごみ箱へ入れて台帳から外す（paths を省くとその作品のファイルをすべて） */
  trashFiles: (productRef: number, paths?: string[]): Promise<TrashResult> =>
    ipcRenderer.invoke('library:trashFiles', productRef, paths),
  trashPlan: (ids: number[]): Promise<TrashPlan> => ipcRenderer.invoke('library:trashPlan', ids),
  trashMany: (ids: number[]): Promise<TrashResult> => ipcRenderer.invoke('library:trashMany', ids),

  showInFolder: (filePath: string): Promise<void> =>
    ipcRenderer.invoke('shell:showInFolder', filePath),
  openPath: (filePath: string): Promise<string> => ipcRenderer.invoke('shell:openPath', filePath),

  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:openExternal', url),
  /** 作品の「ブラウザで読む・遊ぶ」をアプリ内の窓で開く（external: 外部ブラウザで開く） */
  browser: {
    open: (productRef: number, url: string, external?: boolean): Promise<{ inApp: boolean; reason: null }> =>
      ipcRenderer.invoke('browser:open', productRef, url, external)
  },

  on: {
    syncProgress: (cb: (p: SyncProgress) => void): (() => void) => subscribe('sync:progress', cb),
    authChanged: (cb: (p: { siteId: string; loggedIn: boolean }) => void): (() => void) =>
      subscribe('auth:changed', cb),
    coversProgress: (cb: (p: { done: number }) => void): (() => void) =>
      subscribe('covers:progress', cb),
    metaProgress: (cb: (p: MetaStatus) => void): (() => void) => subscribe('meta:progress', cb),
    /** MCP: AI から「この作品を開いて」「同期して」と頼まれた */
    mcpShowWork: (cb: (p: { productRef: number }) => void): (() => void) => subscribe('mcp:showWork', cb),
    mcpStartSync: (cb: (p: { full: boolean }) => void): (() => void) => subscribe('mcp:startSync', cb),
    /** MCP サーバーの状態が変わった（設定・ステータスバー・タスクトレイのどこから変えても） */
    mcpChanged: (cb: (status: McpStatus) => void): (() => void) => subscribe('mcp:changed', cb),
    /** タスクトレイ・ジャンプリストから「設定を開く」と頼まれた（見出しは takeOpenSettings で取る） */
    openSettings: (cb: () => void): (() => void) => subscribe('app:openSettings', cb),
    downloadProgress: (cb: (rows: DownloadRow[]) => void): (() => void) =>
      subscribe('download:progress', cb),
    importProgress: (cb: (p: { message: string }) => void): (() => void) =>
      subscribe('import:progress', cb),
    jobsProgress: (cb: (rows: JobRow[]) => void): (() => void) => subscribe('jobs:progress', cb),
    toolsProgress: (cb: (p: ToolInstallProgress) => void): (() => void) => subscribe('tools:progress', cb),
    contentUpdated: (cb: (p: { productRef: number }) => void): (() => void) => subscribe('content:updated', cb),
    refreshProgress: (cb: (p: RefreshProgress) => void): (() => void) => subscribe('library:refreshProgress', cb),
    /** 展開・ダウンロード・変換で、作品の手元のファイルが変わった */
    filesChanged: (cb: (p: { productRef: number | null }) => void): (() => void) =>
      subscribe('library:filesChanged', cb),
    /** 紐付け・起動などで、作品の状態（未インストールの件数・最近起動した順）が変わった */
    libraryChanged: (cb: (p: { productRef: number | null }) => void): (() => void) => subscribe('library:changed', cb),
    /** ゲームを遊び始めた・やめた */
    playChanged: (cb: (p: { productRef: number }) => void): (() => void) => subscribe('play:changed', cb),
    playlistsChanged: (cb: (p: { playlists: Playlist[] }) => void): (() => void) => subscribe('playlists:changed', cb),
    /** MCP などでティア表が変わった */
    tiersChanged: (cb: (p: { id: number }) => void): (() => void) => subscribe('tiers:changed', cb),
    /** 総集編の収録作品を読み取り直した・手で直した */
    compilationsChanged: (cb: (p: { count: number | null }) => void): (() => void) =>
      subscribe('library:compilationsChanged', cb)
  }
};

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: unknown, payload: T): void => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

/**
 * アプリの画面（ビルドした index.html か、開発サーバ）でだけ API を出す。
 * 窓が別のページへ移った（ファイルをドロップしたなど）ときに、そのページへ ID/パスワードの表示や
 * ファイルの起動を渡さないため。メイン側でも呼び出し元を確かめている（security/appPages.ts）。
 * 判定は security/appPages.ts の isAppPageUrl と揃えておく（preload は sandbox で node を読めないので写しで持つ）。
 */
function isAppPage(): boolean {
  // preload は Node 側の型で検査されるので、DOM の型を借りずに location を読む
  const { protocol, pathname, hostname } = (globalThis as unknown as { location: { protocol: string; pathname: string; hostname: string } }).location;
  if (protocol === 'file:') return /\/renderer\/index\.html$/i.test(pathname);
  return protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1');
}

if (isAppPage()) contextBridge.exposeInMainWorld('api', api);

export type AppApi = typeof api;
