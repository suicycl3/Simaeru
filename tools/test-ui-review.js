// Actual production renderer with isolated in-memory APIs. No account/network data.
const { app, BrowserWindow, session, protocol } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const zlib = require('node:zlib');
const { pathToFileURL } = require('node:url');

/** 見本の PNG（一色）。外部の画像を持ち込まずに、大きさの分かる画像を作る */
function makePng(w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h); // すべて 0（黒）＋各行のフィルタ種別 0
  const chunk = (type, body) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, 'ascii'), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(typed) >>> 0);
    return Buffer.concat([len, typed, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // 8bit
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}
const root = path.resolve(__dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mylibrary-ui-regression-'));
app.setPath('userData', path.join(work, 'profile'));
app.on('window-all-closed', () => {});
const preload = path.join(work, 'preload.js');
buildSync({ entryPoints: [path.join(__dirname, 'ui-regression-preload.ts')], bundle: true, format: 'iife', platform: 'browser', outfile: preload, alias: { '@shared': path.join(root, 'src/shared') }, logLevel: 'error' });
// 画面より大きい見本の画像（倍率の表示を確かめる）。solid なので deflate すれば小さい
const fixtureImage = path.join(work, 'fixture.png');
fs.writeFileSync(fixtureImage, makePng(4000, 3000));
process.env.UI_FIXTURE_IMAGE = pathToFileURL(fixtureImage).href;
process.env.UI_FIXTURE_IMAGE_SIZE = String(fs.statSync(fixtureImage).size);

const wait = ms => new Promise(r => setTimeout(r, ms));
// 読み込みに何度か失敗する画像（アーカイブを初めて開いたときの Windows の検査中を真似る）。UI-23 で使う
protocol.registerSchemesAsPrivileged([{ scheme: 'mylib', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const flaky = { failures: 0, requests: 0 };

app.whenReady().then(async () => {
  protocol.handle('mylib', () => {
    flaky.requests++;
    if (flaky.requests <= flaky.failures) return new Response('scanning', { status: 500 });
    return new Response(fs.readFileSync(fixtureImage), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' } });
  });
  const win = new BrowserWindow({ show: false, width: 1440, height: 900, webPreferences: { preload, contextIsolation: false, sandbox: false } });
  win.webContents.on('console-message', (_event, level, message) => { if (level === 3) console.error(`renderer: ${message}`); });
  // Mock covers must not contact real hosts.
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_details, callback) => callback({ cancel: true }));
  const js = source => win.webContents.executeJavaScript(source);
  const until = async source => { for (let i = 0; i < 100; i++) { if (await js(source)) return; await wait(50); } throw new Error(`Timeout: ${source}`); };
  const input = async text => {
    await js(`(() => { const el = document.querySelector('.toolbar__search input'); el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await wait(350);
  };
  try {
    await win.loadFile(path.join(root, 'out/renderer/index.html'));
    await until(`document.querySelectorAll('.card').length > 0`);
    await input('UNMATCHED_REVIEW_123');
    await until(`document.querySelector('.toolbar__count')?.textContent.includes('0')`);
    assert(await js(`!!document.querySelector('.sidebar') && !!document.querySelector('.toolbar__search input') && !document.querySelector('.gate')`));
    await js(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Clear filters').click()`);
    await until(`document.querySelectorAll('.card').length > 0`);
    console.log('PASS UI-01: offline zero results preserve the library and clear filters');
    // The parent must not cancel the native button activation key.
    assert(await js(`(() => { const star = document.querySelector('.fav'); star.focus(); return star.dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', bubbles:true, cancelable:true })); })()`));
    await js(`document.querySelector('.fav').click()`);
    assert.equal(await js(`window.__review.favorites`), 1);
    assert.equal(await js(`!!document.querySelector('.detail')`), false);
    console.log('PASS UI-02: star activation does not open the card');
    // ♡「使った」も★と同じで、押してもカードは開かない。印は押した直後に出る
    await js(`document.querySelector('.card .used').click()`);
    await until(`!!document.querySelector('.card .used--on')`);
    assert.equal(await js(`!!document.querySelector('.detail')`), false);
    assert.equal(await js(`document.querySelector('.card .used').textContent`), '♥');
    const usedFloor = `Array.from(document.querySelectorAll('.floor')).find(b => b.textContent.includes('Used'))`;
    await until(`(${usedFloor}).querySelector('.floor__count').textContent === '1'`);
    await js(`document.querySelector('.card .used').click()`);
    await until(`!document.querySelector('.card .used--on')`);
    await until(`(${usedFloor}).querySelector('.floor__count').textContent === '0'`);
    console.log('PASS UI-06: the used heart toggles in place, updates the sidebar count and does not open the card');

    // プレイリスト: サイドバーで作り、選んだ作品を小窓から入れる
    await js(`Array.from(document.querySelectorAll('.sidebar__heading--row button')).find(b => b.textContent.includes('New')).click()`);
    await until(`!!document.querySelector('.sidebar__filterRow input[aria-label="New playlist name"]')`);
    await js(`(() => { const el = document.querySelector('.sidebar__filterRow input[aria-label="New playlist name"]'); el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'Later'); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
    await until(`!!document.querySelector('.floor--row')`);
    assert(await js(`document.querySelector('.floor--row').textContent.startsWith('Later')`));
    // Ctrl+クリックで選び、選択バーからプレイリストの小窓を開いて入れる
    await js(`document.querySelector('.card').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))`);
    await js(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Add to playlist').click()`);
    await until(`!!document.querySelector('.playlistpick')`);
    await js(`document.querySelector('.playlistpick__item').click()`);
    await until(`!document.querySelector('.playlistpick')`);
    await until(`document.querySelector('.floor--row .floor__count').textContent === '1'`);
    console.log('PASS UI-07: a playlist is created from the sidebar and selected items are added through the picker');

    // サムネイルの ＋ からも、入れ先を選んで入れられる
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(`!document.querySelector('.card__check')`);
    await js(`document.querySelectorAll('.card')[1].querySelector('.toPlaylist').click()`);
    await until(`!!document.querySelector('.playlistpick')`);
    assert.equal(await js(`!!document.querySelector('.detail')`), false); // カードは開かない
    await js(`document.querySelector('.playlistpick__item').click()`);
    await until(`document.querySelector('.floor--row .floor__count').textContent === '2'`);
    console.log('PASS UI-08: the card thumbnail button adds a single item to a chosen playlist');

    // 消すときは、OS の確認窓ではなくアプリの中で尋ねる（ほかの削除と同じ見た目）
    await js(`document.querySelectorAll('.floor--row .floor__act')[1].click()`);
    await until(`!!document.querySelector('.sidebar .confirm--danger')`);
    await js(`Array.from(document.querySelectorAll('.confirm--danger button')).find(b => b.textContent === 'Cancel').click()`);
    await until(`!document.querySelector('.sidebar .confirm--danger') && !!document.querySelector('.floor--row')`);
    await js(`document.querySelectorAll('.floor--row .floor__act')[1].click()`);
    await until(`!!document.querySelector('.sidebar .confirm--danger')`);
    await js(`Array.from(document.querySelectorAll('.confirm--danger button')).find(b => b.textContent === 'Delete').click()`);
    await until(`!document.querySelector('.floor--row')`);
    console.log('PASS UI-09: deleting a playlist asks inside the app and can be cancelled');

    // 紐付け済みのゲームは、詳細の上部（画像・再生と同じ場所）からも起動できる
    const gameTitle = await js(`window.api.library.query({ limit: 5000 }).then(r => (r.items.find(p => p.installation) || {}).title || '')`);
    assert(gameTitle);
    await input(gameTitle);
    await until(`document.querySelectorAll('.card').length > 0`);
    await js(`document.querySelector('.card').click()`);
    await until(`!!document.querySelector('.detail .install__actions button')`);
    // 差し込む順は中身の読み込み次第なので、見た目の並び（左上から）で確かめる
    const topButtons = await js(`Array.from(document.querySelectorAll('.detail__primary button'))
      .map(b => ({ label: b.textContent.trim(), top: Math.round(b.getBoundingClientRect().top), left: Math.round(b.getBoundingClientRect().left) }))
      .sort((a, b) => a.top - b.top || a.left - b.left).map(b => b.label)`);
    assert.equal(topButtons[0], '▶ Launch'); // 先頭に出す
    assert(await js(`Array.from(document.querySelectorAll('.detail .install__actions button')).some(b => b.textContent.trim() === '▶ Launch')`));
    await js(`Array.from(document.querySelectorAll('.detail__primary button')).find(b => b.textContent.trim() === '▶ Launch').click()`);
    await until(`(window.__launched || []).length === 1`);
    await js(`document.querySelector('.detail__close').click()`);
    await input('');
    await until(`document.querySelectorAll('.card').length > 1`);
    console.log('PASS UI-10: a linked game can be launched from the top of the details');

    // 画像ビューア: 倍率は原寸に対する割合で出す（「全体」でも 100% と出さない）。大きさと容量も出す
    await js(`document.querySelector('.card').click()`);
    await until(`Array.from(document.querySelectorAll('.detail__primary button')).some(b => b.textContent.includes('View images'))`);
    await js(`Array.from(document.querySelectorAll('.detail__primary button')).find(b => b.textContent.includes('View images')).click()`);
    // 読み込めてから大きさが出る
    await until(`document.querySelector('.viewerMeta')?.textContent.includes('4000')`);
    const meta = await js(`document.querySelector('.viewerMeta').textContent`);
    assert(meta.includes('4000×3000'), meta); // 原寸の大きさ
    assert(/\d+(\.\d+)?\s*[KMG]?B/.test(meta), meta); // 容量
    const percent = () => js(`Number(document.querySelector('.zoomCtl__value').textContent.replace('%',''))`);
    const contain = await percent();
    assert(contain > 0 && contain < 100, `全体表示は原寸より小さいはず: ${contain}%`);
    // 合わせ方はビューアの上のリスト（全体・全体（拡大）・幅合わせ・高さ合わせ・原寸）。原寸で 100%
    const fitSelect = `document.querySelector('select[aria-label="Fit"]')`;
    assert.deepEqual(await js(`Array.from(${fitSelect}.options).map(o => o.textContent)`), ['Fit page', 'Whole (enlarge)', 'Fit width', 'Fit height', 'Actual size']);
    assert.equal(await js(`${fitSelect}.value`), 'contain', '既定の合わせ方は「全体」');
    const chooseFit = (value) => js(`(() => { const e = ${fitSelect}; e.focus(); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const imgBox = `(() => { const s = document.querySelector('.stage'); const i = document.querySelector('.stage__img'); return { sw: s.clientWidth, sh: s.clientHeight, iw: i.offsetWidth, ih: i.offsetHeight }; })()`;
    await chooseFit('fill');
    await wait(200);
    // 選んだらリストからフォーカスを外す（← → などのキーがページ送りに効くように）
    assert.equal(await js(`document.activeElement === ${fitSelect}`), false);
    // 全体（拡大）: 画面に収まり、幅か高さのどちらかが画面いっぱい
    const fill = await js(imgBox);
    assert(fill.iw <= fill.sw && fill.ih <= fill.sh && (fill.sw - fill.iw <= 1 || fill.sh - fill.ih <= 1), JSON.stringify(fill));
    await chooseFit('height');
    await wait(200);
    // 高さ合わせ: 高さが画面いっぱい（横にはみ出すぶんは横にスクロール）
    const tall = await js(imgBox);
    assert(Math.abs(tall.sh - tall.ih) <= 1, JSON.stringify(tall));
    // F キーで次（高さ合わせ → 原寸）
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }))`);
    await until(`${fitSelect}.value === 'original' && document.querySelector('.zoomCtl__value').textContent === '100%'`);
    // 原寸から拡大すると、そのぶん増える
    await js(`document.querySelectorAll('.zoomCtl button')[2].click()`);
    await until(`Number(document.querySelector('.zoomCtl__value').textContent.replace('%','')) > 100`);
    // 表示の設定（⚙）は、いちばん小さい窓（1024×640）でも画面に収まり、はみ出すぶんは中で送る
    const [fullW, fullH] = win.getContentSize();
    win.setContentSize(1024, 640);
    await wait(200);
    await js(`Array.from(document.querySelectorAll('.popoverWrap > button')).find(b => b.textContent.trim() === '⚙').click()`);
    await until(`!!document.querySelector('.viewerPrefs')`);
    await js(`(() => { const e = document.querySelector('.viewerPrefs select[aria-label="Image fit"]'); e.value = 'width'; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await until(`${fitSelect}.value === 'width'`);
    assert.equal(await js(`JSON.parse(localStorage.getItem('viewer.prefs')).imageFit`), 'width');
    const prefsBox = await js(`(() => { const e = document.querySelector('.viewerPrefs'); const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, vh: innerHeight, scrolls: e.scrollHeight > e.clientHeight }; })()`);
    assert(prefsBox.top >= 0 && prefsBox.bottom <= prefsBox.vh, JSON.stringify(prefsBox));
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(`!document.querySelector('.viewerPrefs')`);
    win.setContentSize(fullW, fullH);
    await wait(200);
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await js(`(() => { const p = JSON.parse(localStorage.getItem('viewer.prefs') || '{}'); p.imageFit = 'contain'; localStorage.setItem('viewer.prefs', JSON.stringify(p)); })()`);
    console.log('PASS UI-11: the image viewer shows the scale against the original size, with pixel size and bytes; the fit is a list and its default is set in the settings');
    // タグ欄もブランドと同じく、件数順・名前順と昇順・降順を切り替えられる
    const tagSection = `Array.from(document.querySelectorAll('.sidebar__section')).find(s => s.querySelector('.sidebar__heading')?.firstChild?.textContent === 'Tags')`;
    await until(`(${tagSection})?.querySelectorAll('.maker').length >= 3`);
    const tagRows = () => js(`Array.from((${tagSection}).querySelectorAll('.maker')).map(b => ({ name: b.querySelector('.maker__name').textContent, count: Number(b.querySelector('.maker__count').textContent) }))`);
    const byCount = await tagRows();
    assert(byCount.every((r, i) => i === 0 || byCount[i - 1].count >= r.count), JSON.stringify(byCount)); // 既定は件数の多い順
    await js(`Array.from((${tagSection}).querySelectorAll('.sidebar__sortRow button')).find(b => b.textContent === 'Name').click()`);
    await wait(100);
    const isSorted = (rows, sign) => rows.every((r, i) => i === 0 || sign * rows[i - 1].name.localeCompare(r.name, 'en-US') <= 0);
    const byNameDesc = await tagRows();
    assert(isSorted(byNameDesc, -1), JSON.stringify(byNameDesc));
    await js(`(${tagSection}).querySelector('.sidebar__sortRow .btn--dir').click()`);
    await wait(100);
    const byNameAsc = await tagRows();
    assert(isSorted(byNameAsc, 1) && byNameAsc.length === byCount.length, JSON.stringify(byNameAsc));
    // 名前順でも件数はそのまま出る
    assert(byNameAsc.every((r) => byCount.some((c) => c.name === r.name && c.count === r.count)));
    console.log('PASS UI-12: the tag list switches between count and name order, ascending or descending');
    // 設定の「統計・書き出し」: 集計・タグを外す操作と戻す操作・ランキング外の表示・動画のプレビュー
    await js(`document.querySelector('.sidebar__brand button').click()`);
    await until(`!!document.querySelector('.settingsNav')`);
    await js(`Array.from(document.querySelectorAll('.settingsNav__item')).find(b => b.textContent === 'Statistics & export').click()`);
    await until(`!!document.querySelector('.stats__cards')`);
    const totalShown = await js(`Number(document.querySelector('.stats__value').textContent.replace(/[^0-9]/g, ''))`);
    assert(totalShown > 0, `total ${totalShown}`);
    // 見本は半分の作品が詳細を取っていない: 揃い具合を出し、「残りを取得」で裏の取得を始める
    const coverage = await js(`document.querySelector('.stats__coverage .banner')?.textContent ?? ''`);
    assert(/Tags fetched for [\d,]+ \/ [\d,]+ items/.test(coverage), coverage);
    await js(`Array.from(document.querySelectorAll('.stats__coverage button')).find(b => b.textContent === 'Fetch remaining').click()`);
    await until(`document.querySelector('.stats__coverage').textContent.includes('Fetching in the background')`);
    const tagList = `Array.from(document.querySelectorAll('.stats__listTitle')).find(e => e.textContent === 'Tags (merged)').parentElement`;
    const tagNames = () => js(`Array.from((${tagList}).querySelectorAll('.stats__name')).map(e => e.textContent)`);
    const before = await tagNames();
    const firstTag = before[0];
    await js(`(${tagList}).querySelector('li button').click()`);
    await until(`(${tagList}).querySelector('.stats__name')?.textContent !== ${JSON.stringify(firstTag)}`);
    // 外したタグは「除外したタグ」に出て、押すと戻る
    const restoreChip = `Array.from(document.querySelectorAll('.stats__restore .chip')).find(c => c.textContent.includes(${JSON.stringify(firstTag)}))`;
    await until(`!!(${restoreChip})`);
    await js(`(${restoreChip}).click()`);
    await until(`(${tagList}).querySelector('.stats__name')?.textContent === ${JSON.stringify(firstTag)} && !document.querySelector('.stats__restore')`);
    // 2 つ外して「すべて戻す」
    await js(`(${tagList}).querySelector('li button').click()`);
    await until(`(${tagList}).querySelector('.stats__name')?.textContent !== ${JSON.stringify(firstTag)}`);
    await js(`(${tagList}).querySelector('li button').click()`);
    await until(`document.querySelectorAll('.stats__restore .chip').length === 2`);
    await js(`Array.from(document.querySelectorAll('.stats__restore .link')).find(b => b.textContent === 'Restore all').click()`);
    await until(`!document.querySelector('.stats__restore')`);
    assert.deepEqual(await tagNames(), before);
    // ランキング外の表示（見本のタグは 4 種なので切り替えは出ない。出ないことだけ見る）
    const allTags = await js(`document.querySelectorAll('.stats__tags .check').length`);
    assert.equal(allTags, before.length > 20 ? 1 : 0);
    // 動画のページ: プレビューに何か描かれている（背景一色ではない）。再生すると時刻が進む
    await js(`Array.from(document.querySelectorAll('.stats__pages button')).find(b => b.textContent === 'Video / GIF').click()`);
    await until(`!!document.querySelector('.stats__preview')`);
    await wait(200);
    const painted = await js(`(() => { const c = document.querySelector('.stats__preview'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const seen = new Set(); for (let i = 0; i < d.length; i += 4 * 97) seen.add(d[i] + ',' + d[i + 1] + ',' + d[i + 2]); return seen.size; })()`);
    assert(painted > 3, `preview colors ${painted}`);
    // 未取得の作品があれば、動画のページでも知らせる
    assert(await js(`Array.from(document.querySelectorAll('.stats .banner')).some(b => b.textContent.includes('recent months will appear lower'))`));
    // 縦長の大きさを選ぶと、プレビューも縦長になる。順位は範囲を指定できる（不正な範囲では書き出せない）
    const setSelect = (label, value) => js(`(() => { const e = document.querySelector('.stats select[aria-label=${JSON.stringify(label)}]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await setSelect('Size', 'v1920');
    await until(`(() => { const c = document.querySelector('.stats__preview'); return c.height > c.width; })()`);
    // 順位の上限は対象の数: 対象の数より多い「上位 N 位まで」は出さず、「すべて（N 位まで）」を出す
    const rankOptions = await js(`Array.from(document.querySelector('.stats select[aria-label="Ranks"]').options).map(o => [o.value, o.textContent])`);
    const allOption = rankOptions.find(([v]) => v === 'all');
    const total = Number(/All \(([\d,]+)\)/.exec(allOption[1])[1].replace(/,/g, ''));
    assert(total > 0 && rankOptions.every(([v]) => v === 'all' || v === 'custom' || Number(v) < total || Number(v) === 10), JSON.stringify(rankOptions));
    // 順位の選択肢は数字だけ
    assert(rankOptions.filter(([v]) => /^\d+$/.test(v)).every(([v, label]) => label === v), JSON.stringify(rankOptions));
    // 「すべて」を選んだら、そのまま「すべて」になり、範囲のエラーも出ない（書き出しを止めない）
    await setSelect('Ranks', 'all');
    await until(`document.querySelector('.stats select[aria-label="Ranks"]').value === 'all'`);
    assert(!(await js(`!!document.querySelector('.stats .stats__error')`)), '「すべて」で範囲のエラーを出さない');
    await setSelect('Ranks', 'custom');
    await until(`!!document.querySelector('.stats input[aria-label="From rank"]')`);
    const setNumber = (label, value) => js(`(() => { const e = document.querySelector('.stats input[aria-label=${JSON.stringify(label)}]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${JSON.stringify(String(value))}); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await setNumber('From rank', 3);
    await setNumber('To rank', 2);
    await until(`!!document.querySelector('.stats .stats__error')`);
    await setNumber('To rank', total + 1); // 対象の数を超える範囲は断る
    await until(`!!document.querySelector('.stats .stats__error')`);
    await setNumber('To rank', Math.min(4, total));
    await until(`!document.querySelector('.stats .stats__error')`);
    // 大きさを指定: 奇数は断る
    await setSelect('Size', 'custom');
    await setNumber('Width', 1081);
    await until(`!!document.querySelector('.stats .stats__error')`);
    await setNumber('Width', 1080);
    await until(`!document.querySelector('.stats .stats__error')`);
    await setSelect('Size', 'h720');
    await setSelect('Ranks', '10');
    // 順位の表示・段組み（自動は列の数を添える）
    await js(`Array.from(document.querySelectorAll('.stats label.check')).find(l => l.textContent === 'Show ranks').querySelector('input').click()`);
    assert(/Auto \(\d+ columns\)/.test(await js(`document.querySelector('.stats select[aria-label="Columns"]').options[0].textContent`)));
    await setSelect('Columns', '2');
    await until(`document.querySelector('.stats select[aria-label="Columns"]').value === '2'`);
    await setSelect('Columns', 'auto');
    await js(`Array.from(document.querySelectorAll('.stats button')).find(b => b.textContent === 'Play').click()`);
    await until(`Number(document.querySelector('.stats__seek').value) > 0`);
    await js(`Array.from(document.querySelectorAll('.stats button')).find(b => b.textContent === 'Pause').click()`);
    assert(await js(`Array.from(document.querySelectorAll('.stats button')).find(b => b.textContent === 'Export…').disabled`), 'ffmpeg が無ければ書き出しは押せない');
    assert(await js(`Array.from(document.querySelectorAll('.stats .link')).some(b => b.textContent === 'Open tool settings')`));
    console.log('PASS UI-13: the statistics page summarizes purchases, lets tags be left out and restored, and previews the chart');

    // 名寄せ辞典: 一覧・検索・グループを作ってタグを寄せる・外す・名前を変える・消す・既定に戻す。集計にも効く
    await js(`Array.from(document.querySelectorAll('.stats__pages button')).find(b => b.textContent === 'Tag dictionary').click()`);
    await until(`document.querySelectorAll('.stats__group').length > 30`);
    const setInput = (selector, value) => js(`(() => { const e = ${selector}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await setInput(`document.querySelector('.stats__dictionary .stats__find')`, 'NTR');
    await until(`document.querySelectorAll('.stats__group').length === 1`);
    await setInput(`document.querySelector('.stats__dictionary .stats__find')`, '');
    // 寄せる候補: 見本の DMM「けもの娘」と DLsite「けもの/獣化」。寄せると 1 つのグループになる
    const suggestion = `Array.from(document.querySelectorAll('.stats__suggestList li')).find(li => li.textContent.includes('けもの娘'))`;
    await until(`!!(${suggestion})`);
    await js(`Array.from((${suggestion}).querySelectorAll('button')).find(b => b.textContent === 'Merge').click()`);
    await until(`!(${suggestion}) && Array.from(document.querySelectorAll('.stats__group')).some(g => g.dataset.group === 'けもの娘' || g.dataset.group === 'けもの/獣化')`);
    // 見本のタグ ASMR と 癒し を 1 つにまとめる
    await setInput(`document.querySelectorAll('.stats__dictionary form .stats__find')[0]`, 'ASMR');
    await js(`Array.from(document.querySelectorAll('.stats__dictionary button')).find(b => b.textContent === 'Create group').click()`);
    const group = `Array.from(document.querySelectorAll('.stats__group')).find(g => g.dataset.group === 'ASMR')`;
    await until(`!!(${group})`);
    assert(await js(`(${group}).textContent.includes('Added by you')`));
    await setInput(`(${group}).querySelector('.stats__addMember input')`, '癒し');
    await js(`(${group}).querySelector('.stats__addMember button').click()`);
    await until(`(${group}).querySelectorAll('.chip__remove').length === 1`);
    // 代表名のタグを別のグループに寄せようとすると断る
    await setInput(`(${group}).querySelector('.stats__addMember input')`, '寝取り・寝取られ（NTR）');
    await js(`(${group}).querySelector('.stats__addMember button').click()`);
    await until(`!!document.querySelector('.stats__dictionary .banner--error')`);
    // 集計に効く（癒し が ASMR に寄る）
    await js(`Array.from(document.querySelectorAll('.stats__pages button')).find(b => b.textContent === 'Summary').click()`);
    await until(`!!(${tagList})`);
    const merged = await tagNames();
    assert(merged.includes('ASMR') && !merged.includes('癒し'), JSON.stringify(merged));
    // 利用時間: 同じ期間・サイトの絞り込みで集計する。見本には記録が無いので、記録の付き方を案内する
    await js(`Array.from(document.querySelectorAll('.stats__pages button')).find(b => b.textContent === 'Time spent').click()`);
    await until(`document.querySelector('.stats').textContent.includes('No time was recorded in this period') && !!document.querySelector('.stats__month')`);
    console.log('PASS UI-27: the stats screen has a Time spent tab that uses the same period and site filters');
    // 外す → 名前を変える → 消す → 既定に戻す
    await js(`Array.from(document.querySelectorAll('.stats__pages button')).find(b => b.textContent === 'Tag dictionary').click()`);
    await until(`!!(${group})`);
    await js(`(${group}).querySelector('.chip__remove').click()`);
    await until(`(${group}).querySelectorAll('.chip__remove').length === 0`);
    await js(`Array.from((${group}).querySelectorAll('button')).find(b => b.textContent === 'Rename').click()`);
    await setInput(`(${group}).querySelector('form.stats__groupHead input')`, 'ASMR・音声');
    await js(`Array.from((${group}).querySelectorAll('form.stats__groupHead button')).find(b => b.textContent === 'Change').click()`);
    const renamed = `Array.from(document.querySelectorAll('.stats__group')).find(g => g.dataset.group === 'ASMR・音声')`;
    await until(`!!(${renamed})`);
    assert(await js(`Array.from((${renamed}).querySelectorAll('.chip')).some(c => c.textContent.startsWith('ASMR'))`), '元の名前は別名として残る');
    await js(`Array.from((${renamed}).querySelectorAll('button')).find(b => b.textContent === 'Delete group').click()`);
    await js(`Array.from((${renamed}).querySelectorAll('button')).find(b => b.textContent === 'Delete').click()`);
    await until(`!(${renamed})`);
    await js(`Array.from(document.querySelectorAll('.stats__dictionary button')).find(b => b.textContent === 'Reset to the default dictionary…').click()`);
    await js(`Array.from(document.querySelectorAll('.stats__dictionary button')).find(b => b.textContent === 'Reset to default').click()`);
    await until(`document.querySelector('.stats__dictionary').textContent.includes('(default dictionary)')`);
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(`!document.querySelector('.modal')`);
    console.log('PASS UI-14: the tag dictionary can be searched, edited and reset, and edits change the counts');
    await js(`document.querySelector('.sidebar__brand button').focus(); document.querySelector('.sidebar__brand button').click()`);
    await until(`!!document.querySelector('.modal')`);
    await wait(150);
    assert(await js(`document.querySelector('.modal').contains(document.activeElement)`));
    for (let i = 0; i < 30; i++) await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key:'Tab', bubbles:true, cancelable:true }))`);
    assert(await js(`document.querySelector('.modal').contains(document.activeElement)`));
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true, cancelable:true }))`);
    await until(`!document.querySelector('.modal')`);
    assert(await js(`document.querySelector('.sidebar__brand').contains(document.activeElement)`));
    console.log('PASS UI-03: modal focus, Tab containment, Escape and focus return');
    await js(`document.querySelector('.sidebar__brand button').click()`);
    await until(`!!document.querySelector('.settingsNav')`);
    await js(`Array.from(document.querySelectorAll('.settingsNav__item')).find(b => b.textContent === 'Download').click()`);
    const concurrency = `Array.from(document.querySelectorAll('.settings select')).find(e => Array.from(e.options).map(o=>o.value).join(',') === '1,2,3,4,6,8')`;
    await until(`!!(${concurrency})`);
    await js(`(() => { const e = ${concurrency}; e.value = '4'; e.dispatchEvent(new Event('change', {bubbles:true})); })()`);
    await until(`(${concurrency}).value === '4'`);
    // 分割した各セクションが、それぞれの中身を出すこと（親が持つ設定・保存はそのまま）
    const openSection = async (label, marker) => {
      await js(`Array.from(document.querySelectorAll('.settingsNav__item')).find(b => (b.firstChild?.textContent ?? b.textContent) === ${JSON.stringify(label)}).click()`);
      await until(marker);
    };
    await openSection('Accounts', `document.querySelectorAll('.settings .account').length >= 2`);
    await openSection('Games', `document.querySelectorAll('.settings .check input[type=checkbox]').length >= 2`);
    await openSection('Images & CG', `!!Array.from(document.querySelectorAll('.settings select')).find(e => Array.from(e.options).map(o=>o.value).join(',') === 'scroll,page')`);
    await openSection('ASMR & voice', `!!Array.from(document.querySelectorAll('.settings select')).find(e => Array.from(e.options).map(o=>o.value).join(',') === 'flat,voice,whisper,soft')`);
    await openSection('General', `!!Array.from(document.querySelectorAll('.settings select')).find(e => Array.from(e.options).map(o=>o.value).includes('ja'))`);
    // すべての作品のタグ情報を取り直す: 確かめてから始め、件数を出す
    const generalButton = (label) => `Array.from(document.querySelectorAll('.settings button')).find(b => b.textContent === ${JSON.stringify(label)})`;
    await js(`(${generalButton('Re-fetch tag information for all works…')}).click()`);
    await until(`!!(${generalButton('Re-fetch')})`);
    await js(`(${generalButton('Re-fetch')}).click()`);
    await until(`/Re-fetching [\\d,]+ works/.test(document.querySelector('.settings [role=status]')?.textContent ?? '')`);
    await js(`Array.from(document.querySelectorAll('.settingsNav__item')).find(b => b.firstChild?.textContent === 'Tools').click()`);
    // 7-Zip・ffmpeg・NeeView・innounp
    await until(`document.querySelectorAll('.tool').length === 4`);
    await js(`Array.from(document.querySelectorAll('.settingsNav__item')).find(b => b.textContent === 'About').click()`);
    await until(`document.querySelector('.settings')?.textContent.includes('C:/fixture')`);
    // 新しい版の確認（押したときだけ）。新しい版があればリリースのページを開ける
    const aboutButton = (label) => `Array.from(document.querySelectorAll('.settings button')).find(b => b.textContent === ${JSON.stringify(label)})`;
    await js(`(${aboutButton('Check for updates')}).click()`);
    await until(`document.querySelector('.settings').textContent.includes('Version 0.4.0 is available')`);
    assert(await js(`!!(${aboutButton('Open the release page')})`));
    // ユーザーデータを削除して終了: 消すもの・残すもの（ダウンロードの保存先）を見せ、確かめるまで押せない
    await js(`(${aboutButton('Delete user data and quit…')}).click()`);
    await until(`!!document.querySelector('.removeData')`);
    await until(`document.querySelector('.removeData').textContent.includes('Simaeru')`);
    assert(await js(`(${aboutButton('Delete user data and quit')}).disabled`), '確かめるまで押せない');
    await js(`document.querySelector('.removeData input[type=checkbox]').click()`);
    await until(`!(${aboutButton('Delete user data and quit')}).disabled`);
    await js(`(${aboutButton('Delete user data and quit')}).click()`);
    await until(`window.__deletedUserData === true`);
    console.log('PASS UI-15: About checks for a new version on request and deletes user data only after confirmation');
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true }))`);
    await until(`!document.querySelector('.modal')`);
    // 同期履歴が長くても、枠は画面に収まり（× に手が届く）、中身だけが送れる。Esc でも閉じる
    await js(`window.__review.history = Array.from({ length: 60 }, (_, i) => ({ runId: 'r' + i, status: 'done', startedAt: Date.now() - i * 3600000, finishedAt: null, floors: ['dmm:dlsoft', 'dmm:doujin', 'dmm:book', 'dmm:video', 'dlsite:library'].map((floorKey) => ({ floorKey, fetched: 100, added: 0, error: null })) }))`);
    await js(`Array.from(document.querySelectorAll('button.link')).find(b => b.textContent === 'Sync history').click()`);
    await until(`document.querySelectorAll('.syncHistory__entry').length === 60`);
    const historyBox = await js(`(() => { const p = document.querySelector('.modal__panel').getBoundingClientRect(); const x = document.querySelector('.modal__head .detail__close').getBoundingClientRect(); const s = document.querySelector('.modal__scroll'); return { top: p.top, bottom: p.bottom, closeTop: x.top, vh: innerHeight, scrolls: s.scrollHeight > s.clientHeight }; })()`);
    assert(historyBox.top >= 0 && historyBox.bottom <= historyBox.vh && historyBox.closeTop >= 0, JSON.stringify(historyBox));
    assert(historyBox.scrolls, '中身は枠の中で送る');
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true }))`);
    await until(`!document.querySelector('.modal')`);
    await js(`window.__review.history = []`);
    console.log('PASS UI-16: a long sync history stays within the window, scrolls inside, and closes with Escape');
    // 並べ替えのシャッフル: 向きのボタンは「もう一度」になり、押すと並びが変わる。元の並べ替えに戻せる
    const sortSelect = `document.querySelector('.toolbar select[aria-label="Sort by"]')`;
    const cardTitles = `Array.from(document.querySelectorAll('.card__title')).map(e => e.textContent).join('|')`;
    const setSort = (value) => js(`(() => { const e = ${sortSelect}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, '${value}'); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const purchasedOrder = await js(cardTitles);
    await setSort('shuffle');
    await until(`${cardTitles} !== ${JSON.stringify(purchasedOrder)}`);
    assert(await js(`document.querySelector('.toolbar .btn--dir').textContent.includes('Again')`));
    const firstShuffle = await js(cardTitles);
    await js(`document.querySelector('.toolbar .btn--dir').click()`);
    await until(`${cardTitles} !== ${JSON.stringify(firstShuffle)}`);
    await setSort('purchased');
    await until(`${cardTitles} === ${JSON.stringify(purchasedOrder)}`);
    assert(!(await js(`document.querySelector('.toolbar .btn--dir').textContent.includes('Again')`)));
    console.log('PASS UI-17: shuffle sorts at random, reshuffles on demand, and the previous order comes back');
    // タグを出す表示: グリッドとリストの両方で、タグ・ブランド・出演者のチップが出る。押すと絞り込み、カードは開かない
    const tagsToggle = `Array.from(document.querySelectorAll('.toolbar button')).find(b => b.title.startsWith('Show tags'))`;
    const shownCount = `document.querySelector('.toolbar__count').textContent`;
    const allCount = await js(shownCount);
    await js(`(${tagsToggle}).click()`);
    await until(`!!document.querySelector('.library--grid.library--tags .card__people .cardtag--maker') && !!document.querySelector('.cardtag--cast')`);
    // タグは切らずにすべて出す（行の高さをチップの段の数から決める）。チップがカードの外へはみ出さない
    const clippedChips = `(() => { let n = 0; for (const card of document.querySelectorAll('.card')) { const cr = card.getBoundingClientRect(); for (const c of card.querySelectorAll('.cardtag')) { const r = c.getBoundingClientRect(); if (r.bottom > cr.bottom + 0.5 || r.right > cr.right + 0.5) n++; } } return n; })()`;
    assert.equal(await js(clippedChips), 0);
    // 旧作・セールのような、作品の属性でないタグはカードに出さない（見本では一部の作品に付いている）
    assert(await js(`document.querySelectorAll('.card__tags .cardtag').length > 0 && !Array.from(document.querySelectorAll('.cardtag')).some(c => ['Old release', '旧作', '30%OFF'].includes(c.textContent))`));
    // PCゲームは声優を出さない（見本では PCゲームにも声優が入っている）
    assert(await js(`(() => { const games = Array.from(document.querySelectorAll('.card')).filter(c => c.querySelector('.card__title').textContent.startsWith('PCゲーム')); return games.length > 0 && games.every(c => !c.querySelector('.cardtag--cast')); })()`));
    await js(`document.querySelector('.cardtag--cast').click()`);
    await until(`${shownCount} !== ${JSON.stringify(allCount)} && !!document.querySelector('.cardtag--cast.cardtag--active')`);
    assert.equal(await js(`!!document.querySelector('.detail')`), false);
    await js(`document.querySelector('.cardtag--active').click()`);
    await until(`${shownCount} === ${JSON.stringify(allCount)}`);
    await js(`Array.from(document.querySelectorAll('.toolbar button')).find(b => b.textContent === 'List').click()`);
    await until(`!!document.querySelector('.library--list.library--tags .card__tags--line')`);
    assert.equal(await js(clippedChips), 0);
    await js(`(${tagsToggle}).click()`);
    await until(`!document.querySelector('.library--tags') && !document.querySelector('.cardtag')`);
    await js(`Array.from(document.querySelectorAll('.toolbar button')).find(b => b.textContent === 'Grid').click()`);
    await until(`!!document.querySelector('.library--grid')`);
    const columns = `new Set(Array.from(document.querySelectorAll('.card')).map(c => c.style.left)).size`;
    const sizeSelect = `document.querySelector('.toolbar select[aria-label="Card size"]')`;
    const setSize = (v) => js(`(() => { const e = ${sizeSelect}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, '${v}'); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const mediumCols = await js(columns);
    await setSize('large');
    await until(`${columns} < ${mediumCols}`);
    await setSize('small');
    await until(`${columns} > ${mediumCols}`);
    await setSize('medium');
    await until(`${columns} === ${mediumCols}`);
    await js(`Array.from(document.querySelectorAll('.toolbar button')).find(b => b.textContent === 'List').click()`);
    await until(`(${sizeSelect}).disabled`);
    await js(`Array.from(document.querySelectorAll('.toolbar button')).find(b => b.textContent === 'Grid').click()`);
    await until(`!(${sizeSelect}).disabled`);
    console.log('PASS UI-18: tag cards show tags, brand and cast in grid and list, and their chips filter without opening the card');
    // 索引: タグ・ブランド・声優・作者をタブで並べ、作品数つきで出す。押すとそれで絞り込んで閉じる。Esc でも閉じる
    await js(`Array.from(document.querySelectorAll('.toolbar button')).find(b => b.title.startsWith('Browse tags')).click()`);
    await until(`document.querySelectorAll('.index__item').length > 0`);
    const indexTabs = await js(`Array.from(document.querySelectorAll('.index__tab')).map(b => b.firstChild.textContent)`);
    assert.deepEqual(indexTabs.slice(0, 3), ['Tags', 'Brands / circles', 'Voice actors / cast'], indexTabs);
    await js(`Array.from(document.querySelectorAll('.index__tab')).find(b => b.textContent.startsWith('Voice actors')).click()`);
    await until(`document.querySelector('.index__search').placeholder.includes('Voice actors')`);
    // 名前で探す・名前順
    await js(`(() => { const e = document.querySelector('.index__search'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '3'); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await until(`document.querySelectorAll('.index__item').length === 1`);
    const castName = await js(`document.querySelector('.index__item .index__name').textContent`);
    await js(`document.querySelector('.index__item').click()`);
    await until(`!document.querySelector('.modal__panel--index') && ${shownCount} !== ${JSON.stringify(allCount)}`);
    assert(await js(`Array.from(document.querySelectorAll('.sidebar .chip--active')).some(c => c.textContent.includes(${JSON.stringify(castName)}))`));
    await js(`Array.from(document.querySelectorAll('.sidebar__heading')).find(h => h.textContent.startsWith('People')).querySelector('button').click()`);
    await until(`${shownCount} === ${JSON.stringify(allCount)}`);
    await js(`Array.from(document.querySelectorAll('.toolbar button')).find(b => b.title.startsWith('Browse tags')).click()`);
    await until(`!!document.querySelector('.modal__panel--index')`);
    await js(`document.querySelector('.modal__panel--index').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(`!document.querySelector('.modal__panel--index')`);
    console.log('PASS UI-19: the index lists tags, brands and people with counts, filters by the clicked one and closes');
    // テーマ: 設定の「全般」で選ぶと、その場で配色が変わり、次に開いたときも同じ。ダークに戻す
    await js(`document.querySelector('.sidebar__brand button').click()`);
    await until(`!!document.querySelector('.settingsNav')`);
    await openSection('General', `!!document.querySelector('select[aria-label="Theme"]')`);
    const setTheme = (v) => js(`(() => { const e = document.querySelector('select[aria-label="Theme"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, '${v}'); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const bg = `getComputedStyle(document.body).backgroundColor`;
    const darkBg = await js(bg);
    const seen = new Set([darkBg]);
    for (const theme of ['light', 'pastel', 'ivory']) {
      await setTheme(theme);
      await until(`document.documentElement.dataset.theme === '${theme}' && localStorage.getItem('app.theme') === '${theme}'`);
      seen.add(await js(bg));
    }
    assert.equal(seen.size, 4, 'テーマごとに地の色が違う');
    await setTheme('dark');
    await until(`document.documentElement.dataset.theme === 'dark'`);
    assert.equal(await js(bg), darkBg);
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(`!document.querySelector('.settingsNav')`);
    console.log('PASS UI-20: the theme switches between dark, light, pastel and ivory at once and is remembered');
    // サイドバー: ブランド・タグのリストの下の境目をドラッグすると高さが変わり、覚える。ダブルクリックで元に戻る
    const listHeights = `Array.from(document.querySelectorAll('.sidebar .makers')).map(e => e.clientHeight)`;
    const [makerH, tagH] = await js(listHeights);
    await js(`document.querySelectorAll('.sidebar__resizer')[0].scrollIntoView({ block: 'center' })`);
    const grip = JSON.parse(await js(`JSON.stringify(document.querySelectorAll('.sidebar__resizer')[0].getBoundingClientRect())`));
    const gx = Math.round(grip.left + grip.width / 2), gy = Math.round(grip.top + grip.height / 2);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: gx, y: gy });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: gx, y: gy, button: 'left', clickCount: 1 });
    for (let d = 10; d <= 60; d += 10) win.webContents.sendInputEvent({ type: 'mouseMove', x: gx, y: gy + d, modifiers: ['leftButtonDown'] });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: gx, y: gy + 60, button: 'left', clickCount: 1 });
    await until(`(${listHeights})[0] === ${makerH + 60}`);
    assert.equal((await js(listHeights))[1], tagH, 'ほかのリストは変わらない');
    assert.equal(await js(`localStorage.getItem('sidebar.makersHeight')`), String(makerH + 60));
    await js(`document.querySelectorAll('.sidebar__resizer')[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await until(`(${listHeights})[0] === ${makerH}`);
    console.log('PASS UI-21: the brand and tag lists in the sidebar can be resized by dragging their lower edge, and reset by double-clicking');
    // 画像ビューア: フォルダが複数あるとき、別のフォルダへ切り替えると、そのフォルダのはじめから。
    // 閉じて開き直すと、最後に見ていたフォルダとページに戻る（以前は切り替えるたびに、前のフォルダの番号のページから始まっていた）
    await js(`(() => {
      const api = window.api.content;
      window.__viewerApi = { index: api.index, getState: api.getState, setState: api.setState };
      window.__viewerState = null;
      api.getState = async () => window.__viewerState;
      api.setState = async (_id, state) => { window.__viewerState = state; };
      api.index = async (ref) => {
        const base = await window.__viewerApi.index(ref);
        const one = base.images[0];
        const images = ['A', 'B'].flatMap((dir) => Array.from({ length: 40 }, (_, i) => {
          const name = dir + '-' + String(i + 1).padStart(3, '0') + '.png';
          return { ...one, url: one.url + '?' + dir + i, relPath: dir + '/' + name, name };
        }));
        return { ...base, images };
      };
    })()`);
    const viewerTitle = `document.querySelector('.viewer')?.textContent ?? ''`;
    const openImages = async () => {
      await js(`document.querySelector('.card').click()`);
      await until(`Array.from(document.querySelectorAll('.detail__primary button')).some(b => b.textContent.includes('View images'))`);
      await js(`Array.from(document.querySelectorAll('.detail__primary button')).find(b => b.textContent.includes('View images')).click()`);
      await until(`!!document.querySelector('.viewer select')`);
    };
    const folderSelect = `document.querySelector('.viewer select')`;
    const pressKey = (key) => js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true }))`);
    await openImages();
    await until(`(${viewerTitle}).includes('A-001.png')`);
    await pressKey('End');
    await until(`(${viewerTitle}).includes('A-040.png')`);
    await until(`window.__viewerState?.imageIndex === 39`); // A の 40 ページ目を覚えてから切り替える
    await js(`(() => { const e = ${folderSelect}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, '1'); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await until(`(${viewerTitle}).includes('B-001.png')`);
    await wait(1200); // 前の値で上書きされないか、続きからの読み込みを待つ
    assert(await js(`(${viewerTitle}).includes('B-001.png')`), 'B はそのフォルダのはじめから');
    for (let i = 0; i < 4; i++) { await pressKey('ArrowRight'); await wait(250); }
    await until(`(${viewerTitle}).includes('B-005.png')`);
    await until(`window.__viewerState?.imageIndex === 4 && (window.__viewerState?.imageFolder ?? '').endsWith('B')`);
    await pressKey('Escape');
    await until(`!document.querySelector('.viewer')`);
    await openImages();
    await until(`(${viewerTitle}).includes('B-005.png')`);
    assert.equal(await js(`${folderSelect}.value`), '1', '最後に見ていたフォルダに戻る');
    await pressKey('Escape');
    await until(`!document.querySelector('.viewer')`);
    await js(`void Object.assign(window.api.content, window.__viewerApi)`);
    if (await js(`!!document.querySelector('.detail')`)) await js(`document.querySelector('.detail__close').click()`);
    console.log('PASS UI-22: switching image folders starts the folder from its first page, and reopening returns to the last folder and page');
    // 画像ビューア: 読み込みに何度失敗しても、ページを出しているあいだは読み直し続け、読めるようになったら出す
    // （以前は 4 回失敗すると「読み込めませんでした」のまま止まり、検査が終わっても出なかった）
    flaky.failures = 4;
    flaky.requests = 0;
    await js(`(() => {
      const api = window.api.content;
      window.__viewerApi = { index: api.index };
      api.index = async (ref) => ({ ...(await window.__viewerApi.index(ref)), images: [{ url: 'mylib://img/flaky.png', relPath: 'flaky.png', name: 'flaky.png', size: 1, container: 'C:/fixture', inArchive: false }] });
      // 内部ビューアの利用時間: 開いたら「見ている」を知らせ、閉じたら終わりを知らせる（UI-26）
      window.__usage = [];
      window.__usageApi = { ...window.api.usage };
      window.api.usage.beat = async (ref, kind) => { window.__usage.push(['beat', kind]); };
      window.api.usage.end = async (ref, kind, at) => { window.__usage.push(['end', kind, typeof at === 'number' && at <= Date.now()]); };
    })()`);
    await js(`document.querySelector('.card').click()`);
    await until(`Array.from(document.querySelectorAll('.detail__primary button')).some(b => b.textContent.includes('View images'))`);
    await js(`Array.from(document.querySelectorAll('.detail__primary button')).find(b => b.textContent.includes('View images')).click()`);
    await until(`!!document.querySelector('.stage__img')`);
    const shownImage = `(() => { const i = document.querySelector('.stage__img'); return !!i && i.complete && i.naturalWidth > 0; })()`;
    for (let i = 0; i < 100 && !(await js(shownImage)); i++) await wait(100);
    assert.equal(await js(`!!document.querySelector('.stage__status') && document.querySelector('.stage__status').textContent.includes('Could not load')`), false, '読み直しのあいだに「読み込めませんでした」を出さない');
    for (let i = 0; i < 150 && !(await js(shownImage)); i++) await wait(100);
    assert(await js(shownImage), `読めるようになったら出す（問い合わせ ${flaky.requests} 回）`);
    assert(flaky.requests >= 5);
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 0`);
    await until(`!document.querySelector('.viewer')`);
    await js(`void Object.assign(window.api.content, window.__viewerApi)`);
    if (await js(`!!document.querySelector('.detail')`)) await js(`document.querySelector('.detail__close').click()`);
    console.log('PASS UI-23: the image viewer keeps retrying a page that fails to load and shows it once it can be read');

    // フォルダが分かれている作品（総集編など）: 設定を入れると、端からさらにめくって隣のフォルダへ続く。切なら端で止まる
    const setViewerPrefs = (next) => js(`localStorage.setItem('viewer.prefs', JSON.stringify({ ...JSON.parse(localStorage.getItem('viewer.prefs') || '{}'), ...${JSON.stringify(next)} }))`);
    await js(`(() => {
      const image = (folder, n) => ({ url: 'mylib://img/' + folder + '-' + n + '.png', relPath: folder + '/' + n + '.png', name: folder + '-' + n + '.png', size: 1, container: 'C:/fixture', inArchive: false });
      window.__folderApi = { index: window.api.content.index, getState: window.api.content.getState };
      window.api.content.getState = async () => null;
      window.api.content.index = async (ref) => ({ ...(await window.__folderApi.index(ref)), images: [image('vol1', 1), image('vol1', 2), image('vol1', 3), image('vol2', 1), image('vol2', 2)] });
    })()`);
    const viewerFolder = `document.querySelector('.viewer__tools select')`;
    const at = () => js(`[Number(${viewerFolder}.value), document.querySelector('.viewer__title').textContent.match(/vol\\d-\\d/)?.[0]]`);
    const press = async (key) => { await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true })); 0`); await wait(120); };
    const openFolders = async () => {
      await js(`document.querySelector('.card').click()`);
      await until(`Array.from(document.querySelectorAll('.detail__primary button')).some(b => b.textContent.includes('View images'))`);
      await js(`Array.from(document.querySelectorAll('.detail__primary button')).find(b => b.textContent.includes('View images')).click()`);
      await until(`!!${viewerFolder}`);
      await wait(200);
    };
    const closeFolders = async () => {
      await press('Escape');
      await until(`!document.querySelector('.viewer')`);
      if (await js(`!!document.querySelector('.detail')`)) await js(`document.querySelector('.detail__close').click()`);
    };
    await openFolders();
    await press('End');
    await press('PageDown');
    assert.deepEqual(await at(), [0, 'vol1-3'], '既定（切）では最後のページで止まる');
    await closeFolders();
    await setViewerPrefs({ autoNextFolder: true });
    await openFolders();
    await press('PageUp');
    assert.deepEqual(await at(), [0, 'vol1-1'], '最初のフォルダの最初より前には戻らない');
    await press('End');
    await press('PageDown');
    assert.deepEqual(await at(), [1, 'vol2-1'], '次のフォルダの最初のページへ');
    await until(`document.querySelector('.stage__img:not(.stage__img--behind)')?.src.includes('vol2-1')`);
    await press('PageUp');
    assert.deepEqual(await at(), [0, 'vol1-3'], '戻ると前のフォルダの最後のページへ');
    await press('PageDown');
    await press('End');
    await press('PageDown');
    assert.deepEqual(await at(), [1, 'vol2-2'], '最後のフォルダの最後で止まる');
    // 見開き: 3 ページのフォルダは 1-2・3 の組。境目をまたいでも組がずれない
    await press('s');
    await press('Home');
    await press('PageUp');
    assert.deepEqual(await at(), [0, 'vol1-3'], '見開きで戻ると、最後の組の先頭へ');
    await press('PageUp');
    assert.deepEqual(await at(), [0, 'vol1-1']);
    await press('PageDown');
    await press('PageDown');
    assert.deepEqual(await at(), [1, 'vol2-1'], '見開きで次のフォルダへ');
    await press('s');
    await closeFolders();
    await setViewerPrefs({ autoNextFolder: false });
    await js(`void Object.assign(window.api.content, window.__folderApi)`);
    console.log('PASS UI-28: with the setting on, turning past the ends of a folder continues into the neighbouring folder');

    // 開いているあいだに zip が圧縮し直されたら、窓に戻ったときに確かめ、新しい一覧で開き直す
    await js(`(() => {
      const image = (rel, v) => ({ url: 'mylib://img/' + rel + '?v=' + v, relPath: rel, name: rel.split('/').pop(), size: 1, container: 'C:/fixture', inArchive: false });
      window.__repack = { on: window.api.on, index: window.api.content.index, verify: window.api.content.verify, getState: window.api.content.getState, subs: new Set(), verified: 0,
        images: [image('book-1.png', 'a'), image('book-2.png', 'a')], next: [image('vol1/new-1.png', 'b'), image('vol2/new-2.png', 'b')] };
      const on = window.api.on;
      window.api.on = new Proxy(on, { get: (target, key) => key === 'contentUpdated' ? (cb) => { window.__repack.subs.add(cb); return () => window.__repack.subs.delete(cb); } : target[key] });
      window.api.content.getState = async () => null;
      window.api.content.verify = async () => { window.__repack.verified++; };
      window.api.content.index = async (ref) => ({ ...(await window.__repack.index(ref)), productRef: ref, images: window.__repack.images });
      window.__repack.emit = () => { const ref = window.__repack.ref; for (const cb of [...window.__repack.subs]) cb({ productRef: ref }); };
      const files = window.api.files; window.__repack.files = files;
      window.api.files = async (id) => { window.__repack.ref = id; return files(id); };
    })()`);
    await js(`document.querySelector('.card').click()`);
    await until(`Array.from(document.querySelectorAll('.detail__primary button')).some(b => b.textContent.includes('View images'))`);
    await js(`Array.from(document.querySelectorAll('.detail__primary button')).find(b => b.textContent.includes('View images')).click()`);
    await until(`document.querySelector('.viewer__title')?.textContent.includes('book-1')`);
    await press('PageDown');
    await js(`window.__repack.emit()`);
    await wait(200);
    assert(await js(`document.querySelector('.viewer__title').textContent.includes('book-2')`), '中身が同じなら、読んでいるページのまま');
    const verified = await js(`window.__repack.verified`);
    await js(`window.dispatchEvent(new Event('focus')); 0`);
    await until(`window.__repack.verified > ${verified}`);
    await js(`window.__repack.images = window.__repack.next; window.__repack.emit()`);
    await until(`document.querySelector('.viewer__title')?.textContent.includes('new-1')`);
    assert.equal(await js(`document.querySelectorAll('.viewer__tools select')[0].options.length`), 2, '新しいフォルダ分けになる');
    await closeFolders();
    await js(`(() => { const r = window.__repack; window.api.on = r.on; window.api.files = r.files; Object.assign(window.api.content, { index: r.index, verify: r.verify, getState: r.getState }); })()`);
    console.log('PASS UI-29: when an archive is repacked while the viewer is open, the viewer reopens with the new contents');
    const usage = await js(`window.__usage`);
    assert.deepEqual(usage[0], ['beat', 'view'], `開いたら見ていると知らせる: ${JSON.stringify(usage)}`);
    assert.deepEqual(usage.at(-1), ['end', 'view', true], `閉じたら終わりを知らせる: ${JSON.stringify(usage)}`);
    await js(`void Object.assign(window.api.usage, window.__usageApi)`);
    console.log('PASS UI-26: the built-in image viewer reports viewing time while open and ends it when closed');
    // MCP: 設定の「MCP」タブ。ツールの一覧はいつも出る。オンにすると、接続先と鍵（伏せて出す・表示で見える）、AI のアプリごとの設定が出る
    await js(`document.querySelector('.sidebar__brand button').click()`);
    await until(`!!document.querySelector('.settingsNav')`);
    await openSection('MCP', `Array.from(document.querySelectorAll('.settings label')).some(l => l.textContent.includes('Enable the MCP server'))`);
    assert.equal(await js(`document.querySelectorAll('.mcpTools tbody tr').length`), 19);
    assert(await js(`Array.from(document.querySelectorAll('.mcpTools code')).some(c => c.textContent === 'download_works')`));
    assert.equal(await js(`!!document.querySelector('.settings select')`), false, '閉じるボタンの動作は「全般」だけに出す');
    await js(`Array.from(document.querySelectorAll('.settings label')).find(l => l.textContent.includes('Enable the MCP server')).querySelector('input').click()`);
    await until(`document.querySelector('.settings').textContent.includes('http://127.0.0.1:47615/mcp')`);
    const settingsText = `document.querySelector('.settings').textContent`;
    assert(!(await js(`${settingsText}.includes('sample-token-0123456789abcdef')`)), '鍵は伏せて出す');
    assert.equal(await js(`document.querySelectorAll('.mcpConfig__text').length`), 2);
    await js(`Array.from(document.querySelectorAll('.settings button')).find(b => b.textContent === 'Show').click()`);
    await until(`${settingsText}.includes('sample-token-0123456789abcdef')`);
    // Claude Code の .mcp.json はそのまま JSON として読める。Codex は config.toml の節
    const configs = await js(`Array.from(document.querySelectorAll('.mcpConfig__text')).map(e => e.textContent)`);
    assert.deepEqual(JSON.parse(configs[0]).mcpServers.simaeru, { type: 'http', url: 'http://127.0.0.1:47615/mcp', headers: { Authorization: 'Bearer sample-token-0123456789abcdef' } });
    assert.equal(configs[1], '[mcp_servers.simaeru]\nurl = "http://127.0.0.1:47615/mcp"\nhttp_headers = { "Authorization" = "Bearer sample-token-0123456789abcdef" }');
    await js(`Array.from(document.querySelectorAll('.settings label')).find(l => l.textContent.includes('Enable the MCP server')).querySelector('input').click()`);
    await until(`!${settingsText}.includes('http://127.0.0.1:47615/mcp')`);
    // 閉じるボタン（×）を押したとき（「全般」）: 既定は「毎回確認する」。選ぶと保存され、開き直しても残る
    const closeSelect = `document.querySelector('.settings select[aria-label="When the close button (×) is pressed"]')`;
    await openSection('General', `${closeSelect}?.value === 'ask'`);
    assert.deepEqual(await js(`Array.from(${closeSelect}.options).map(o => o.textContent)`), ['Ask every time', 'Keep running in the system tray', 'Quit the app']);
    // Windows の起動時に起動する: 既定はオフ。オンにするまで「タスクトレイで起動」は選べない（既定はオン）
    const startupBox = (label) => `Array.from(document.querySelectorAll('.settings label')).find(l => l.textContent.includes(${JSON.stringify(label)})).querySelector('input')`;
    assert.equal(await js(`${startupBox('Start when Windows starts')}.checked`), false);
    assert.equal(await js(`${startupBox('Start in the system tray')}.disabled`), true);
    await js(`${startupBox('Start when Windows starts')}.click()`);
    await until(`!${startupBox('Start in the system tray')}.disabled && ${startupBox('Start in the system tray')}.checked`);
    await until(`window.api.startup().then(s => s.openAtLogin && s.startInTray)`);
    await js(`void window.api.setStartup({ openAtLogin: false })`);
    await js(`(() => { const e = ${closeSelect}; e.value = 'tray'; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await until(`window.api.closeAction().then(v => v === 'tray')`);
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(`!document.querySelector('.settingsNav')`);
    await js(`document.querySelector('.sidebar__brand button').click()`);
    await until(`!!document.querySelector('.settingsNav')`);
    await openSection('General', `${closeSelect}?.value === 'tray'`);
    await js(`void window.api.setCloseAction('ask')`);
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(`!document.querySelector('.settingsNav')`);
    console.log('PASS UI-24: the MCP tab lists the tools and shows the URL, a hidden key and the .mcp.json / config.toml settings; the close button behavior is in General');

    // MCP サーバーの状態はステータスバーに出す。押すと起動・停止・再起動・設定を開く
    const mcpButton = `document.querySelector('.statusbar .mcpState')`;
    assert.equal(await js(`${mcpButton}.getAttribute('aria-label')`), 'MCP server: Stopped');
    await js(`${mcpButton}.click()`);
    await until(`!!document.querySelector('.mcpMenu')`);
    const mcpAction = (label) => js(`Array.from(document.querySelectorAll('.mcpMenu button')).find(b => b.textContent === ${JSON.stringify(label)}).click()`);
    assert.deepEqual(await js(`Array.from(document.querySelectorAll('.mcpMenu button')).map(b => b.textContent)`), ['Start', 'Open MCP settings']);
    await mcpAction('Start');
    await until(`${mcpButton}.getAttribute('aria-label') === 'MCP server: Running' && ${mcpButton}.classList.contains('mcpState--running') && !document.querySelector('.mcpMenu')`);
    // 設定の MCP タブでも同じ状態（どこから変えても揃う）
    await js(`${mcpButton}.click()`);
    await until(`!!document.querySelector('.mcpMenu')`);
    assert(await js(`document.querySelector('.mcpMenu').textContent.includes('http://127.0.0.1:47615/mcp')`));
    await mcpAction('Open MCP settings');
    await until(`document.querySelector('.settingsNav__item--active')?.textContent === 'MCP' && Array.from(document.querySelectorAll('.settings label')).find(l => l.textContent.includes('Enable the MCP server'))?.querySelector('input').checked`);
    // 設定で止めると、ステータスバーも止まる
    await js(`Array.from(document.querySelectorAll('.settings label')).find(l => l.textContent.includes('Enable the MCP server')).querySelector('input').click()`);
    await until(`${mcpButton}.getAttribute('aria-label') === 'MCP server: Stopped'`);
    // 終了・再起動は「全般」から（× でタスクトレイに常駐させていても終われるように）
    await openSection('General', `!!Array.from(document.querySelectorAll('.settings button')).find(b => b.textContent === 'Quit')`);
    await js(`(() => { window.__quits = []; window.__quit = window.api.quit; window.api.quit = async (restart) => { __quits.push(restart); return false; }; })()`);
    await js(`Array.from(document.querySelectorAll('.settings button')).find(b => b.textContent === 'Restart').click()`);
    await js(`Array.from(document.querySelectorAll('.settings button')).find(b => b.textContent === 'Quit').click()`);
    assert.deepEqual(await js(`window.__quits`), [true, false]);
    await js(`void (window.api.quit = window.__quit)`);
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(`!document.querySelector('.settingsNav')`);
    console.log('PASS UI-25: the status bar shows the MCP server state and starts, stops and opens its settings; General can restart and quit the app');
    await js(`document.querySelector('.sidebar__brand button').click()`);
    await until(`!!document.querySelector('.settingsNav')`);
    await js(`Array.from(document.querySelectorAll('.settingsNav__item')).find(b => b.textContent === 'Download').click()`);
    await until(`(${concurrency})?.value === '4'`);
    // セクションを往復しても、親が持つ値は変わらない
    await openSection('Accounts', `document.querySelectorAll('.settings .account').length >= 2`);
    await js(`Array.from(document.querySelectorAll('.settingsNav__item')).find(b => b.textContent === 'Download').click()`);
    await until(`(${concurrency})?.value === '4'`);
    // フォルダ構成: トークンを意味・例つきで並べ、押すとカーソルの位置に入り、例のパスが変わる。綴りの間違いは知らせる
    // （欄から離れると保存して並べ直しを聞くので、ここではフォーカスを動かさない）
    const tpl = `document.querySelector('#folder-template')`;
    await until(`document.querySelectorAll('.tokenList__item').length === 8`);
    assert(await js(`Array.from(document.querySelectorAll('.tokenList__item')).some(b => b.textContent.includes('{productId}') && b.textContent.includes('Product ID') && b.textContent.includes('RJ00000000'))`));
    await js(`(() => { const e = ${tpl}; e.focus(); e.setSelectionRange(e.value.length, e.value.length); })()`);
    await js(`Array.from(document.querySelectorAll('.tokenList__item')).find(b => b.querySelector('code').textContent === '{productId}').click()`);
    await until(`${tpl}.value.endsWith('{title}{productId}')`);
    await until(`(document.querySelector('.tokenList__example')?.textContent ?? '').includes('サンプル作品のタイトルRJ00000000\\\\RJ00000000.zip')`);
    await js(`(() => { const e = ${tpl}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '{site}/{titel}'); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await until(`(document.querySelector('.settings [role=alert]')?.textContent ?? '').includes('{titel} is not a valid token')`);
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true }))`);
    await until(`!document.querySelector('.modal')`);
    console.log('PASS settings: save and reopen, all split sections render and keep values');
    await js(`window.__review.mode='delay'`);
    await input('サンプル作品 1');
    await input('サンプル作品 2');
    await until(`window.__review.pending.length >= 2`);
    // 一覧は見えているぶんだけ描く。描き終わる（続けて読んでも変わらない）まで待ってから比べる
    const settledTitles = async () => {
      let last = null;
      for (let i = 0; i < 40; i++) {
        const now = JSON.stringify(await js(`Array.from(document.querySelectorAll('.card__title')).map(e=>e.textContent)`));
        if (now === last) return JSON.parse(now);
        last = now;
        await wait(100);
      }
      return JSON.parse(last);
    };
    await js(`window.__review.pending[1].release()`); await wait(150);
    const titles = await settledTitles();
    await js(`window.__review.pending[0].release()`); await wait(150);
    assert.deepEqual(await settledTitles(), titles);
    assert(titles.length > 0);
    console.log('PASS R11: reversed search responses do not replace the current result');
    // Compare the production layout at all requested scale factors and supported languages.
    win.setSize(1920, 1080);
    for (const lang of ['ja', 'en', 'zh']) {
      await win.loadFile(path.join(root, 'out/renderer/index.html'), { query: { lang } });
      await until(`document.querySelectorAll('.card').length > 0`);
      await js(`document.querySelector('.card').click()`);
      await until(`!!document.querySelector('.detail__primary button')`);
      assert(await js(`document.querySelector('.detail__primary button').getBoundingClientRect().bottom < innerHeight`));
      await js(`document.querySelector('.detail__primary button').click()`);
      await until(`!!document.querySelector('.player__bar')`);
      for (const factor of [1, 1.25, 1.5, 2]) {
        win.webContents.setZoomFactor(factor);
        await wait(150);
        const overflow = await js(`Array.from(document.querySelectorAll('.player__bar button,.player__bar select,.player__bar input')).filter(e=>{const r=e.getBoundingClientRect();return r.left < -1 || r.right > innerWidth+1 || r.bottom > innerHeight+1;}).map(e=>e.textContent||e.className)`);
        assert.deepEqual(overflow, [], `${lang} ${factor}: controls must fit`);
      }
      console.log(`PASS UI-04/05: ${lang}, scale 100/125/150/200%, primary action and all player controls visible`);
      win.webContents.setZoomFactor(1);
    }
    console.log('UI review regressions passed');
    win.destroy(); app.exit(0);
  } catch (error) { console.error(error); win.destroy(); app.exit(1); }
});
