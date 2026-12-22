import path from 'node:path';
import { app, BrowserWindow, ipcMain, protocol, session, shell } from 'electron';
import { APP_NAME } from '@shared/appInfo';
import { installLogCapture } from './log';
import { closeAllPopups } from './viewer/popups';
import { onlyPdfWindowsLeft } from './media/pdfToImages';
import { resolveUserDataDir } from './userData';
import { closeDatabase, openDatabase } from './db/database';
import { applyPendingRestore } from './db/backup';
import { Repo } from './db/repo';
import { CredentialStore } from './auth/credentials';
import { pruneOversizedCookies } from './sites/dmm/client';
import { cacheCovers, COVER_SCHEME, registerCoverProtocol } from './images/imageCache';
import { SyncService } from './sync/syncService';
import { SITES } from './sites/registry';
import { registerIpc } from './ipc';
import { LOCAL_SCHEME_PRIVILEGES, registerLocalProtocol } from './content/localProtocol';
import { findSevenZip } from './tools/externalTools';
import { cleanCache, configureArchiveCache } from './archive/archiveAccess';
import { cleanPreExtract, configurePreExtract } from './archive/preExtract';
import { normalizeLang, setLang, t } from '@shared/i18n';
import { guardAppWindow, restrictIpcToAppPages } from './security/appPages';
import { OPEN_SETTINGS_ARG, setupCloseToTray } from './tray';
import { launchedHidden, setupStartup } from './startup';

// データの置き場所は `%APPDATA%\<APP_ID>`。以前の名前のフォルダがあれば、ここで引き継ぐ（userData.ts）。
// SIMAERU_USER_DATA は動作確認用（本物のデータに触らずに、写しで起動する）
app.setPath('userData', resolveUserDataDir(app.getPath('appData'), process.env.SIMAERU_USER_DATA));
app.setName(APP_NAME);
// console の出力をファイルにも残す（「このアプリについて」から書き出せる）
installLogCapture(app.getPath('userData'));
console.log(`[app] ${APP_NAME} ${app.getVersion()} 起動 / userData=${app.getPath('userData')}`);

// IPC はアプリの画面（本体・ビューアの別窓）からだけ受け付ける。どの IPC よりも先に包んでおく
restrictIpcToAppPages(ipcMain);

// <img src="libcover://..."> を読ませるには ready 前の privileged 登録が要る
protocol.registerSchemesAsPrivileged([
  {
    scheme: COVER_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
  },
  // mylib:// … 手元のファイル（音声のシーク・PDF・画像）
  LOCAL_SCHEME_PRIVILEGES
]);

/**
 * 多重起動を禁止する。
 * 同じ userData を複数プロセスが同時に触ると SQLite も Chromium のキャッシュも壊れる
 * （実際に library.db を破損させた）。2つ目は即終了し、既存ウィンドウを前面に出す。
 */
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
/** 窓を閉じたときに、タスクトレイに格納するか終了するか（tray.ts）。DB を開いてから決まる */
let attachCloseBehavior: ((win: BrowserWindow) => void) | null = null;
/** サインイン時の起動で、窓を出さずにタスクトレイで起動したか（startup.ts） */
const startHidden = launchedHidden();
/**
 * 開いてほしい設定の見出し（タスクトレイ・ジャンプリストから頼まれた）。'default' は設定の既定の見出し。
 * 画面がまだ読み込み中だと知らせが届かないので、画面のほうから取りに来てもらう（app:takeOpenSettings）
 */
let pendingSettings: string | null = process.argv.includes(OPEN_SETTINGS_ARG) ? 'default' : null;

function openSettings(section?: string): void {
  pendingSettings = section ?? 'default';
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send('app:openSettings', null);
}
ipcMain.handle('app:takeOpenSettings', () => {
  const section = pendingSettings;
  pendingSettings = null;
  return section;
});

/**
 * タスクバーのボタンを右クリックしたときのメニュー（ジャンプリスト）に「設定を開く」を出す。
 * 押すともう一つ起動しようとするので、動いている方が受け取って設定を開く（second-instance）
 */
function setTaskbarTasks(): void {
  if (process.platform !== 'win32') return;
  const args = [...(app.isPackaged ? [] : [`"${app.getAppPath()}"`]), OPEN_SETTINGS_ARG].join(' ');
  app.setUserTasks([
    { program: process.execPath, arguments: args, iconPath: process.execPath, iconIndex: 0, title: t('設定を開く'), description: t('{0} の設定を開きます', { 0: APP_NAME }) }
  ]);
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: '#1b2838',
    autoHideMenuBar: true,
    title: APP_NAME,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // preload は electron（contextBridge / ipcRenderer）しか使わないので、サンドボックスで動かせる
      sandbox: true
    }
  });

  // サインイン時に「タスクトレイで起動」したときは窓を出さない（トレイのアイコンから出す）
  mainWindow.on('ready-to-show', () => {
    if (!startHidden) mainWindow?.show();
  });
  // 本体を閉じたら（タスクトレイに格納したときも）、ビューアのポップアップもまとめて閉じる（本体の無いまま残らないように）
  mainWindow.on('close', () => closeAllPopups());
  attachCloseBehavior?.(mainWindow);
  // PDF を画像にする隠しウィンドウだけが残ると window-all-closed が来ないので、ここで終わらせる
  mainWindow.on('closed', () => {
    if (process.platform !== 'darwin' && onlyPdfWindowsLeft()) app.quit();
  });

  // アプリの画面以外へは移らせない（ドロップしたファイルなどに preload の API を渡さない）。
  // 新しい窓は http(s) だけ既定のブラウザで開く
  guardAppWindow(mainWindow, (url) => shell.openExternal(url));

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
}

