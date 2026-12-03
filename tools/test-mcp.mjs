/**
 * MCP サーバー（src/main/mcp/mcpServer.ts）を、公式 SDK のクライアントから呼んで確かめる。
 *   node tools/test-mcp.mjs
 * ライブラリは偽物（メモリの中）。待ち受けはこの PC の中（127.0.0.1）だけ。外へは通信しない。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { testBuild } from './test-support.mjs';

const build = testBuild();
let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
};

const work = (id, productId, extra = {}) => ({
  id, productId, title: `作品 ${id}`, siteId: 'dlsite', floorId: 'library', category: 'doujin', workType: 'voice', maker: 'サークルA',
  creators: [{ role: '声優', name: '声優A', id: null }], tags: ['癒し', '旧作'], purchasedAt: '2026-01-02', releasedAt: '2025-12-01',
  favoriteAt: null, viewedAt: null, hasLocalFile: false, description: '説明', priceText: '1,100円', fileSizeText: '100MB', ...extra
});
const works = [work(1, 'RJ00000001'), work(2, 'RJ00000002', { hasLocalFile: true })];

/** 今日から n 日前の購入日（この PC の時刻） */
const daysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} 12:00`;
};
const statsRow = (purchasedAt, tags, extra = {}) => ({ siteId: 'dlsite', workType: 'voice', purchasedAt, maker: 'サークルA', creators: [], tags, ...extra });
const statsRows = [statsRow(daysAgo(0), ['癒し'], { id: 1, title: '作品 1', productId: 'RJ00000001' }), statsRow(daysAgo(13), ['癒し']), statsRow(daysAgo(14), ['耳かき']), statsRow(daysAgo(40), ['耳かき'])];
/** n 日前の 12 時からの利用（ミリ秒） */
const usedAt = (n, minutes) => {
  const start = new Date(daysAgo(n).replace(' ', 'T')).getTime();
  return { productRef: 1, startedAt: start, endedAt: start + minutes * 60000, kind: 'listen' };
};
const sessions = [usedAt(1, 30), usedAt(20, 90)];

/** ティア表の偽物（src/main/db/tierStore.ts と同じ受け答え） */
function fakeTiers() {
  const boards = [];
  let nextItem = 1;
  const store = {
    list: () => boards.map((b) => ({ id: b.id, name: b.name, count: b.items.length, updatedAt: 0 })),
    get: (id) => {
      const b = boards.find((x) => x.id === id);
      return b ? structuredClone(b) : null;
    },
    create: (name, tiers) => {
      const b = { id: boards.length + 1, name, tiers, items: [] };
      boards.push(b);
      return structuredClone(b);
    },
    add: (id, refs) => {
      const b = boards.find((x) => x.id === id);
      let added = 0;
      for (const ref of refs) {
        if (b.items.some((i) => i.productRef === ref)) continue;
        b.items.push({ id: nextItem++, tier: null, kind: 'work', productRef: ref, title: `作品 ${ref}`, maker: null, coverPath: null, coverUrl: null });
        added++;
      }
      return { added, overflow: 0 };
    },
    save: (id, layout) => {
      const b = boards.find((x) => x.id === id);
      b.tiers = layout.tiers;
      b.items = layout.items.map((p) => ({ ...b.items.find((i) => i.id === p.id), tier: p.tier }));
    }
  };
  return store;
}

function fakeDeps() {
  const settings = new Map();
  const calls = { sent: [], favorite: [], used: [], enqueue: [], playlistAdd: [], queries: [] };
  const playlists = [{ id: 7, name: '夜に聴く', count: 0, createdAt: 0, updatedAt: 0 }];
  const repo = {
    getSetting: (k) => settings.get(k) ?? null,
    setSetting: (k, v) => settings.set(k, v),
    getProduct: (id) => works.find((w) => w.id === id) ?? null,
    queryLibrary: (q) => {
      calls.queries.push(q);
      let items = works;
      if (q.searchFields?.includes('productId')) items = items.filter((w) => w.productId.toLowerCase().includes(q.search.toLowerCase()));
      else if (q.search) items = items.filter((w) => w.title.includes(q.search));
      if (q.localState === 'have') items = items.filter((w) => w.hasLocalFile);
      return { items, total: items.length };
    },
    playlistsOf: () => [],
    localFiles: () => [{ path: 'C:\\Lib\\RJ00000002.zip', kind: 'archive', sizeBytes: 123, missingAt: null }],
    tags: () => [{ tag: '癒し', count: 2 }, { tag: '旧作', count: 2 }],
    makers: () => [{ maker: 'サークルA', count: 2 }],
    creatorCounts: () => [{ role: '声優', name: '声優A', count: 2 }, { role: '作者', name: '作者B', count: 1 }],
    listPlaylists: () => playlists,
    getPlaylist: (id) => playlists.find((p) => p.id === id) ?? null,
    createPlaylist: (name) => { const p = { id: 8, name, count: 0, createdAt: 0, updatedAt: 0 }; playlists.push(p); return p; },
    addToPlaylist: (id, refs) => { calls.playlistAdd.push([id, refs]); return refs.length; },
    statsRows: () => statsRows,
    play: { allSessions: () => sessions },
    tiers: fakeTiers(),
    setFavorite: (id, on) => calls.favorite.push([id, on]),
    setUsed: (id, on) => calls.used.push([id, on])
  };
  const deps = {
    repo,
    downloads: { enqueue: async (ids) => { calls.enqueue.push(ids); return ids.length; }, list: () => [] },
    send: (channel, payload) => calls.sent.push([channel, payload]),
    hasWindow: () => true,
    focusWindow: () => {},
    isSyncRunning: () => false,
    metaStatus: () => ({ enabled: true, running: false, pending: 0, pausedReason: null })
  };
  return { deps, calls, settings };
}

const { McpService } = build.load('src/main/mcp/mcpServer.ts');
const { MCP_TOOLS } = build.load('src/shared/mcpTools.ts');
const port = 47000 + Math.floor(Math.random() * 1000);
const { deps, calls, settings } = fakeDeps();
settings.set('mcp.port', String(port));
const service = new McpService(deps);

/** SDK のクライアントで、鍵を付けてつなぐ */
async function connect(token = service.token) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } }
  }));
  return client;
}
const call = async (client, name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { error: !!r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
/** 生の HTTP で問い合わせる（見出しを自由に付けるため） */
const raw = (headers) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers } }, (res) => {
    res.resume();
    res.on('end', () => resolve(res.statusCode));
  });
  req.on('error', reject);
  req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }));
});

try {
  await test('既定はオフ。オンにすると、この PC の中だけで待ち受ける', async () => {
    assert.equal(service.status().enabled, false);
    const s = await service.setEnabled(true);
    assert.equal(s.running, true);
    assert.equal(s.url, `http://127.0.0.1:${port}/mcp`);
    assert.ok(s.token.length >= 24, '鍵がある');
  });

  await test('鍵の無い・違う問い合わせ、ブラウザのページから（Origin 付き）、ほかの名前（Host）は断る', async () => {
    assert.equal(await raw({}), 401);
    assert.equal(await raw({ Authorization: 'Bearer wrong' }), 401);
    assert.equal(await raw({ Authorization: `Bearer ${service.token}`, Origin: 'https://example.com' }), 403);
    assert.equal(await raw({ Authorization: `Bearer ${service.token}`, Host: `evil.example:${port}` }), 403);
    await assert.rejects(connect('wrong'));
  });

  await test('道具の一覧', async () => {
    const client = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['add_to_playlist', 'create_tier_list', 'download_works', 'get_status', 'get_tier_list', 'get_work', 'list_brands', 'list_people',
      'list_playlists', 'list_tags', 'list_tier_lists', 'purchase_stats', 'rank_works', 'search_works', 'set_favorite', 'set_used', 'show_work', 'start_sync',
      'usage_stats'].sort());
    // 設定の「MCP」タブに出す一覧（src/shared/mcpTools.ts）と同じ
    assert.deepEqual(MCP_TOOLS().map((t) => t.name).sort(), names);
    await client.close();
  });

  await test('検索・詳細: 属性のタグだけ・手元のファイルは名前だけ（場所は返さない）', async () => {
    const client = await connect();
    const found = await call(client, 'search_works', { downloaded: true });
    assert.equal(found.value.total, 1);
    assert.deepEqual(found.value.items[0].tags, ['癒し'], '旧作は属性ではないので出さない');
    assert.deepEqual(found.value.items[0].voiceActors, ['声優A']);
    const detail = await call(client, 'get_work', { work: 'rj00000002' });
    assert.equal(detail.value.id, 2);
    assert.deepEqual(detail.value.localFiles, [{ name: 'RJ00000002.zip', kind: 'archive', bytes: 123 }]);
    assert.ok(!JSON.stringify(detail.value).includes('C:\\\\Lib'), '場所は返さない');
    assert.equal((await call(client, 'get_work', { work: 'RJ99999999' })).error, true);
    assert.deepEqual((await call(client, 'list_tags')).value, [{ tag: '癒し', count: 2 }]);
    assert.deepEqual((await call(client, 'list_people', { role: '声優' })).value, [{ role: '声優', name: '声優A', count: 2 }]);
    await client.close();
  });

  await test('購入の統計: 直近の日数・日付の範囲で絞れる（今日を含む）', async () => {
    const client = await connect();
    const recent = await call(client, 'purchase_stats', { days: 14 });
    assert.equal(recent.value.total, 2, '14 日前は入らない');
    assert.equal(recent.value.period.to, daysAgo(0).slice(0, 10));
    assert.equal(recent.value.period.from, daysAgo(13).slice(0, 10));
    assert.deepEqual(recent.value.tags.map((t) => t.name), ['癒し']);
    assert.equal('risingTags' in recent.value, false, '比べる前の 12 か月に作品が無いので、割合が増えたタグは返さない');
    const ranged = await call(client, 'purchase_stats', { from: daysAgo(14).slice(0, 10), to: daysAgo(13).slice(0, 10) });
    assert.equal(ranged.value.total, 2);
    assert.equal((await call(client, 'purchase_stats', {})).value.total, 4);
    await client.close();
  });

  await test('検索の日付の範囲: 日付・直近の日数（今日を含む）。日付の欄の既定は購入日', async () => {
    const client = await connect();
    await call(client, 'search_works', { dateField: 'used', days: 7 });
    const q = calls.queries.at(-1);
    assert.equal(q.dateField, 'used');
    assert.equal(q.dateFrom, daysAgo(6).slice(0, 10));
    assert.equal(q.dateTo, daysAgo(0).slice(0, 10));
    await call(client, 'search_works', { dateFrom: '2025-01-01' });
    assert.deepEqual([calls.queries.at(-1).dateField, calls.queries.at(-1).dateFrom, calls.queries.at(-1).dateTo], ['purchased', '2025-01-01', undefined]);
    await call(client, 'search_works', { dateFrom: '2025-02-30' });
    assert.equal(calls.queries.at(-1).dateField, undefined, '無い日付では絞らない');
    await client.close();
  });

  await test('利用時間の統計: 期間で絞り、分で返す', async () => {
    const client = await connect();
    const all = await call(client, 'usage_stats', {});
    assert.equal(all.value.totalMinutes, 120);
    assert.equal(all.value.byKind.listen, 120);
    assert.deepEqual(all.value.topWorks.map((w) => [w.productId, w.minutes]), [['RJ00000001', 120]]);
    assert.deepEqual(all.value.tags.map((t) => t.name), ['癒し']);
    const week = await call(client, 'usage_stats', { days: 7 });
    assert.equal(week.value.totalMinutes, 30, '20 日前の利用は入らない');
    await client.close();
  });

  await test('ティア表: 作る・段に置く（無い作品は足す）・中身を見る。画面に読み直させる', async () => {
    const client = await connect();
    const made = await call(client, 'create_tier_list', { name: '好きな作品', tiers: ['神', '良'], works: [1, 'RJ404'] });
    assert.deepEqual(made.value.tiers.map((t) => t.label), ['神', '良']);
    assert.deepEqual(made.value.unranked.map((i) => i.workId), [1]);
    assert.deepEqual(made.value.notFound, ['RJ404']);
    assert.ok(calls.sent.some(([c, p]) => c === 'tiers:changed' && p.id === made.value.id));
    assert.deepEqual((await call(client, 'list_tier_lists')).value, [{ id: made.value.id, name: '好きな作品', count: 1 }]);
    const ranked = await call(client, 'rank_works', { tierList: '好きな作品', tier: '神', works: ['RJ00000002', 1] });
    assert.equal(ranked.value.added, 1);
    assert.deepEqual(ranked.value.list.tiers[0].items.map((i) => i.workId), [2, 1], '渡した順に段の末尾へ');
    assert.deepEqual(ranked.value.list.unranked, []);
    const back = await call(client, 'rank_works', { tierList: made.value.id, works: [2] });
    assert.deepEqual(back.value.list.unranked.map((i) => i.workId), [2], '段を省くと未分類に戻す');
    assert.equal((await call(client, 'rank_works', { tierList: made.value.id, tier: 'Z', works: [1] })).error, true);
    assert.equal((await call(client, 'get_tier_list', { tierList: 'ない表' })).error, true);
    const view = await call(client, 'get_tier_list', { tierList: made.value.id });
    assert.deepEqual(view.value.tiers.map((t) => t.items.length), [1, 0]);
    const plain = await call(client, 'create_tier_list', { name: '既定の段' });
    assert.deepEqual(plain.value.tiers.map((t) => t.label), ['S', 'A', 'B', 'C', 'D']);
    await client.close();
  });

  await test('操作: お気に入り・使った・プレイリストは画面にも知らせる。ダウンロードは積む・同期は画面に頼む', async () => {
    const client = await connect();
    await call(client, 'set_favorite', { work: 1, favorite: true });
    await call(client, 'set_used', { work: 'RJ00000001', used: true });
    assert.deepEqual(calls.favorite, [[1, true]]);
    assert.deepEqual(calls.used, [[1, true]]);
    assert.ok(calls.sent.some(([c, p]) => c === 'library:changed' && p.productRef === 1));
    const added = await call(client, 'add_to_playlist', { works: [1, 'RJ00000002', 'RJ404'], playlistName: '新しいリスト' });
    assert.equal(added.value.playlist.name, '新しいリスト');
    assert.deepEqual(added.value.notFound, ['RJ404']);
    assert.deepEqual(calls.playlistAdd, [[8, [1, 2]]]);
    const queued = await call(client, 'download_works', { works: [1, 2] });
    assert.equal(queued.value.queued, 2);
    assert.deepEqual(calls.enqueue, [[1, 2]]);
    const sync = await call(client, 'start_sync', {});
    assert.equal(sync.value.started, true);
    assert.ok(calls.sent.some(([c]) => c === 'mcp:startSync'));
    await call(client, 'show_work', { work: 2 });
    assert.ok(calls.sent.some(([c, p]) => c === 'mcp:showWork' && p.productRef === 2));
    await client.close();
  });

  await test('鍵を作り直すと、前の鍵は使えない。オフにすると待ち受けをやめる', async () => {
    const old = service.token;
    service.regenerateToken();
    assert.notEqual(service.token, old);
    assert.equal(await raw({ Authorization: `Bearer ${old}` }), 401);
    const s = await service.setEnabled(false);
    assert.equal(s.running, false);
    await assert.rejects(raw({ Authorization: `Bearer ${service.token}` }));
  });

  await test('起動・停止・再起動のたびに状態を知らせる（ステータスバー・タスクトレイが追いかける）', async () => {
    const seen = [];
    const off = service.onChange((st) => seen.push(`${st.enabled}/${st.running}`));
    assert.equal((await service.restart()).running, false, 'オフのときの再起動は何もしない');
    await service.setEnabled(true);
    const again = await service.restart();
    assert.equal(again.running, true);
    assert.equal(await raw({ Authorization: `Bearer ${service.token}` }), 200, '再起動のあとも問い合わせに答える');
    await service.setEnabled(false);
    off();
    await service.setEnabled(true);
    await service.setEnabled(false);
    assert.deepEqual(seen, ['true/true', 'true/true', 'false/false']);
  });
} finally {
  await service.stop();
  build.close();
}
console.log(`OK ${passed}`);
