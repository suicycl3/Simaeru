import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mylibrary-ipc-'));
const require = createRequire(import.meta.url);
const handlers = new Map();
const listeners = new Map();
const rendererLogs = [];
let saveDialogResult = { canceled: true };
const invoke = (name, ...args) => handlers.get(name)(null, ...args);
/** adapter が返す三状態（@shared/auth の AuthResult）。 */
const authenticated = { state: 'authenticated', message: null };
const unauthenticated = { state: 'unauthenticated', message: null };
const unknown = (message) => ({ state: 'unknown', message });
let probe = authenticated, serviceProbe = authenticated, loginCallback;
const authEvents = [];
const site = { siteId: 'dmm', label: 'DMM', probeLogin: async () => probe };
global.__ipcTest = {
  ipcMain: {
    handle: (name, callback) => { assert(!handlers.has(name), `duplicate ${name}`); handlers.set(name, callback); },
    on: (name, callback) => { assert(!listeners.has(name), `duplicate ${name}`); listeners.set(name, callback); }
  },
  dialog: { showSaveDialog: async (...a) => { global.__ipcTest.saveDialogs.push(a.at(-1)); return saveDialogResult; }, showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  saveDialogs: [],
  // 共有のコピー（クリップボード）は置いたものを控える
  clipboard: { writeText: async () => {}, write: async (items) => { global.__ipcTest.clipboardItems.push(...items); } },
  ClipboardItem: class { constructor(items) { this.items = items; this.types = Object.keys(items); } },
  clipboardItems: [],
  app: { getVersion: () => '0.0.0-test', getPath: () => work, getAppPath: () => root, quit: () => { global.__ipcTest.quits++; } },
  quits: 0,
  // アプリログ（src/main/log.ts）の差し替え
  readLog: () => '記録の中身\n', logFromRenderer: (level, message) => rendererLogs.push([level, message]),
  shell: { openExternal: async () => {}, trashItem: async () => {} },
  SITES: [site], getSite: () => site,
  listFloors: sites => [{ enabled: sites.has('dmm') }],
  openLoginWindow: (_site, callback) => { loginCallback = callback; },
  clearSiteSession: async () => {}, isSecureStorageAvailable: () => true,
  recordAuth: event => authEvents.push(event), authDiagnostics: () => '{}',
  DMM_LOGIN_TARGETS: {}, probeVideoLogin: async () => serviceProbe, probeBookComLogin: async () => serviceProbe,
  // 総集編の組み立ては通信・DBを伴うので、登録の契約だけを見る
  refreshCompilations: async () => ({ count: 0, needed: [] }), updateCatalog: async () => 0,
  catalogKeyOf: () => null, compilationCandidates: () => [], COMPILATION_GUESS_SETTING: 'compilation.guess',
  htmlToText: text => text ?? '', openExternalWeb: async () => {},
  // 統計の書き出しは ffmpeg を伴うので、受け渡しだけを見る
  VideoExporter: class {
    constructor(opts) { global.__ipcTest.exporterOpts = opts; }
    begin(options, destination) { global.__ipcTest.exports.push(['begin', options.format, destination]); return 'job-1'; }
    async frame(id, rgba) { global.__ipcTest.exports.push(['frame', id, rgba.length]); }
    async end(id) { global.__ipcTest.exports.push(['end', id]); return 'D:/out.mp4'; }
    cancel(id) { global.__ipcTest.exports.push(['cancel', id]); }
  },
  exports: [],
  // 店舗ページで分かった宣伝文句の控え（設定に持つ）
  knownBlurbTags: repo => JSON.parse(repo.getSetting('stats.blurbTags') ?? '[]'),
  rememberBlurbTags: () => {},
  // 新しい版の確認・データの削除は通信やファイルの削除を伴うので、受け渡しだけを見る
  checkLatestRelease: async current => ({ current, latest: '9.9.9', newer: true, url: null, publishedAt: null }),
  isRemovableUserData: dir => global.__ipcTest.removable,
  scheduleUserDataRemoval: dir => { global.__ipcTest.removals.push(dir); },
  removable: false,
  removals: []
};
const stub = path.join(work, 'stub.cjs');
fs.writeFileSync(stub, 'module.exports=global.__ipcTest');
/** ipc モジュール以外の依存はすべて差し替え、登録と委譲だけを見る。 */
function load(name) {
  let contents = fs.readFileSync(path.join(root, `src/main/ipc/${name}.ts`), 'utf8');
  contents = contents.replace(/from '(\.\.\/[^']+)'/g, `from ${JSON.stringify(stub)}`);
  const outfile = path.join(work, `${name}.cjs`);
  buildSync({ stdin: { contents, loader: 'ts', resolveDir: path.join(root, 'src/main/ipc') }, outfile,
    bundle: true, platform: 'node', format: 'cjs', alias: { electron: stub, '@shared': path.join(root, 'src/shared') }, logLevel: 'error' });
  return require(outfile);
}
const channels = prefix => [...handlers.keys()].filter(k => k.startsWith(prefix)).sort();
try {
  const sent = [], resets = [];
  const repo = { countGeneralBooks: () => 1, floorCounts: () => [{ floorKey: 'dmm:book', count: 3 }],
    resetMetaAttempts: id => resets.push(id), syncHistory: () => ['history'], lastSuccessfulSyncAt: () => 'last' };
  const credentials = { list: () => [], get: id => ({ siteId: id }), reveal: () => null, save: () => {}, clear: () => {} };
  const auth = load('auth').registerAuthIpc({ repo, credentials, send: (...args) => sent.push(args) });
  assert.deepEqual([...handlers.keys()].sort(), ['app:info', 'auth:status', 'auth:diagnostics', 'auth:login', 'auth:logout',
    'credentials:list', 'credentials:get', 'credentials:reveal', 'credentials:save', 'credentials:clear', 'library:floors'].sort());
  assert.equal((await invoke('library:floors')).floors[0].enabled, true);
  assert.deepEqual(auth.loggedInSites(), ['dmm']);
  const copy = auth.loggedInSites(); copy.length = 0;
  assert.deepEqual(auth.loggedInSites(), ['dmm']);
  // 確定結果には文言を付けず、サービス側も三状態のまま境界で変換する
  const [okStatus] = await invoke('auth:status');
  assert.equal(okStatus.message, null); assert.equal(okStatus.uncertain, false);
  assert.deepEqual(okStatus.services, { video: true, bookCom: true });

  // 判定できなかったときは前回値を保ち、理由は説明文にして返す
  probe = unknown('offline'); serviceProbe = unknown('offline');
  authEvents.length = 0;
  const [status] = await invoke('auth:status');
  assert.equal(status.uncertain, true); assert.equal(status.loggedIn, true);
  assert.deepEqual(status.services, { video: null, bookCom: null });
  assert.notEqual(status.message, null);
  assert.match(status.message, /DMM/); assert.match(status.message, /offline/);
  assert.deepEqual(authEvents.map(e => `${e.service}:${e.state}`), ['dmm:unknown', 'video:unknown', 'bookCom:unknown']);
  assert.deepEqual(auth.loggedInSites(), ['dmm']);

  // 確定した未ログインだけがログイン済みを解除する
  probe = unauthenticated; serviceProbe = unauthenticated;
  const [loggedOut] = await invoke('auth:status');
  assert.equal(loggedOut.loggedIn, false); assert.equal(loggedOut.uncertain, false); assert.equal(loggedOut.message, null);
  assert.deepEqual(loggedOut.services, { bookCom: false });
  assert.deepEqual(auth.loggedInSites(), []);
  // 未ログインを覚えているので、次に判定できなくても未ログインのまま
  probe = unknown('offline');
  const [stillOut] = await invoke('auth:status');
  assert.equal(stillOut.loggedIn, false); assert.equal(stillOut.uncertain, true);

  assert.equal(await invoke('auth:diagnostics'), null);
  await invoke('auth:logout', 'dmm'); assert.deepEqual(auth.loggedInSites(), []);
  await invoke('auth:login', 'dmm'); loginCallback(authenticated);
  assert.deepEqual(auth.loggedInSites(), ['dmm']); assert.deepEqual(resets, ['dmm']);
  assert.deepEqual(sent.at(-1), ['auth:changed', { siteId: 'dmm', loggedIn: true, service: null, uncertain: false }]);
  // ログイン窓が判定できずに閉じたときは、覚えている値を変えない
  await invoke('auth:login', 'dmm'); loginCallback(unknown('offline'));
  assert.deepEqual(auth.loggedInSites(), ['dmm']);
  assert.deepEqual(sent.at(-1), ['auth:changed', { siteId: 'dmm', loggedIn: true, service: null, uncertain: true }]);
  assert.deepEqual(invoke('credentials:get', 'dmm'), { siteId: 'dmm' });

  // 確かめ直しが重なったら順に走らせる。ログイン前に始まった確認が、後の結果を上書きしない
  let releaseProbe;
  const slow = new Promise((r) => { releaseProbe = r; });
  let probeCalls = 0;
  site.probeLogin = async () => { probeCalls++; if (probeCalls === 1) { await slow; return unauthenticated; } return authenticated; };
  const firstCheck = invoke('auth:status');
  const nextCheck = invoke('auth:status');
  const alsoNext = invoke('auth:status');
  await new Promise((r) => setImmediate(r));
  assert.equal(probeCalls, 1, 'the second check waits for the first');
  releaseProbe();
  assert.equal((await firstCheck)[0].loggedIn, false);
  assert.equal((await nextCheck)[0].loggedIn, true);
  assert.equal(await alsoNext, await nextCheck, 'requests made while one runs share the next run');
  assert.equal(probeCalls, 2); assert.deepEqual(auth.loggedInSites(), ['dmm']);
  site.probeLogin = async () => probe;
  console.log('PASS auth IPC channels, three-state result, boundary message, floor gating, login/logout and crawler state');

  let after = 0, cancelled = 0, called;
  const summary = { status: 'partial', floors: [] };
  const sync = { isRunning: false, run: async (...args) => { called = args; return summary; }, cancel: () => cancelled++ };
  load('sync').registerSyncIpc({ repo, sync, afterSync: () => after++ });
  assert.deepEqual(channels('sync:'), ['sync:history', 'sync:start', 'sync:cancel', 'sync:lastAt'].sort());
  assert.equal(await invoke('sync:start', ['dmm:book'], { full: true }), summary);
  assert.deepEqual(called, [['dmm:book'], { full: true }]); assert.equal(after, 1);
  sync.isRunning = true; await assert.rejects(invoke('sync:start', [])); assert.equal(after, 1);
  assert.equal(invoke('sync:cancel'), true); assert.equal(cancelled, 1);
  assert.deepEqual(invoke('sync:history'), ['history']); assert.equal(invoke('sync:lastAt'), 'last');
  console.log('PASS sync IPC channels, arguments, result, busy rejection and post-sync hook');

  // ── ライブラリ・ダウンロード・ジョブ ──
  const queries = [];
  const libraryRepo = {
    queryLibrary: q => { queries.push(q); return { items: [], total: 0 }; },
    queryLibraryIds: q => { queries.push(q); return [7]; },
    makers: () => ['maker'], tags: () => ['tag'], workTypeCounts: () => ['workType'],
    categoryCounts: () => ['category'], siteCounts: () => ['site'], favoriteCount: () => 2, usedCount: () => 3, localCounts: () => ({ have: 1 }),
    getProduct: id => ({ id }), markViewed: id => id !== 9, setFavorite: () => ({ id: 1, favoriteAt: 1 }),
    setUsed: (id, used) => { queries.push(['setUsed', id, used]); },
    getSetting: () => '0', setSetting: () => {}, autoUsed: () => true, setAutoUsed: on => { queries.push(['setAutoUsed', on]); }, compilationOf: () => ({ entries: [], containedIn: [], catalog: null })
  };
  const library = load('library').registerLibraryIpc({ repo: libraryRepo, send: (...args) => sent.push(args) });
  assert.deepEqual(channels('library:').filter(k => k !== 'library:floors'), ['library:query', 'library:queryIds', 'library:makers',
    'library:tags', 'library:creators', 'library:workTypes', 'library:facets', 'library:product', 'library:compilation', 'library:compilationGuess',
    'library:setCompilationGuess', 'library:compilationCandidates', 'library:setCompilationOverride', 'library:refreshCatalog',
    'library:openCompilationItem', 'library:markViewed', 'library:setFavorite', 'library:setUsed', 'library:autoUsed', 'library:setAutoUsed',
    'library:detail', 'library:files'].sort());
  assert.deepEqual(typeof library.fetchDetail, 'function');
  assert.deepEqual(typeof library.scheduleCompilations, 'function');
  assert.deepEqual(typeof library.runCompilations, 'function');
  // 引数が無い呼び出しでも空条件として扱う（rendererの既定）
  assert.deepEqual(invoke('library:query'), { items: [], total: 0 });
  assert.deepEqual(invoke('library:queryIds'), [7]);
  assert.deepEqual(queries, [{}, {}]);
  assert.deepEqual(invoke('library:facets'), { categories: ['category'], sites: ['site'], favorites: 2, used: 3, local: { have: 1 } });
  assert.deepEqual(invoke('library:product', 5), { id: 5 });
  // ♡「使った」は、付け外ししたあとの作品を返す（一覧のカードをその場で差し替えるため）
  assert.deepEqual(invoke('library:setUsed', 5, true), { id: 5 });
  assert.deepEqual(queries.at(-1), ['setUsed', 5, true]);
  // 閲覧で自動的に「使った」にするかの設定（既定はオン）
  assert.equal(invoke('library:autoUsed'), true);
  assert.equal(invoke('library:setAutoUsed', false), true); // 偽の repo は常に true を返す
  assert.deepEqual(queries.at(-1), ['setAutoUsed', false]);
  // 中身を開いて利用日を付けたら、一覧に知らせる（利用日順の並びと ♥ を直す）。付けなかったとき（設定がオフ）は知らせない
  const sentBefore = sent.length;
  invoke('library:markViewed', 5);
  assert.deepEqual(sent.slice(sentBefore), [['library:changed', { productRef: 5 }]]);
  invoke('library:markViewed', 9);
  assert.equal(sent.length, sentBefore + 1);
  console.log('PASS library IPC channels, default arguments and repository delegation');

  // ── プレイリスト ──
  const playlistCalls = [];
  const lists = [{ id: 1, name: 'あとで', count: 0, createdAt: 1, updatedAt: 1 }];
  const playlistRepo = {
    listPlaylists: () => lists,
    getPlaylist: id => lists.find(p => p.id === id) ?? null,
    createPlaylist: name => { playlistCalls.push(['create', name]); return lists[0]; },
    renamePlaylist: (id, name) => { playlistCalls.push(['rename', id, name]); },
    deletePlaylist: id => { playlistCalls.push(['delete', id]); },
    addToPlaylist: (id, refs) => { playlistCalls.push(['add', id, refs]); return refs.length; },
    removeFromPlaylist: (id, refs) => { playlistCalls.push(['remove', id, refs]); return refs.length; },
    playlistsOf: ref => { playlistCalls.push(['of', ref]); return lists; }
  };
  load('playlists').registerPlaylistsIpc({ repo: playlistRepo, send: (...args) => sent.push(args) });
  assert.deepEqual(channels('playlists:'), ['playlists:list', 'playlists:create', 'playlists:rename', 'playlists:delete',
    'playlists:add', 'playlists:remove', 'playlists:of'].sort());
  assert.deepEqual(invoke('playlists:list'), lists);
  // 作るときに作品を渡したら、そのまま入れる
  assert.deepEqual(invoke('playlists:create', ' あとで ', [3, 4]), lists[0]);
  assert.deepEqual(playlistCalls, [['create', 'あとで'], ['add', 1, [3, 4]]]);
  // 名前が空なら作らない
  assert.throws(() => invoke('playlists:create', '  '));
  assert.equal(invoke('playlists:add', 1, [5]), 1);
  assert.equal(invoke('playlists:remove', 1, [5]), 1);
  // 変わったことは一覧つきで知らせる（サイドバーと小窓がすぐ揃う）
  assert.deepEqual(sent.at(-1), ['playlists:changed', { playlists: lists }]);
  invoke('playlists:rename', 1, '後で見る'); invoke('playlists:delete', 1);
  assert.deepEqual(playlistCalls.slice(-4), [['add', 1, [5]], ['remove', 1, [5]], ['rename', 1, '後で見る'], ['delete', 1]]);
  console.log('PASS playlist IPC channels, 作成時の同時追加、空名の拒否と変更通知');

  // ── ティア表 ──
  const tierCalls = [];
  const usedTierImages = new Set();
  const tierRepo = { tiers: new Proxy({}, { get: (_t, method) => (...args) => {
    tierCalls.push([method, ...args]);
    if (method === 'imageFiles') return [];
    if (method === 'usedImageFiles') return usedTierImages;
    if (method === 'addCustom') return { added: args[1].length, overflow: 0 };
    if (method === 'get') return { id: args[0], name: '表' };
    return method;
  } }) };
  load('tiers').registerTiersIpc({ repo: tierRepo, getWindow: () => null });
  assert.deepEqual(channels('tiers:'), ['tiers:list', 'tiers:get', 'tiers:create', 'tiers:duplicate', 'tiers:rename', 'tiers:delete',
    'tiers:add', 'tiers:addImages', 'tiers:addText', 'tiers:save', 'tiers:covers'].sort());
  invoke('tiers:create', ' 表 '); invoke('tiers:add', 1, [2]);
  assert.deepEqual(tierCalls, [['create', '表'], ['add', 1, [2]]]);
  assert.throws(() => invoke('tiers:create', '  '));
  assert.throws(() => invoke('tiers:addText', 1, '  '));
  invoke('tiers:addText', 1, ' 一位 ');
  assert.deepEqual(tierCalls.at(-1), ['addCustom', 1, [{ imageFile: null, label: '一位' }]]);
  invoke('tiers:duplicate', 1);
  assert.deepEqual(tierCalls.at(-1), ['duplicate', 1, '表 のコピー']);
  // 画像は中身で確かめる（拡張子は見ない）。読めないものは名前を返し、読めたものは covers に置く
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const added = await invoke('tiers:addImages', 1, [{ name: 'best.webp', data: png }, { name: 'note.png', data: new TextEncoder().encode('not an image') }]);
  assert.deepEqual(added.rejected, ['note.png']);
  const [, , [entry]] = tierCalls.findLast((c) => c[0] === 'addCustom');
  assert.match(entry.imageFile, /^tier-[0-9a-f]{40}\.png$/);
  assert.equal(entry.label, 'best');
  assert.ok(fs.existsSync(path.join(work, 'covers', entry.imageFile)), '足した画像を covers に置く');
  // どの表も使わなくなった画像は、保存のあとに消す（表紙は消さない）
  fs.writeFileSync(path.join(work, 'covers', 'cover.jpg'), 'x');
  invoke('tiers:save', 1, { tiers: [], items: [] });
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!fs.existsSync(path.join(work, 'covers', entry.imageFile)), '使わない画像は消す');
  assert.ok(fs.existsSync(path.join(work, 'covers', 'cover.jpg')), '表紙は残す');
  assert.deepEqual(invoke('tiers:covers', 1), {});
  console.log('PASS tier IPC channels, 名前・文字の確認, 画像の取り込みと片付け');

  // ── 共有（結果の画像の保存・コピー） ──
  load('share').registerShareIpc({ getWindow: () => null });
  assert.deepEqual(channels('share:'), ['share:copyImage', 'share:saveImage']);
  // 保存先の選択を取り消したら書かない。形式は PNG・JPEG・WebP。ファイル名に使えない文字は _ にする
  for (const format of ['png', 'jpg', 'webp']) assert.equal(await invoke('share:saveImage', new Uint8Array([1]), 'a/b:c', format), null);
  assert.equal(path.basename(global.__ipcTest.saveDialogs.at(-1).defaultPath), 'a_b_c.webp');
  await assert.rejects(invoke('share:saveImage', new Uint8Array([1]), 'x', 'bmp'));
  await assert.rejects(invoke('share:saveImage', new Uint8Array(), 'x', 'png'));
  saveDialogResult = { canceled: false, filePath: path.join(work, 'shared.png') };
  assert.equal(await invoke('share:saveImage', png, '表', 'png'), path.join(work, 'shared.png'));
  assert.deepEqual([...fs.readFileSync(path.join(work, 'shared.png'))], [...png]);
  saveDialogResult = { canceled: true };
  // コピーは PNG だけをクリップボードに置く
  assert.equal(await invoke('share:copyImage', png), true);
  assert.deepEqual(global.__ipcTest.clipboardItems.at(-1).types, ['image/png']);
  await assert.rejects(invoke('share:copyImage', new TextEncoder().encode('not an image')));
  await assert.rejects(invoke('share:copyImage', 'x'));
  console.log('PASS share IPC: 保存の形式・ファイル名・取り消し, PNG のコピー');

  // ── 統計・書き出し ─────────────────────────────────
  const statsSettings = new Map();
  let extraStatsRows = [];
  const statsRepo = {
    getSetting: key => statsSettings.get(key) ?? null, setSetting: (key, value) => statsSettings.set(key, value),
    statsRows: () => [
      { siteId: 'dmm', workType: 'voice', purchasedAt: '2024-01-05', maker: 'A', creators: [], tags: ['成人向け', '寝取り・寝取られ・NTR'] },
      { siteId: 'dlsite', workType: 'voice', purchasedAt: '2024-02-05 10:00', maker: 'B', creators: [], tags: ['寝取られ'] },
      ...extraStatsRows
    ],
    play: { allSessions: () => [{ productRef: 1, startedAt: Date.UTC(2024, 0, 5, 12), endedAt: Date.UTC(2024, 0, 5, 13), kind: 'listen' }] }
  };
  load('stats').registerStatsIpc({ repo: statsRepo, jobs: { tools: () => ({ ffmpeg: 'ffmpeg.exe' }) }, workDir: work, getWindow: () => null });
  assert.deepEqual(channels('stats:'), ['stats:summary', 'stats:race', 'stats:attributeRules', 'stats:tagRules', 'stats:setTagRule', 'stats:clearExcluded',
    'stats:dictionary', 'stats:editDictionary', 'stats:dismissSuggestion', 'stats:exportBegin', 'stats:exportFrame', 'stats:exportEnd',
    'stats:exportCancel', 'stats:usage'].sort());
  // 利用時間は記録と作品を突き合わせて集計する（作品の id が分からない行は数えない）
  assert.equal(invoke('stats:usage', {}).totalMs, 0);
  const statsSummary = invoke('stats:summary', {});
  assert.equal(statsSummary.total, 2);
  assert.deepEqual(statsSummary.tags.map(t => [t.label, t.count]), [['寝取り・寝取られ（NTR）', 2]]); // サイトをまたいで名寄せ
  // ゲームジャンル欄で見た語は数えない（公式ジャンルに無い語のとき。公式ジャンルなら分類が勝つ）
  extraStatsRows = [{ siteId: 'dmm', workType: 'game', purchasedAt: '2024-03-01', maker: 'C', creators: [], tags: ['密室強要サスペンス', '寝取られ'] }];
  assert(invoke('stats:summary', {}).tags.some(t => t.label === '密室強要サスペンス'));
  statsSettings.set('stats.blurbTags', JSON.stringify(['密室強要サスペンス', '寝取られ']));
  const withBlurbs = invoke('stats:summary', {});
  assert(!withBlurbs.tags.some(t => t.label === '密室強要サスペンス'));
  assert.equal(withBlurbs.excludedTags.find(t => t.label === '密室強要サスペンス')?.kind, 'blurb');
  assert.deepEqual(withBlurbs.tags.map(t => [t.label, t.count]), [['寝取り・寝取られ（NTR）', 3]]);
  statsSettings.delete('stats.blurbTags');
  extraStatsRows = [];
  assert.equal(invoke('stats:race', { dimension: 'tag', mode: 'cumulative', topN: 5 }).months.length, 2);
  // タグの上書きは設定に残り、集計に効く
  const ntr = statsSummary.tags[0].key;
  statsSettings.set('stats.blurbTags', JSON.stringify(['x']));
  assert.deepEqual(invoke('stats:setTagRule', ntr, 'exclude'), { exclude: [ntr], include: [], groups: null });
  assert.equal(JSON.parse(statsSettings.get('stats.tagRules')).blurbs, undefined); // 控えは上書きの設定に混ぜない
  statsSettings.delete('stats.blurbTags');
  assert.equal(invoke('stats:summary', {}).tags.length, 0);
  assert.deepEqual(invoke('stats:setTagRule', ntr, 'reset'), { exclude: [], include: [], groups: null });
  assert.deepEqual(invoke('stats:tagRules'), { exclude: [], include: [], groups: null });
  invoke('stats:setTagRule', ntr, 'exclude');
  assert.deepEqual(invoke('stats:clearExcluded'), { exclude: [], include: [], groups: null });
  // 名寄せの辞典: 既定 → 名前を変える（外した印も付け替わる）→ 消す（印も外れる）→ 既定に戻す
  assert.equal(invoke('stats:dictionary').edited, false);
  invoke('stats:setTagRule', ntr, 'exclude');
  let dict = invoke('stats:editDictionary', { type: 'renameGroup', from: '寝取り・寝取られ（NTR）', to: ' NTR ' });
  assert.equal(dict.edited, true);
  assert(dict.groups.some(g => g.label === 'NTR' && g.count === 2));
  assert.deepEqual(invoke('stats:tagRules').exclude, ['g:NTR']);
  assert.equal(invoke('stats:summary', {}).tags.length, 0); // 名前を変えても外したまま
  dict = invoke('stats:editDictionary', { type: 'deleteGroup', label: 'NTR' });
  assert.deepEqual(invoke('stats:tagRules').exclude, []);
  assert.deepEqual(invoke('stats:summary', {}).tags.map(t => t.label).sort(), ['寝取られ', '寝取り・寝取られ・NTR']); // 寄せなくなった
  assert.throws(() => invoke('stats:editDictionary', { type: 'addGroup', label: '' }));
  // 寄せる候補を外すと、以後は出ない。外した組は辞典を既定に戻しても覚えている
  dict = invoke('stats:dictionary');
  const suggestion = dict.suggestions[0];
  assert(suggestion, '辞典からグループを消したので、寝取り・寝取られ・NTR ⇔ 寝取られ が候補に出る');
  dict = invoke('stats:dismissSuggestion', suggestion.id);
  assert(!dict.suggestions.some(s => s.id === suggestion.id));
  assert.deepEqual(JSON.parse(statsSettings.get('stats.tagRules')).dismissed, [suggestion.id]);
  assert.throws(() => invoke('stats:dismissSuggestion', 'bad'));
  dict = invoke('stats:editDictionary', { type: 'reset' });
  assert.equal(dict.edited, false);
  assert.deepEqual(JSON.parse(statsSettings.get('stats.tagRules')).dismissed, [suggestion.id]);
  assert.equal(invoke('stats:tagRules').groups, null);
  assert.deepEqual(invoke('stats:summary', {}).tags.map(t => t.label), ['寝取り・寝取られ（NTR）']);
  assert.throws(() => invoke('stats:setTagRule', '', 'exclude'));
  // 保存先の選択を取り消したら始めない
  saveDialogResult = { canceled: true };
  assert.equal(await invoke('stats:exportBegin', { format: 'mp4', width: 640, height: 360, fps: 30 }, 'a'), null);
  await assert.rejects(async () => invoke('stats:exportBegin', { format: 'avi' }, 'a'));
  saveDialogResult = { canceled: false, filePath: 'D:/out.mp4' };
  assert.deepEqual(await invoke('stats:exportBegin', { format: 'mp4', width: 640, height: 360, fps: 30 }, 'a'), { id: 'job-1', path: 'D:/out.mp4' });
  await invoke('stats:exportFrame', 'job-1', new Uint8Array(4));
  assert.equal(await invoke('stats:exportEnd', 'job-1'), 'D:/out.mp4');
  invoke('stats:exportCancel', 'job-1');
  assert.deepEqual(global.__ipcTest.exports, [['begin', 'mp4', 'D:/out.mp4'], ['frame', 'job-1', 4], ['end', 'job-1'], ['cancel', 'job-1']]);
  assert.equal(global.__ipcTest.exporterOpts.ffmpeg(), 'ffmpeg.exe');
  console.log('PASS stats IPC channels, 名寄せした集計、タグの上書き、書き出しの受け渡しと取り消し');

  const downloadCalls = [];
  const settings = { root: 'D:/lib', concurrency: 1 };
  const downloads = {
    enqueue: ids => { downloadCalls.push(['enqueue', ids]); return 2; },
    enqueueVideo: (id, quality) => { downloadCalls.push(['enqueueVideo', id, quality]); return 1; },
    redownload: () => 1, list: () => ['row'], estimate: () => ({ products: 1 }),
    pause: () => {}, resume: () => {}, cancel: () => {}, retry: () => {}, remove: () => {},
    resumeAll: () => 3, pauseAll: () => 4, clearFinished: () => 5,
    settings: () => settings, saveSettings: next => { downloadCalls.push(['saveSettings', next]); }
  };
  load('downloads').registerDownloadsIpc({ downloads, getWindow: () => null });
  assert.deepEqual(channels('download:'), ['download:enqueue', 'download:enqueueVideo', 'download:redownload', 'download:list',
    'download:estimate', 'download:pause', 'download:resume', 'download:cancel', 'download:retry', 'download:remove',
    'download:resumeAll', 'download:pauseAll', 'download:clearFinished', 'download:settings', 'download:saveSettings',
    'download:pickRoot'].sort());
  assert.equal(invoke('download:enqueue', [1, 2]), 2);
  assert.equal(invoke('download:enqueueVideo', 3, 'q:6000'), 1);
  assert.deepEqual(invoke('download:saveSettings', { concurrency: 2 }), settings);
  // 保存先の選択を取り消したら、設定は変えずに現在値を返す
  assert.equal(await invoke('download:pickRoot'), settings);
  assert.deepEqual(downloadCalls, [['enqueue', [1, 2]], ['enqueueVideo', 3, 'q:6000'], ['saveSettings', { concurrency: 2 }]]);
  console.log('PASS download IPC channels, delegation and cancelled folder choice');

  const jobCalls = [];
  const jobSettings = { autoExtract: true }, jobTools = { sevenZip: '7z.exe' };
  const jobs = {
    list: () => ['job'], settings: () => jobSettings, tools: () => jobTools,
    saveSettings: next => { jobCalls.push(['saveSettings', next]); },
    cancel: id => jobCalls.push(['cancel', id]), retry: id => jobCalls.push(['retry', id]), remove: id => jobCalls.push(['remove', id]),
    forProduct: id => [id]
  };
  load('jobs').registerJobsIpc({ repo: libraryRepo, jobs, getWindow: () => null, filesChanged: () => {} });
  assert.deepEqual(channels('jobs:'), ['jobs:list', 'jobs:settings', 'jobs:saveSettings', 'jobs:pickTool', 'jobs:extract',
    'jobs:flacEstimate', 'jobs:flac', 'jobs:lossyOnly', 'jobs:stripPdf', 'jobs:pdfToImages', 'jobs:cancel', 'jobs:retry', 'jobs:remove',
    'jobs:forProduct', 'jobs:removeExtracted'].sort());
  assert.deepEqual(invoke('jobs:list'), ['job']);
  assert.deepEqual(invoke('jobs:settings'), { settings: jobSettings, tools: jobTools });
  assert.deepEqual(invoke('jobs:saveSettings', { autoFlac: false }), { settings: jobSettings, tools: jobTools });
  // ツールの選択を取り消したら保存しない
  assert.deepEqual(await invoke('jobs:pickTool', 'sevenZip'), { settings: jobSettings, tools: jobTools });
  assert.deepEqual(jobCalls, [['saveSettings', { autoFlac: false }]]);
  console.log('PASS job IPC channels, settings round trip and cancelled tool choice');

  // ── 分割後の登録漏れ・二重登録を、ソース全体で確かめる ──
  // ── アプリログの書き出し ─────────────────────────────
  let busy = true;
  load('app').registerAppIpc({ repo: { setSetting: () => {} }, getWindow: () => null, isBusy: () => busy });
  // app:info は認証モジュールが登録している（先に読み込んでいる）
  assert.deepEqual(channels('app:').sort(), ['app:about', 'app:info', 'app:saveLog', 'app:setLanguage', 'app:checkUpdate', 'app:deleteUserDataAndQuit'].sort());
  // ウィンドウを閉じたときの動き（tray.ts。メインの入口で登録する）は、ここでは数えない

  // 新しい版の確認は、アプリの版を渡す
  assert.deepEqual(await invoke('app:checkUpdate'), { current: '0.0.0-test', latest: '9.9.9', newer: true, url: null, publishedAt: null });
  // ユーザーデータを削除して終了: 同期・ダウンロード・後処理の途中は断る。データのフォルダと確かめられなければ消さない
  assert.throws(() => invoke('app:deleteUserDataAndQuit'), /途中|running/);
  busy = false;
  assert.throws(() => invoke('app:deleteUserDataAndQuit'), /確かめられなかった|Could not confirm/);
  assert.deepEqual(global.__ipcTest.removals, []);
  global.__ipcTest.removable = true;
  assert.equal(invoke('app:deleteUserDataAndQuit'), work);
  assert.deepEqual(global.__ipcTest.removals, [work]);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(global.__ipcTest.quits, 1, '消す処理を残してから終了する');

  // 取り消したらファイルを作らない
  saveDialogResult = { canceled: true };
  assert.equal(await invoke('app:saveLog'), null);

  // 保存先を選んだら、版・環境の見出しつきで書き出す
  const logFile = path.join(work, 'app-log.txt');
  saveDialogResult = { canceled: false, filePath: logFile };
  assert.equal(await invoke('app:saveLog'), logFile);
  const written = fs.readFileSync(logFile, 'utf8');
  assert.match(written, /0\.0\.0-test/, 'アプリの版を書き出しに含める');
  assert.match(written, /userData:/, '置き場所を書き出しに含める');
  assert.match(written, /記録の中身/, '記録そのものを書き出しに含める');

  // 画面側の記録も同じ記録に残す
  listeners.get('app:log')(null, 'warn', '画面のエラー');
  assert.deepEqual(rendererLogs, [['warn', '画面のエラー']]);

  const sources = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts')) sources.push(full);
    }
  };
  walk(path.join(root, 'src/main'));
  const owner = new Map();
  for (const file of sources) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/(?:ipcMain|webContents\.ipc)\.handle\(\s*'([^']+)'/g)) {
      const previous = owner.get(match[1]);
      assert.equal(previous, undefined, `duplicate handler ${match[1]} in ${path.relative(root, file)} and ${previous}`);
      owner.set(match[1], path.relative(root, file));
    }
  }
  const preload = fs.readFileSync(path.join(root, 'src/preload/index.ts'), 'utf8');
  const invoked = [...preload.matchAll(/ipcRenderer\.invoke\(\s*'([^']+)'/g)].map(m => m[1]);
  const missing = [...new Set(invoked)].filter(channel => !owner.has(channel));
  assert.deepEqual(missing, [], `preload invokes channels with no handler: ${missing.join(', ')}`);
  assert(owner.size >= invoked.length, 'every invoked channel must be registered once');
  console.log(`PASS ${owner.size} channels registered once across ${sources.length} main sources, all preload channels handled`);
} finally {
  delete global.__ipcTest;
  fs.rmSync(work, { recursive: true, force: true });
}