app.on('second-instance', (_event, argv) => {
  if (argv.includes(OPEN_SETTINGS_ARG)) {
    openSettings();
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  // タスクトレイに格納していたら出す
  mainWindow.show();
  mainWindow.focus();
});

app.whenReady().then(() => {
  if (!gotTheLock) return;
  registerCoverProtocol();

  applyPendingRestore(app.getPath('userData'));
  const { db, recoveredFrom, salvaged } = openDatabase(app.getPath('userData'));
  if (recoveredFrom) {
    // 破損DBは退避済み。読める表は写してあり、作り置き（中身の一覧・検索の索引）は使ううちに作り直される
    console.warn(`library.db が壊れていたため作り直しました。退避先: ${recoveredFrom} 写した行: ${JSON.stringify(salvaged)}`);
  }
  const repo = new Repo(db);
  // 画面の言語。設定が無ければ Windows の表示言語に合わせる（日本語以外は英語）
  // 設定が無ければ Windows の表示言語に合わせる（日本語・中国語以外は英語）
  setLang(normalizeLang(repo.getSetting('app.language')) ?? normalizeLang(app.getLocale()) ?? 'en');
  const sync = new SyncService(repo);

  const credentials = new CredentialStore(db, app.getPath('userData'));
  // 前の版で保存したID/PWには控えが無いので、起動時に作っておく
  try {
    const created = credentials.ensureBackups();
    console.log(`[credentials] 起動時の控え作成: ${created} 件`);
  } catch (err) {
    // 控えが作れなくても起動は続ける。理由は残す
    console.warn('[credentials] 控えを作れませんでした:', err);
  }
  // アーカイブの中の音声・動画をシークできるよう、必要なときだけ一時フォルダへ書き出す
  configureArchiveCache(path.join(app.getPath('temp'), `${APP_NAME}-cache`));
  void cleanCache();
  // ソリッド形式の rar / 7z を丸ごと展開しておく場所（画像をめくるたびに頭から展開し直さない）
  configurePreExtract(path.join(app.getPath('temp'), `${APP_NAME}-extract`));
  void cleanPreExtract();
  registerLocalProtocol({
    allowedPaths: () => repo.allLocalPaths(),
    sevenZip: () => findSevenZip(repo.getSetting('tools.sevenZip'), path.join(app.getPath('userData'), 'tools'))
  });

  const closeToTray = setupCloseToTray({ repo, getWindow: () => mainWindow, openSettings });
  attachCloseBehavior = closeToTray.attach;
  // 窓を出さずに起動したときは、開くためのトレイのアイコンを出しておく
  if (startHidden) closeToTray.ensureTray();
  setupStartup(repo);

  const { metaCrawler, downloads, jobs, mcp, isSyncing } = registerIpc({
    repo,
    sync,
    credentials,
    getWindow: () => mainWindow
  });
  // タスクトレイのメニューから MCP サーバーを起動・停止できるように
  closeToTray.connect({ mcp, isSyncing });
  setTaskbarTasks();

  createWindow();

  // 同期の途中で終了すると表紙の先読みが中断され、次に開いたときサムネイルが
  // 出ない作品が残る。起動時にも取りこぼしぶんだけ拾いに行く（無ければ即終わる）。
  void cacheCovers(repo, (done) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('covers:progress', { done });
    }
  });

  // DMMの /dc 配下はアクセスのたびに巨大Cookieが増える。放置すると
  // Cookieヘッダが上限を超えて 400 になるので、起動時に整理しておく。
  void pruneOversizedCookies();

  // 作品メタの裏取得。起動直後は重いので少し置いてから動き出す。
  metaCrawler.start();
  // 前回の実行中だったダウンロードを待機に戻してから再開する
  downloads.start();
  // 展開・FLAC 変換。前回途中だったものはやり直す
  jobs.start();
  app.on('before-quit', () => {
    metaCrawler.stop();
    downloads.stop();
    jobs.stop();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// WALを畳んでから閉じる。閉じずに落とすとWALが肥大化し、
// 強制終了と重なったときにDB破損の温床になる。
let sessionFlushed = false;
let flushingSession = false;
app.on('before-quit', (event) => {
  if (sessionFlushed) { closeDatabase(); return; }
  event.preventDefault();
  if (flushingSession) return;
  flushingSession = true;
  // Cookie はメモリ上にも溜まる。終了時に書き出しておかないと、
  // 直前のログインが次回起動時に消えていることがある。
  void Promise.allSettled(SITES.map((site) => session.fromPartition(site.partition).cookies.flushStore())).finally(() => {
    sessionFlushed = true;
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
