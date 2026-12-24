// Disposable SQLite database: no user library or real file moves.
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const root = path.resolve(__dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mylibrary-repository-'));
app.setPath('userData', work);
app.whenReady().then(async () => {
  let close;
  try {
    const outfile = path.join(root, 'out/test/repository-contract.cjs');
    buildSync({ stdin: { contents: "export * from './src/main/db/database'; export { Repo } from './src/main/db/repo'; export { MIGRATIONS } from './src/main/db/schema';", resolveDir: root, loader: 'ts' }, outfile,
      bundle: true, platform: 'node', format: 'cjs', external: ['better-sqlite3'], alias: { '@shared': path.join(root, 'src/shared') }, logLevel: 'error' });
    const { openDatabase, closeDatabase, Repo, MIGRATIONS } = require(outfile);
    close = closeDatabase;
    const { db } = openDatabase(work);
    const repo = new Repo(db);
    for (const [id, site, title, maker, date, tags] of [
      ['a', 'dmm', 'Alpha One', 'Maker A', '2026-01-01', ['tag1', 'tag2']],
      ['b', 'dlsite', 'Alpha Two', 'Maker B', '2026-02-01', ['tag1']],
      ['c', 'dmm', 'Gamma', 'Maker A', null, []]
    ]) repo.upsertProduct({ siteId: site, floorId: 'doujin', productId: id, title, maker, purchasedAt: date, tags,
      description: `description-${id}`, creators: [{ role: 'author', name: `creator-${id}`, id: null }] });
    const ids = Object.fromEntries(repo.queryLibrary({}).items.map(p => [p.productId, p.id]));
    const keys = q => repo.queryLibrary(q).items.map(p => p.productId);
    assert.deepEqual(keys({ search: 'Alpha', sortKey: 'title', sortDir: 'asc' }), ['a', 'b']);
    assert.deepEqual(keys({ search: 'description-c', searchFields: ['description'] }), ['c']);
    assert.deepEqual(keys({ floors: ['dmm:doujin'], makers: ['Maker A'], tags: ['tag1', 'tag2'], creators: ['creator-a'] }), ['a']);
    assert.deepEqual(keys({ siteIds: ['dlsite'] }), ['b']);
    assert.deepEqual(keys({ sortKey: 'purchased', sortDir: 'asc' }), ['a', 'b', 'c']);
    assert.deepEqual(keys({ sortKey: 'purchased', sortDir: 'desc' }), ['b', 'a', 'c']);
    const page = repo.queryLibrary({ search: 'Alpha', sortKey: 'title', sortDir: 'asc', limit: 1, offset: 1 });
    assert.equal(page.total, 2); assert.equal(page.items[0].productId, 'b');
    assert.deepEqual(repo.queryLibraryIds({ search: 'Alpha', sortKey: 'title', sortDir: 'asc', limit: 1, offset: 1 }), [ids.a, ids.b]);
    const invalid = repo.queryLibrary({ search: '[', useRegex: true });
    assert.equal(invalid.total, 0); assert(invalid.regexError);
    repo.setFavorite(ids.b, true);
    assert.deepEqual(keys({ favoriteOnly: true }), ['b']);
    assert.equal(repo.getProduct(ids.a).creators[0].name, 'creator-a');
    // 索引: 人を役割ごとに数える。区分で狭められる
    assert.deepEqual(repo.creatorCounts(), ['a', 'b', 'c'].map(k => ({ role: 'author', name: `creator-${k}`, count: 1 })));
    assert.deepEqual(repo.creatorCounts({ categories: ['video'] }), []);
    console.log('PASS query: FTS, fields, combined filters, null ordering, pagination, all IDs and invalid regex');

    const from = 'C:\\fixture\\original', to = 'C:\\fixture\\moved';
    repo.addLocalFile({ productRef: ids.a, path: from, sizeBytes: 100, kind: 'folder', source: 'import' });
    repo.addLocalFile({ productRef: ids.a, path: 'C:\\fixture\\derived', sizeBytes: 20, kind: 'folder', source: 'extract', derivedFrom: from });
    assert.deepEqual(keys({ localState: 'have' }), ['a']);
    const signature = repo.localFileSignature(ids.a);
    repo.updateLocalFileSize(from, 101);
    assert.notEqual(repo.localFileSignature(ids.a), signature);
    repo.setContentCache(ids.a, 'signature', '{}', '{}');
    assert.equal(repo.getContentCache(ids.a).signature, 'signature');
    assert.equal(await repo.markMissingFilesAsync(async () => false), 2);
    assert.deepEqual(repo.allLocalPaths(), []);
    assert.deepEqual(keys({ localState: 'have' }), []);
    assert.equal(repo.markMissingFiles(() => true), 2);
    repo.upsertInstallation({ productRef: ids.a, kind: 'folder', installPath: from, executablePath: from + '\\run.exe', state: 'installed' });
    db.exec("CREATE TRIGGER fail_relocation BEFORE UPDATE ON installations BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
    assert.throws(() => repo.relocatePath(from, to), /fixture failure/);
    assert(repo.allLocalPaths().includes(from));
    assert.equal(repo.extractedFrom(from).path, 'C:\\fixture\\derived');
    assert.equal(repo.getProduct(ids.a).installation.executablePath, from + '\\run.exe');
    db.exec('DROP TRIGGER fail_relocation');
    repo.relocatePath(from, to);
    assert(!repo.allLocalPaths().includes(from)); assert(repo.allLocalPaths().includes(to));
    assert.equal(repo.extractedFrom(to).path, 'C:\\fixture\\derived');
    assert.equal(repo.getProduct(ids.a).installation.executablePath, to + '\\run.exe');
    repo.deleteContentCache(ids.a); assert.equal(repo.getContentCache(ids.a), null);
    console.log('PASS local files: signatures, cache, missing/restored state, atomic relocation rollback and references');
    // ♡「使った」とプレイリスト
    repo.setUsed(ids.a, true, 1700000000000);
    assert.equal(repo.getProduct(ids.a).viewedAt, 1700000000000);
    // 閲覧の印は設定で切れる。既定はオン
    assert.equal(repo.autoUsed(), true);
    repo.markViewed(ids.c);
    assert.notEqual(repo.getProduct(ids.c).viewedAt, null);
    repo.setUsed(ids.c, false);
    repo.setAutoUsed(false);
    repo.markViewed(ids.c);
    assert.equal(repo.getProduct(ids.c).viewedAt, null); // オフなら閲覧では付かない
    repo.setUsed(ids.c, true); // 手で押すぶんは、設定に関係なく付く
    assert.notEqual(repo.getProduct(ids.c).viewedAt, null);
    repo.setUsed(ids.c, false);
    repo.setAutoUsed(true);
    assert.equal(repo.usedCount(), 1);
    assert.deepEqual(keys({ usedOnly: true }), ['a']); // サイドバーの「使った」
    repo.setUsed(ids.a, false);
    assert.equal(repo.getProduct(ids.a).viewedAt, null);
    assert.equal(repo.usedCount(), 0);
    assert.deepEqual(keys({ usedOnly: true }), []);
    const list = repo.createPlaylist('あとで');
    assert.equal(repo.createPlaylist('あとで').id, list.id); // 同じ名前は作り直さない
    assert.equal(repo.addToPlaylist(list.id, [ids.b, ids.a]), 2);
    assert.equal(repo.addToPlaylist(list.id, [ids.a]), 0); // 二重には入らない
    assert.equal(repo.getPlaylist(list.id).count, 2);
    assert.deepEqual(keys({ playlistId: list.id, sortKey: 'playlist', sortDir: 'asc' }), ['b', 'a']); // 入れた順
    assert.deepEqual(keys({ playlistId: list.id, sortKey: 'playlist', sortDir: 'desc' }), ['a', 'b']);
    assert.deepEqual(repo.playlistsOf(ids.a).map(x => x.id), [list.id]);
    repo.renamePlaylist(list.id, 'あとで見る');
    assert.equal(repo.listPlaylists()[0].name, 'あとで見る');
    assert.equal(repo.removeFromPlaylist(list.id, [ids.b]), 1);
    assert.deepEqual(keys({ playlistId: list.id }), ['a']);
    const other = repo.createPlaylist('別の一覧');
    repo.addToPlaylist(other.id, [ids.a]);
    repo.deletePlaylist(other.id);
    assert.deepEqual(repo.listPlaylists().map(x => x.id), [list.id]); // 消すと中身も一緒に消える
    assert.deepEqual(repo.playlistsOf(ids.a).map(x => x.id), [list.id]);
    console.log('PASS playlists: 使った印、重複しない追加、並び順、名前変更、削除の連鎖');
    // v29: 項目表を読めないまま取得済みになった PC ゲーム・同人だけを取り直させる
    for (const [id, floor, tags] of [
      ['g-empty', 'dlsoft', []], ['g-api', 'dlsoft', ['ブラウザ対応']], ['g-full', 'dlsoft', ['ADV', '学園', '恋愛']],
      ['d-empty', 'doujin', []], ['b-empty', 'book', []]
    ]) repo.upsertProduct({ siteId: 'dmm', floorId: floor, productId: id, title: id, tags });
    const refOf = (pid) => db.prepare('SELECT id FROM products WHERE product_id = ?').get(pid).id;
    for (const pid of ['g-empty', 'g-api', 'g-full', 'd-empty', 'b-empty']) repo.markMetaFetched(refOf(pid), 1);
    // すべての作品のタグ情報を取り直す: 全部を未取得に戻し、試行回数も 0 にする（タグは消さない）
    {
      const fetchedBefore = db.prepare('SELECT count(*) c FROM products WHERE meta_fetched_at IS NOT NULL').get().c;
      assert(fetchedBefore >= 5);
      db.prepare("UPDATE products SET meta_attempts = 2 WHERE product_id = 'g-api'").run();
      const total = db.prepare('SELECT count(*) c FROM products').get().c;
      assert.equal(repo.resetAllMetaFetched(), total);
      assert.equal(db.prepare('SELECT count(*) c FROM products WHERE meta_fetched_at IS NOT NULL OR meta_attempts > 0').get().c, 0);
      assert.deepEqual(repo.getProduct(refOf('g-full')).tags, ['ADV', '学園', '恋愛']);
      for (const pid of ['g-empty', 'g-api', 'g-full', 'd-empty', 'b-empty']) repo.markMetaFetched(refOf(pid), 1);
      console.log('PASS refetch all: 全部を未取得に戻し、タグは残す');
    }
    db.exec(MIGRATIONS[28]);
    const refetch = db.prepare("SELECT product_id FROM products WHERE product_id IN ('g-empty','g-api','g-full','d-empty','b-empty') AND meta_fetched_at IS NULL ORDER BY product_id").all().map(r => r.product_id);
    assert.deepEqual(refetch, ['d-empty', 'g-api', 'g-empty']);
    console.log('PASS migration v29: 項目表を読めていない PC ゲーム・同人だけ取り直す（電子書籍・タグの揃った作品はそのまま）');

    // 同期が詳細のジャンル・スタッフを消さない（同期が書いたぶんだけ差し替える）
    const circle = { role: 'サークル', name: 'サークルA', id: null };
    const sync = (tags, creators = [circle]) => repo.upsertMany([{ siteId: 'dmm', floorId: 'doujin', productId: 'sync-1', title: 'sync-1', tags, creators }]);
    const row = () => repo.getProduct(refOf('sync-1'));
    sync(['DLゲーム']);
    // 詳細の取得（店舗ページ）: 同期のタグに足し、スタッフも足す
    repo.upsertProduct({ siteId: 'dmm', floorId: 'doujin', productId: 'sync-1', title: 'sync-1',
      tags: ['DLゲーム', '巨乳', '制服'], creators: [{ ...circle, id: '28593' }, { role: '作者', name: '作者B', id: null }] });
    sync(['DLゲーム', 'クラウドゲーム']);
    assert.deepEqual(row().tags, ['DLゲーム', 'クラウドゲーム', '巨乳', '制服']);
    assert.deepEqual(row().creators.map(c => `${c.role}:${c.name}:${c.id}`), ['サークル:サークルA:28593', '作者:作者B:null']);
    // 同期の一覧から消えたタグは消える（詳細のタグは残る）
    sync([]);
    assert.deepEqual(row().tags, ['巨乳', '制服']);
    // この仕組みより前に書いた行（同期のぶんが分からない）は、今あるタグを全部残す
    repo.upsertProduct({ siteId: 'dmm', floorId: 'doujin', productId: 'legacy-1', title: 'legacy-1', tags: ['旧', 'タグ'] });
    repo.upsertMany([{ siteId: 'dmm', floorId: 'doujin', productId: 'legacy-1', title: 'legacy-1', tags: ['DLゲーム'] }]);
    assert.deepEqual(repo.getProduct(refOf('legacy-1')).tags, ['DLゲーム', '旧', 'タグ']);
    console.log('PASS sync merge: 同期は同期が書いたタグ・作者だけを差し替え、詳細のジャンル・スタッフは残す');

    // v30: 取得のあとに同期されてタグが 2 件以下に減った作品を取り直させる（列の追加は済んでいるので UPDATE だけ流す）
    for (const pid of ['w-wiped', 'w-full', 'w-before']) repo.upsertProduct({ siteId: 'dmm', floorId: 'dlsoft', productId: pid, title: pid,
      tags: pid === 'w-full' ? ['ADV', '学園', '恋愛'] : ['ブラウザ対応'] });
    db.prepare("UPDATE products SET meta_fetched_at = 1000, last_synced_at = 5000 WHERE product_id IN ('w-wiped', 'w-full')").run();
    db.prepare("UPDATE products SET meta_fetched_at = 5000, last_synced_at = 5000 WHERE product_id = 'w-before'").run();
    db.exec(MIGRATIONS[29].slice(MIGRATIONS[29].indexOf('UPDATE')));
    assert.deepEqual(db.prepare("SELECT product_id FROM products WHERE product_id LIKE 'w-%' AND meta_fetched_at IS NULL").all().map(r => r.product_id), ['w-wiped']);
    console.log('PASS migration v30: 同期でタグが減った作品だけ取り直す');

    // 同期と詳細の両方にあったタグ・作者は、同期の一覧から消えても詳細のぶんとして残す
    const both = (tags, creators) => repo.upsertMany([{ siteId: 'dmm', floorId: 'doujin', productId: 'both-1', title: 'both-1', tags, creators }]);
    const bothRow = () => repo.getProduct(refOf('both-1'));
    both(['ブラウザ対応'], [circle]);
    const detailCreators = [{ ...circle, id: '28593' }];
    repo.upsertProduct({ siteId: 'dmm', floorId: 'doujin', productId: 'both-1', title: 'both-1',
      tags: ['ブラウザ対応', '学園'], creators: detailCreators, detailTags: ['ブラウザ対応', '学園'], detailCreators });
    both([], []);
    assert.deepEqual(bothRow().tags, ['ブラウザ対応', '学園']);
    assert.deepEqual(bothRow().creators.map(c => `${c.role}:${c.name}:${c.id}`), ['サークル:サークルA:28593']);
    // 詳細を取れなかった書き込み（detailTags を渡さない）は、前に覚えた詳細のぶんを消さない
    repo.upsertProduct({ siteId: 'dmm', floorId: 'doujin', productId: 'both-1', title: 'both-1', tags: ['ブラウザ対応', '学園'] });
    both([], []);
    assert.deepEqual(bothRow().tags, ['ブラウザ対応', '学園']);
    console.log('PASS sync merge: 同期と詳細の両方にあったタグ・作者は、同期から消えても残す');

    // v31: 試行回数を使い切った PC ゲーム・同人（店舗ページ 404 など）を一度だけ取り直させる
    for (const [pid, floor, attempts, fetched] of [
      ['x-gone', 'dlsoft', 3, null], ['x-fresh', 'doujin', 1, null], ['x-done', 'dlsoft', 3, 1000], ['x-book', 'book', 3, null]
    ]) {
      repo.upsertProduct({ siteId: 'dmm', floorId: floor, productId: pid, title: pid });
      db.prepare('UPDATE products SET meta_attempts = ?, meta_fetched_at = ? WHERE product_id = ?').run(attempts, fetched, pid);
    }
    db.exec(MIGRATIONS[30].slice(MIGRATIONS[30].indexOf('UPDATE')));
    assert.deepEqual(db.prepare("SELECT product_id, meta_attempts FROM products WHERE product_id LIKE 'x-%' ORDER BY product_id").all().map(r => `${r.product_id}:${r.meta_attempts}`),
      ['x-book:3', 'x-done:3', 'x-fresh:1', 'x-gone:0']);
    console.log('PASS migration v31: 試行回数を使い切った PC ゲーム・同人だけ取り直す');

    // v32: DLsite の作品形式の呼び名を付け直す（ETC は「その他ゲーム」でゲーム、ET3 は「その他」）。タグの中の古い呼び名・コードも直す
    for (const [pid, code, genre, workType, tags] of [
      ['RJ-etc', 'ETC', 'その他', 'other', ['女性視点', 'その他', '同人']],
      ['RJ-et3', 'ET3', 'ET3', 'other', ['ゾンビ', 'ET3', '同人']],
      ['RJ-mus', 'MUS', 'MUS', 'music', ['MUS']],
      ['RJ-mng', 'MNG', 'マンガ', 'manga', ['その他', 'マンガ']]
    ]) {
      repo.upsertProduct({ siteId: 'dlsite', floorId: 'library', productId: pid, title: pid, category: 'doujin' });
      db.prepare('UPDATE products SET product_type = ?, genre = ?, work_type = ?, tags = ? WHERE product_id = ?').run(code, genre, workType, JSON.stringify(tags), pid);
    }
    db.exec(MIGRATIONS[31]);
    assert.deepEqual(db.prepare("SELECT product_id, genre, work_type, tags FROM products WHERE product_id LIKE 'RJ-%' ORDER BY product_id").all().map(r => [r.product_id, r.genre, r.work_type, JSON.parse(r.tags)]), [
      ['RJ-et3', 'その他', 'other', ['ゾンビ', 'その他', '同人']],
      ['RJ-etc', 'その他ゲーム', 'game', ['女性視点', 'その他ゲーム', '同人']],
      ['RJ-mng', 'マンガ', 'manga', ['その他', 'マンガ']], // 呼び名が正しい作品のタグは触らない
      ['RJ-mus', '音楽', 'music', ['音楽']]
    ]);
    console.log('PASS migration v32: DLsite の作品形式（その他ゲーム・その他・コードのままだったもの）を付け直す');

    // v39: ページの作りが変わってスタッフを読めないまま取得済みになった DLsite の作品だけ取り直す
    for (const [pid, site, creators] of [
      ['v39-empty', 'dlsite', '[]'],
      ['v39-ok', 'dlsite', '[{"role":"声優","name":"A","id":null}]'],
      ['v39-old', 'dlsite', null],
      ['v39-dmm', 'dmm', '[]']
    ]) {
      repo.upsertProduct({ siteId: site, floorId: site === 'dmm' ? 'doujin' : 'library', productId: pid, title: pid });
      db.prepare('UPDATE products SET detail_creators = ?, meta_fetched_at = 1 WHERE product_id = ?').run(creators, pid);
    }
    db.exec(MIGRATIONS[38]);
    assert.deepEqual(db.prepare("SELECT product_id FROM products WHERE product_id LIKE 'v39-%' AND meta_fetched_at IS NULL").all().map((r) => r.product_id), ['v39-empty']);
    db.prepare("DELETE FROM products WHERE product_id LIKE 'v39-%'").run();
    console.log('PASS migration v39: スタッフを読めないまま取得済みの DLsite の作品だけ取り直す');

    // 裏の取得の取り先: FANZA（dmm.co.jp）・DMM（dmm.com）・DLsite に分けて選ぶ
    for (const [pid, site, url] of [
      ['lane-fanza', 'dmm', 'https://www.dmm.co.jp/dc/doujin/-/detail/=/cid=d_1/'],
      ['lane-dmm', 'dmm', 'https://book.dmm.com/product/1/'],
      ['lane-dlsite', 'dlsite', 'https://www.dlsite.com/maniax/work/=/product_id/RJ1.html']
    ]) {
      repo.upsertProduct({ siteId: site, floorId: site === 'dmm' ? 'book' : 'library', productId: pid, title: pid, purchasedAt: '2099-01-01' });
      db.prepare('UPDATE products SET detail_url = ?, meta_fetched_at = NULL, meta_attempts = 0 WHERE product_id = ?').run(url, pid);
    }
    const laneTargets = (lane) => repo.nextMetaTargets(3, ['dmm', 'dlsite'], 50, lane).map((x) => x.title).filter((x) => x.startsWith('lane-'));
    assert.deepEqual(laneTargets('fanza'), ['lane-fanza']);
    assert.deepEqual(laneTargets('dmm'), ['lane-dmm']);
    assert.deepEqual(laneTargets('dlsite'), ['lane-dlsite']);
    assert.deepEqual(laneTargets(undefined).sort(), ['lane-dlsite', 'lane-dmm', 'lane-fanza'], '取り先を渡さなければ全部から');
    db.prepare("UPDATE products SET meta_fetched_at = 1 WHERE product_id LIKE 'lane-%'").run();
    console.log('PASS meta lanes: 裏の取得の取り先を FANZA・DMM・DLsite に分けて選ぶ');
    // 日付の範囲指定: 両端の日を含む。片方だけでもよい。日付の無い作品と、入力途中の値
    const dated = (extra) => keys({ search: 'Alpha', sortKey: 'title', sortDir: 'asc', ...extra });
    assert.deepEqual(dated({ dateField: 'purchased', dateFrom: '2026-01-01', dateTo: '2026-01-01' }), ['a']);
    assert.deepEqual(dated({ dateField: 'purchased', dateFrom: '2026-01-02' }), ['b']);
    assert.deepEqual(dated({ dateField: 'purchased', dateTo: '2026-02-01' }), ['a', 'b']);
    assert.deepEqual(keys({ dateField: 'purchased', dateTo: '2030-01-01', sortKey: 'title', sortDir: 'asc' }), ['a', 'b'], '日付の無い作品は出ない');
    assert.deepEqual(dated({ dateField: 'purchased', dateFrom: '0002-01-01' }), ['a', 'b'], '年の入力途中では絞らない');
    assert.deepEqual(dated({ dateField: 'released', dateFrom: '2000-01-01' }), []);
    const pid = (key) => repo.queryLibrary({}).items.find((p) => p.productId === key)?.id ?? ids[key];
    const at = (day, hour) => new Date(2025, 4, day, hour).getTime();
    db.prepare('UPDATE products SET viewed_at = ? WHERE id = ?').run(at(10, 23), pid('a'));
    db.prepare('INSERT INTO play_sessions (product_ref, started_at, ended_at) VALUES (?, ?, ?)').run(pid('b'), at(2, 23), at(3, 1));
    db.prepare('UPDATE products SET viewed_at = ? WHERE id = ?').run(at(20, 12), pid('b'));
    const used = (dateFrom, dateTo) => dated({ dateField: 'used', dateFrom, dateTo });
    assert.deepEqual(used('2025-05-10', '2025-05-10'), ['a'], '終了日の夜まで含む');
    assert.deepEqual(used('2025-05-03', '2025-05-03'), ['b'], '日をまたいだ利用時間の記録');
    assert.deepEqual(used('2025-05-04', '2025-05-09'), []);
    assert.deepEqual(used('2025-05-01', undefined), ['a', 'b']);
    repo.addLocalFile({ productRef: pid('b'), path: 'C:/dl/dated.zip', sizeBytes: 1, kind: 'archive', source: 'download' });
    db.prepare('UPDATE local_files SET added_at = ? WHERE path = ?').run(at(15, 0), 'C:/dl/dated.zip');
    assert.deepEqual(dated({ dateField: 'downloaded', dateFrom: '2025-05-15', dateTo: '2025-05-15' }), ['b']);
    assert.deepEqual(dated({ dateField: 'downloaded', dateTo: '2025-05-14' }), []);
    console.log('PASS date range: 購入日・利用日・発売日・ダウンロード日の範囲指定');

    // ティア表: 作品を足す（重複・無い作品は入れない）、自分の画像・文字、並びの保存、無い段は未分類へ、外す、複製、削除の連鎖
    const tier = repo.tiers.create('表');
    assert.deepEqual(tier.tiers.map((r) => r.label), ['S', 'A', 'B', 'C', 'D']);
    assert.deepEqual(repo.tiers.add(tier.id, [pid('a'), pid('b'), pid('a'), 999999]), { added: 2, overflow: 0 });
    assert.deepEqual(repo.tiers.add(tier.id, [pid('a')]), { added: 0, overflow: 0 }, '同じ作品は二重に入らない');
    assert.deepEqual(repo.tiers.addCustom(tier.id, [{ imageFile: 'tier-x.png', label: '絵' }, { imageFile: null, label: '文字' }]), { added: 2, overflow: 0 });
    const byTitle = Object.fromEntries(repo.tiers.get(tier.id).items.map((i) => [i.title, i]));
    assert.deepEqual([byTitle['絵'].kind, byTitle['絵'].coverPath, byTitle['文字'].kind, byTitle['Alpha One'].kind], ['image', 'tier-x.png', 'text', 'work']);
    const itemId = (title) => byTitle[title].id;
    repo.tiers.save(tier.id, {
      tiers: tier.tiers,
      items: [{ id: itemId('文字'), tier: 's' }, { id: itemId('Alpha Two'), tier: 's' }, { id: itemId('Alpha One'), tier: 'zzz' }, { id: 999999, tier: 's' }]
    });
    assert.deepEqual(repo.tiers.get(tier.id).items.map((i) => [i.title, i.tier]), [['文字', 's'], ['Alpha Two', 's'], ['Alpha One', null]], '渡さなかった画像は外れる');
    assert.deepEqual([...repo.tiers.usedImageFiles()], [], '外した画像は使われていない');
    const copy = repo.tiers.duplicate(tier.id, '表のコピー');
    assert.deepEqual(copy.items.map((i) => [i.title, i.tier]), [['文字', 's'], ['Alpha Two', 's'], ['Alpha One', null]]);
    assert.equal(repo.tiers.list().length, 2);
    repo.tiers.remove(tier.id);
    repo.tiers.remove(copy.id);
    assert.equal(db.prepare('SELECT count(*) AS c FROM tier_items').get().c, 0);
    console.log('PASS tier lists: 作品・画像・文字の追加、並びの保存、複製、削除の連鎖');

    // シャッフル: 同じ種なら同じ並び（ページを分けても重複・抜けが無い）。種を変えると並びが変わる
    for (let n = 0; n < 40; n++) repo.upsertProduct({ siteId: 'dmm', floorId: 'doujin', productId: `s${n}`, title: `Shuffle ${n}`, maker: 'Maker S', purchasedAt: '2025-01-01', tags: [] });
    const shuffled = (seed, extra = {}) => keys({ search: 'Shuffle', sortKey: 'shuffle', shuffleSeed: seed, ...extra });
    const titled = keys({ search: 'Shuffle', sortKey: 'title', sortDir: 'asc' });
    assert.equal(titled.length, 40);
    assert.deepEqual([...shuffled(1)].sort(), [...titled].sort(), 'シャッフルしても全部が 1 回ずつ');
    assert.deepEqual(shuffled(1), shuffled(1), '同じ種なら同じ並び');
    assert.notDeepEqual(shuffled(1), shuffled(2), '種を変えると並びが変わる');
    assert.notDeepEqual(shuffled(1), titled, '名前の順ではない');
    const pages = [0, 10, 20, 30].flatMap((offset) => shuffled(7, { limit: 10, offset }));
    assert.deepEqual(pages, shuffled(7), 'ページに分けて読んでも同じ並び');
    assert.deepEqual(repo.queryLibraryIds({ search: 'Shuffle', sortKey: 'shuffle', shuffleSeed: 7 }), repo.queryLibrary({ search: 'Shuffle', sortKey: 'shuffle', shuffleSeed: 7 }).items.map((p) => p.id), '「表示中を選ぶ」の id も同じ並び');
    console.log('PASS shuffle: 種で並びが決まり、ページに分けても重複・抜けが無い');

    // ダウンロード順: 手元のファイルを足した日時の新しい順。取り直したら新しい方。見つからないファイルは数えない。
    // 展開してできたフォルダは、元の zip があれば数えない。zip を消してフォルダだけが残っていれば、フォルダの日時で並ぶ。
    // 手元に無い作品は向きによらず最後
    const sid = (n) => repo.queryLibrary({ search: `Shuffle ${n}`, searchFields: ['title'] }).items.find((p) => p.title === `Shuffle ${n}`).id;
    const addAt = (n, file, at, extra = {}) => {
      repo.addLocalFile({ productRef: sid(n), path: `C:/dl/${file}`, sizeBytes: 1, kind: 'archive', source: 'download', ...extra });
      db.prepare('UPDATE local_files SET added_at = ? WHERE path = ?').run(at, `C:/dl/${file}`);
    };
    addAt(0, 's0.zip', 1000);
    addAt(1, 's1.zip', 3000);
    addAt(2, 's2-old.zip', 500);
    addAt(2, 's2-new.zip', 2000); // 取り直し: 新しい方で並ぶ
    addAt(3, 's3.zip', 900);
    addAt(3, 's3-extracted', 9000, { kind: 'folder', source: 'extract', derivedFrom: 'C:/dl/s3.zip' }); // 展開したフォルダは数えない
    addAt(4, 's4.zip', 8000);
    db.prepare('UPDATE local_files SET missing_at = 1 WHERE path = ?').run('C:/dl/s4.zip'); // 見つからない
    // 展開して zip を消した（展開したフォルダだけが残る）。最後に回さず、フォルダの日時で並ぶ
    addAt(5, 's5-extracted', 2500, { kind: 'folder', source: 'extract', derivedFrom: 'C:/dl/s5.zip' });
    // zip が見つからなくなって、展開したフォルダだけが残っているときも同じ
    addAt(6, 's6.zip', 100);
    addAt(6, 's6-extracted', 1500, { kind: 'folder', source: 'extract', derivedFrom: 'C:/dl/s6.zip' });
    db.prepare('UPDATE local_files SET missing_at = 1 WHERE path = ?').run('C:/dl/s6.zip');
    const byDownload = (dir) => keys({ search: 'Shuffle', sortKey: 'downloaded', sortDir: dir }).slice(0, 6);
    assert.deepEqual(byDownload('desc'), ['s1', 's5', 's2', 's6', 's0', 's3']);
    assert.deepEqual(byDownload('asc'), ['s3', 's0', 's6', 's2', 's5', 's1']);
    assert.equal(keys({ search: 'Shuffle', sortKey: 'downloaded', sortDir: 'asc' }).length, 40, '手元に無い作品も残る（最後）');
    console.log('PASS downloaded: 手元に来た日時の順（取り直しは新しい方、展開したフォルダは zip が無いときだけ数える、見つからないものは数えない、無いものは最後）');

    // 追加パッチ: 本体を選ぶ・当てた記録・元に戻す。本体を選んだパッチは「未インストール」に数えない
    const addGame = (site, pid, title) => {
      repo.upsertProduct({ siteId: site, floorId: site === 'dmm' ? 'doujin' : 'library', productId: pid, title, category: 'doujin' });
      db.prepare("UPDATE products SET work_type = 'game' WHERE product_id = ?").run(pid);
    };
    addGame('dmm', 'pb-base', 'パッチの本体');
    addGame('dlsite', 'pb-patch', '【追加パッチ】パッチの本体');
    const productRefOf = (pid) => db.prepare('SELECT id FROM products WHERE product_id = ?').get(pid).id;
    const [baseRef, patchRef] = [productRefOf('pb-base'), productRefOf('pb-patch')];
    repo.addLocalFile({ productRef: patchRef, path: 'C:/dl/pb-patch', sizeBytes: 1, kind: 'folder', source: 'extract' });
    const needsInstall = () => keys({ search: 'パッチの本体', localState: 'notInstalled' });
    assert.ok(needsInstall().includes('pb-patch'), '本体を選ぶ前は未インストールに数える');
    const before = repo.localCounts().notInstalled;
    repo.patchLinks.link(patchRef, baseRef);
    assert.ok(!needsInstall().includes('pb-patch'), '本体を選んだパッチは未インストールに数えない');
    assert.equal(repo.localCounts().notInstalled, before - 1);
    assert.equal(repo.patchLinks.get(patchRef).baseRef, baseRef);
    assert.deepEqual(repo.patchLinks.forBase(baseRef).map((l) => l.patchRef), [patchRef]);
    assert.ok(repo.patchLinks.games().some((g) => g.productId === 'pb-base' && g.siteId === 'dmm'), '候補はサイトをまたいで探す');
    repo.patchLinks.markApplied(patchRef, { kind: 'overlay', fromRel: 'パッチ', appliedTo: 'C:/game', manifest: [{ target: 'Data/a.dat', created: false }], backupDir: 'C:/backup/1' });
    let applied = repo.patchLinks.get(patchRef);
    assert.equal(applied.kind, 'overlay');
    assert.deepEqual(applied.manifest, [{ target: 'Data/a.dat', created: false }]);
    assert.ok(applied.appliedAt > 0);
    repo.patchLinks.markUndone(patchRef);
    applied = repo.patchLinks.get(patchRef);
    assert.equal(applied.appliedAt, null);
    assert.equal(applied.kind, 'overlay', '当て方の見立ては残す');
    repo.patchLinks.link(patchRef, baseRef);
    assert.equal(repo.patchLinks.get(patchRef).kind, null, '本体を選び直したら見立ても決め直す');
    repo.patchLinks.unlink(patchRef);
    assert.equal(repo.patchLinks.get(patchRef), null);
    assert.ok(needsInstall().includes('pb-patch'));
    console.log('PASS patch links: 本体を選ぶ・当てた記録・元に戻す、本体を選んだパッチは未インストールに数えない');

    // プレイ時間: 記録を延ばす・消す。プレイ時間順（記録の無い作品は最後）
    addGame('dmm', 'pt-long', 'プレイ時間の見本 長い');
    addGame('dmm', 'pt-short', 'プレイ時間の見本 短い');
    addGame('dmm', 'pt-none', 'プレイ時間の見本 無し');
    const [longRef, shortRef] = [productRefOf('pt-long'), productRefOf('pt-short')];
    const playId = repo.play.start(longRef, 1000);
    repo.play.extend(playId, 5000);
    repo.play.extend(playId, 4000); // 戻らない
    repo.play.start(longRef, 10000);
    repo.play.extend(repo.play.start(shortRef, 1000), 2000);
    assert.deepEqual(repo.play.sessions(longRef), [{ startedAt: 1000, endedAt: 5000, kind: 'game' }, { startedAt: 10000, endedAt: 10000, kind: 'game' }]);
    const byPlay = (dir) => keys({ search: 'プレイ時間の見本', sortKey: 'playtime', sortDir: dir });
    assert.deepEqual(byPlay('desc'), ['pt-long', 'pt-short', 'pt-none']);
    assert.deepEqual(byPlay('asc'), ['pt-short', 'pt-long', 'pt-none'], '記録の無い作品は向きによらず最後');
    // 内部ビューアの記録は種類を持つ。終わりを縮められる（放置で止めた）、1 秒に満たないものは残さない
    const viewId = repo.play.start(shortRef, 20000, 'view');
    repo.play.extend(viewId, 90000);
    repo.play.finish(viewId, 50000);
    repo.play.finish(repo.play.start(shortRef, 100000, 'listen'), 100500);
    assert.deepEqual(repo.play.sessions(shortRef), [{ startedAt: 1000, endedAt: 2000, kind: 'game' }, { startedAt: 20000, endedAt: 50000, kind: 'view' }]);
    assert.deepEqual(byPlay('desc'), ['pt-short', 'pt-long', 'pt-none'], '利用時間順は種類を合わせて数える');
    repo.play.clear(longRef);
    assert.deepEqual(repo.play.sessions(longRef), []);
    console.log('PASS play time: 記録を延ばす（戻さない）・縮める・消す、種類（ゲーム・閲覧・再生）、利用時間順（記録の無い作品は最後）');
    close(); close = null;
    // 動いている Electron が userData（この一時フォルダの中）を掴んでいて消せないことがある。後片付けの失敗で終われなくならないようにする
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* 一時フォルダは OS が片付ける */ }
    app.exit(0);
  } catch (error) { console.error(error); close?.(); app.exit(1); }
});
