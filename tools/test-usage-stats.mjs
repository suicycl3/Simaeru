/**
 * 統計の「利用時間」の集計（src/shared/purchaseStats.ts の buildUsageStats）。
 *   node tools/test-usage-stats.mjs
 */
import assert from 'node:assert/strict';
import { testBuild } from './test-support.mjs';

const build = testBuild();
let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
};

const { buildUsageStats } = build.load('src/shared/purchaseStats.ts');
const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const H = 3_600_000;
const row = (id, extra) => ({
  id, title: `作品${id}`, productId: `RJ00${id}`, siteId: 'dlsite', floorId: 'library', workType: 'game', purchasedAt: '2026-01-01',
  maker: 'サークルA', creators: [], tags: [], metaFetched: true, ...extra
});
const rows = [
  row(1, { tags: ['RPG', '成人向け', 'ファンタジー'] }),
  row(2, { workType: 'voice', maker: 'サークルB', creators: [{ role: '声優', name: '声優X' }], tags: ['癒し'] }),
  row(3, { siteId: 'dmm', floorId: 'doujin', workType: 'cg', maker: 'サークルB', tags: ['ファンタジー'] }),
  row(4, {})
];
const sessions = [
  { productRef: 1, startedAt: at(2026, 10, 31, 23), endedAt: at(2026, 11, 1, 1), kind: 'game' }, // 月をまたぐ: 10月1時間・11月1時間（土曜23時・日曜0時）
  { productRef: 1, startedAt: at(2026, 11, 3, 20), endedAt: at(2026, 11, 3, 22), kind: 'game' },
  { productRef: 2, startedAt: at(2026, 11, 5, 21, 30), endedAt: at(2026, 11, 5, 22), kind: 'listen' },
  { productRef: 3, startedAt: at(2026, 9, 10, 12), endedAt: at(2026, 9, 10, 13), kind: 'view' },
  { productRef: 99, startedAt: at(2026, 11, 1, 0), endedAt: at(2026, 11, 1, 5) } // 台帳に無い作品は数えない
];

try {
  await test('全部の期間: 合計・種類ごと・作品数・回数', async () => {
    const s = buildUsageStats(rows, sessions, {});
    assert.equal(s.totalMs, 2 * H + 2 * H + 0.5 * H + H);
    assert.deepEqual(s.byKind, { game: 4 * H, view: H, listen: 0.5 * H, watch: 0 });
    assert.equal(s.works, 3);
    assert.equal(s.sessions, 4);
    assert.equal(s.firstMonth, '2026-09');
    assert.equal(s.lastMonth, '2026-11');
    assert.deepEqual(s.monthly.map((m) => [m.month, m.ms / H]), [['2026-09', 1], ['2026-10', 1], ['2026-11', 3.5]], '月をまたぐ記録は月ごとに分ける');
    assert.equal(s.monthly[2].byKind.listen, 0.5 * H);
  });

  await test('期間（使った月）で絞ると、その月に入るぶんだけ数える。サイトでも絞れる', async () => {
    const nov = buildUsageStats(rows, sessions, { from: '2026-11', to: '2026-11' });
    assert.equal(nov.totalMs, 3.5 * H, '10月から続いた記録は 11 月のぶんだけ');
    assert.deepEqual(nov.monthly.map((m) => m.month), ['2026-11']);
    const dmm = buildUsageStats(rows, sessions, { siteIds: ['dmm'] });
    assert.equal(dmm.totalMs, H);
    assert.deepEqual(dmm.topWorks.map((w) => w.id), [3]);
    assert.equal(buildUsageStats(rows, sessions, { from: '2027-01' }).totalMs, 0);
  });

  await test('期間は日単位でも絞れる（終わりの日はその日の終わりまで）', async () => {
    const day = buildUsageStats(rows, sessions, { from: '2026-11-01', to: '2026-11-03' });
    assert.equal(day.totalMs, 3 * H, '11/1 の 0〜1 時と 11/3 の 20〜22 時');
    assert.equal(day.firstMonth, '2026-11');
    assert.equal(buildUsageStats(rows, sessions, { from: '2026-11-04', to: '2026-11-04' }).totalMs, 0);
    assert.equal(buildUsageStats(rows, sessions, { to: '2026-10-31' }).totalMs, 2 * H, '9/10 と 10/31 23 時〜24 時');
  });

  await test('長く使った順: 作品・種別・ブランド・声優・タグ（属性のタグだけ、名寄せして）', async () => {
    const s = buildUsageStats(rows, sessions, {});
    assert.deepEqual(s.topWorks.map((w) => [w.id, w.label, w.productId, w.count / H]), [[1, '作品1', 'RJ001', 4], [3, '作品3', 'RJ003', 1], [2, '作品2', 'RJ002', 0.5]]);
    assert.deepEqual(s.makers.map((m) => [m.label, m.count / H]), [['サークルA', 4], ['サークルB', 1.5]]);
    assert.deepEqual(s.voices.map((v) => [v.label, v.count / H]), [['声優X', 0.5]]);
    assert.equal(s.byWorkType[0].count, 4 * H);
    const tags = Object.fromEntries(s.tags.map((tg) => [tg.label, tg.count / H]));
    assert.equal(tags['ファンタジー'], 5, '作品1（4時間）と作品3（1時間）に足す');
    assert.equal(tags['成人向け'], undefined, '属性でないタグは数えない');
  });

  await test('曜日・時間帯: 使っていた時間を時ごとに分けて足す', async () => {
    const s = buildUsageStats(rows, sessions, {});
    const dayOf = (y, m, d) => new Date(y, m - 1, d).getDay();
    assert.equal(s.weekHour[dayOf(2026, 10, 31)][23], H);
    assert.equal(s.weekHour[dayOf(2026, 11, 1)][0], H);
    assert.equal(s.weekHour[dayOf(2026, 11, 5)][21], 0.5 * H, '21:30〜22:00');
    assert.equal(s.weekHour.flat().reduce((a, b) => a + b, 0), s.totalMs);
  });

  await test('記録が無ければ 0（月の一覧も空）', async () => {
    const s = buildUsageStats(rows, [], {});
    assert.equal(s.totalMs, 0);
    assert.deepEqual(s.monthly, []);
    assert.deepEqual(s.topWorks, []);
  });
} finally {
  build.close();
}
console.log(`OK ${passed}`);
