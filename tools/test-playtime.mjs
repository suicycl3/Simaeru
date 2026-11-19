/**
 * ゲームのプレイ時間（src/shared/playTime.ts・src/main/play/playTracker.ts）。
 *   node tools/test-playtime.mjs
 * 数えるのはこのアプリの「▶ 起動」で起動したときだけ。記録は偽物の台帳に入れる。プロセスの一覧は、最後に一度だけ本物（この PC で動いているもの）を読む。ゲームは起動しない。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { testBuild } from './test-support.mjs';

const build = testBuild();
let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
};

const { weekStart, summarizePlay, formatPlayTime, matchPlaying, PLAY_GAP_MS } = build.load('src/shared/playTime.ts');
const { PlayTracker, ProcessWatcher, UsageRecorder, PLAY_ARM_MS } = build.load('src/main/play/playTracker.ts');
const at = (y, m, d, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const H = 3_600_000;

try {
  await test('週の始まりは月曜 0 時（この PC の時刻）', async () => {
    assert.equal(weekStart(at(2026, 11, 19, 15)), at(2026, 11, 16)); // 木曜 → 月曜
    assert.equal(weekStart(at(2026, 11, 16, 0, 0)), at(2026, 11, 16));
    assert.equal(weekStart(at(2026, 11, 15, 23, 59)), at(2026, 11, 9), '日曜は前の週');
  });

  await test('累計・今週・先週と週ごと。週をまたぐプレイは、それぞれの週に分ける', async () => {
    const now = at(2026, 11, 19, 12);
    const sessions = [
      { startedAt: at(2026, 11, 18, 20), endedAt: at(2026, 11, 18, 22) }, // 今週 2時間
      { startedAt: at(2026, 11, 15, 23), endedAt: at(2026, 11, 16, 1) }, // 日曜23時〜月曜1時: 先週1時間・今週1時間
      { startedAt: at(2026, 11, 10, 10), endedAt: at(2026, 11, 10, 10, 30) }, // 先週 30分
      { startedAt: at(2025, 1, 1, 10), endedAt: at(2025, 1, 1, 13) } // ずっと前 3時間（累計だけ）
    ];
    const s = summarizePlay(sessions, now, 'game');
    assert.equal(s.totalMs, 7.5 * H);
    assert.equal(s.thisWeekMs, 3 * H);
    assert.equal(s.lastWeekMs, 1.5 * H);
    assert.equal(s.weeks.length, 8);
    assert.equal(s.weeks[7].start, at(2026, 11, 16));
    assert.equal(s.weeks[0].start, at(2026, 9, 28), '8週ぶん（古い順）');
    assert.equal(s.sessions, 4);
    assert.equal(s.lastPlayedAt, at(2026, 11, 18, 22));
    assert.equal(s.playing, true);
    assert.equal(s.activeKind, 'game');
    assert.deepEqual(s.byKind, { game: 7.5 * H }, '種類の無い記録はゲーム');
    // 内部ビューアの閲覧・再生も同じ表に入り、種類ごとに数える
    const mixed = summarizePlay([...sessions, { startedAt: at(2026, 11, 19, 9), endedAt: at(2026, 11, 19, 9, 30), kind: 'view' }, { startedAt: at(2026, 11, 17, 1), endedAt: at(2026, 11, 17, 2), kind: 'listen' }], now);
    assert.deepEqual(mixed.byKind, { game: 7.5 * H, view: 0.5 * H, listen: H });
    assert.equal(mixed.thisWeekMs, 4.5 * H);
    assert.equal(mixed.playing, false);
    assert.equal(summarizePlay([], now).lastPlayedAt, null);
  });

  await test('時間の書き方', async () => {
    assert.equal(formatPlayTime(0), '0分');
    assert.equal(formatPlayTime(30_000), '1分未満');
    assert.equal(formatPlayTime(45 * 60_000), '45分');
    assert.equal(formatPlayTime(12 * H + 34 * 60_000), '12時間34分');
  });

  const targets = [
    { productRef: 1, executablePath: 'D:\\Game\\lilim\\鳳凰戦姫 舞夢\\sfa8.exe', installPath: 'D:\\Game\\lilim\\鳳凰戦姫 舞夢\\' },
    { productRef: 2, executablePath: 'D:\\MyLibrary\\DMM\\同人\\x\\d_503965\\小悪魔スマホ\\Game.exe', installPath: 'D:\\MyLibrary\\DMM\\同人\\x\\d_503965' },
    { productRef: 3, executablePath: 'D:\\MyLibrary\\DMM\\同人\\y\\d_198813\\Game.exe', installPath: 'D:\\MyLibrary\\DMM\\同人\\y\\d_198813' },
    // DMM GAMES PLAYER のゲーム（起動ファイルは分からない。フォルダで見る）
    { productRef: 4, executablePath: null, installPath: 'C:\\Users\\me\\DMMGames\\gameA' },
    // インストール先が広すぎる（中のほかのソフトまで数えてしまう）
    { productRef: 5, executablePath: 'C:\\Program Files\\Tool\\tool.exe', installPath: 'C:\\Program Files' },
    // 入れ子のフォルダ（深いほうに数える）
    { productRef: 6, executablePath: 'D:\\MyLibrary\\DMM\\同人\\x\\d_503965\\小悪魔スマホ\\DLC\\dlc.exe', installPath: 'D:\\MyLibrary\\DMM\\同人\\x\\d_503965\\小悪魔スマホ\\DLC' }
  ];
  const proc = (p, name = p ? path.win32.basename(p) : 'x.exe') => ({ path: p, name });

  await test('遊んでいるゲーム: 起動ファイルそのもの・インストール先の中の exe（ランチャーから起動した本体）', async () => {
    assert.deepEqual([...matchPlaying([proc('d:\\game\\lilim\\鳳凰戦姫 舞夢\\SFA8.EXE')], targets)], [1], '大文字小文字は区別しない');
    assert.deepEqual([...matchPlaying([proc('D:\\MyLibrary\\DMM\\同人\\x\\d_503965\\小悪魔スマホ\\nwjs\\nw.exe')], targets)], [2]);
    assert.deepEqual([...matchPlaying([proc('C:\\Users\\me\\DMMGames\\gameA\\bin\\game.exe')], targets)], [4]);
    assert.deepEqual([...matchPlaying([proc('D:\\MyLibrary\\DMM\\同人\\x\\d_503965\\小悪魔スマホ\\DLC\\other.exe')], targets)], [6], '入れ子は深いほう');
  });

  await test('数えないもの: 設定ツール・アンインストーラ、広すぎるフォルダの中のほかのソフト、名前だけで決まらない exe', async () => {
    assert.equal(matchPlaying([proc('D:\\Game\\lilim\\鳳凰戦姫 舞夢\\unins000.exe')], targets).size, 0);
    assert.equal(matchPlaying([proc('D:\\MyLibrary\\DMM\\同人\\y\\d_198813\\Config.exe')], targets).size, 0);
    assert.equal(matchPlaying([proc('C:\\Program Files\\Other\\other.exe')], targets).size, 0, 'Program Files の中のほかのソフト');
    assert.deepEqual([...matchPlaying([proc('C:\\Program Files\\Tool\\tool.exe')], targets)], [5], '起動ファイルそのものは数える');
    // 管理者として動いていて場所が分からない exe: 名前が1作品だけなら数える。Game.exe のようにいくつもあれば決めない
    assert.deepEqual([...matchPlaying([proc(null, 'sfa8.exe')], targets)], [1]);
    assert.equal(matchPlaying([proc(null, 'Game.exe')], targets).size, 0);
  });

  // ── 記録（偽物の台帳） ─────────────────────────────────
  const rows = [];
  const repo = {
    linkHealthTargets: () => [
      { productRef: 1, kind: 'linked_existing', state: 'installed', executablePath: targets[0].executablePath, installPath: targets[0].installPath },
      { productRef: 3, kind: 'managed', state: 'broken', executablePath: targets[2].executablePath, installPath: targets[2].installPath }
    ],
    play: {
      start: (productRef, t0) => rows.push({ productRef, startedAt: t0, endedAt: t0 }) - 1,
      extend: (id, t1) => { rows[id].endedAt = Math.max(rows[id].endedAt, t1); },
      sessions: (ref) => rows.filter((r) => r.productRef === ref)
    }
  };
  const changes = [];
  const tracker = new PlayTracker({ repo, onChanged: (ref) => changes.push(ref) });
  const game = [proc(targets[0].executablePath)];
  const t0 = at(2026, 11, 19, 20);

  await test('「▶ 起動」で起動していないゲーム（アプリの外・DMM GAMES PLAYER の画面から起動）は数えない', async () => {
    assert.equal(tracker.active(), false, 'ふだんは何も見張らない');
    tracker.observe(game, t0 - H);
    assert.equal(tracker.isPlaying(1), false);
    assert.deepEqual(rows, []);
  });

  await test('起動したら見張り、見えたら起動した日時から数える。見えなくなったら終わり、次に起動するまでは数えない', async () => {
    tracker.arm(1, t0);
    assert.equal(tracker.active(), true);
    tracker.observe([], t0 + 5_000); // まだ起動の途中
    tracker.observe(game, t0 + 20_000);
    assert.equal(tracker.isPlaying(1), true);
    tracker.observe(game, t0 + 40_000);
    tracker.observe([], t0 + 60_000);
    assert.equal(tracker.isPlaying(1), false);
    assert.equal(tracker.active(), false, '終わったら見張るのもやめる');
    assert.deepEqual(rows, [{ productRef: 1, startedAt: t0, endedAt: t0 + 40_000 }], '起動した日時から、最後に見た日時まで');
    assert.deepEqual(changes, [1, 1], '遊び始め・終わりを知らせる');
    assert.equal(summarizePlay(rows, t0 + 60_000).totalMs, 40_000);
    tracker.observe(game, t0 + 80_000);
    assert.equal(rows.length, 1, '起動し直さずに見えても数えない');
  });

  await test('起動してもゲームが見えないまま（起動に失敗したなど）なら、しばらくして見張るのをやめる', async () => {
    tracker.arm(1, t0 + H);
    tracker.observe([], t0 + H + PLAY_ARM_MS + 1);
    assert.equal(tracker.active(), false);
    tracker.observe(game, t0 + H + PLAY_ARM_MS + 2);
    assert.equal(rows.length, 1);
  });

  await test('スリープなどで間が空いたら区切り、同じ起動のゲームが動いていれば数え直す。リンク切れのゲームは数えない', async () => {
    const t1 = t0 + 2 * H;
    tracker.arm(1, t1);
    tracker.observe(game, t1);
    tracker.observe(game, t1 + PLAY_GAP_MS + 1);
    assert.equal(rows.length, 3, '区切って新しい記録');
    assert.equal(rows[1].endedAt, t1, 'スリープの間は数えない');
    assert.equal(rows[2].startedAt, t1 + PLAY_GAP_MS + 1);
    assert.equal(tracker.isPlaying(1), true);
    tracker.arm(3, t1);
    tracker.observe([...game, proc(targets[2].executablePath)], t1 + PLAY_GAP_MS + 2);
    assert.equal(tracker.isPlaying(3), false);
    tracker.stopAll();
    assert.equal(tracker.isPlaying(1), false);
    assert.equal(tracker.active(), false);
  });

  // ── 内部ビューア（偽物の台帳） ─────────────────────────────
  const vrows = [];
  const vrepo = {
    play: {
      start: (productRef, t0, kind) => vrows.push({ productRef, startedAt: t0, endedAt: t0, kind }) - 1,
      extend: (id, t1) => { vrows[id].endedAt = Math.max(vrows[id].endedAt, t1); },
      finish: (id, t1) => { vrows[id].endedAt = Math.max(vrows[id].startedAt, t1); if (vrows[id].endedAt - vrows[id].startedAt < 1000) vrows[id].deleted = true; }
    }
  };
  const vchanges = [];
  const usage = new UsageRecorder({ repo: vrepo, onChanged: (ref) => vchanges.push(ref) });

  await test('内部ビューア: 使っている間は延ばし、やめたら終わる。放置で止めたときは最後に操作した時刻まで', async () => {
    usage.beat(7, 'view', t0);
    usage.beat(7, 'view', t0 + 20_000);
    assert.equal(usage.activeKind(7, t0 + 30_000), 'view');
    usage.beat(7, 'view', t0 + 40_000);
    usage.end(7, 'view', t0 + 25_000, t0 + 45_000); // 最後に操作したのは 25 秒
    assert.equal(usage.activeKind(7, t0 + 50_000), null);
    assert.deepEqual(vrows[0], { productRef: 7, startedAt: t0, endedAt: t0 + 25_000, kind: 'view' });
    assert.deepEqual(vchanges, [7, 7]);
    usage.end(7, 'view', t0 + 60_000, t0 + 60_000);
    assert.equal(vrows.length, 1, '終わったあとの end は何もしない');
  });

  await test('内部ビューア: 間が空いたら区切る。再生と閲覧は別に数える。終わりは今より後にしない。すぐ閉じたものは残さない', async () => {
    const t1 = t0 + H;
    usage.beat(8, 'listen', t1);
    usage.beat(8, 'listen', t1 + PLAY_GAP_MS + 1); // スリープのあと
    assert.equal(vrows.length, 3);
    assert.equal(vrows[1].endedAt, t1);
    usage.beat(8, 'view', t1 + PLAY_GAP_MS + 2);
    assert.equal(vrows.length, 4, '閲覧は別の記録');
    usage.end(8, 'listen', t1 + 10 * H, t1 + PLAY_GAP_MS + 5_000);
    assert.equal(vrows[2].endedAt, t1 + PLAY_GAP_MS + 5_000);
    usage.end(8, 'view', t1 + PLAY_GAP_MS + 2, t1 + PLAY_GAP_MS + 2);
    assert.equal(vrows[3].deleted, true, '開いてすぐ閉じた');
    assert.equal(usage.activeKind(8, t1 + PLAY_GAP_MS + 6_000), null);
    // 知らせが届かなくなった（ビューアが落ちたなど）ものは、いま使っているとは数えない
    usage.beat(9, 'watch', t1);
    assert.equal(usage.activeKind(9, t1 + PLAY_GAP_MS + 1), null);
    usage.stopAll();
  });

  await test('本物のプロセスの一覧を読める（このテストを動かしている node が入っている）', async () => {
    const me = path.basename(process.execPath).toLowerCase();
    const list = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('一覧が届かない')), 60_000);
      const watcher = new ProcessWatcher((processes) => {
        clearTimeout(timer);
        watcher.stop();
        resolve(processes);
      }, 1000);
      watcher.start();
    });
    assert.ok(list.length > 0);
    assert.ok(list.some((p) => p.name.toLowerCase() === me && p.path && p.path.toLowerCase() === process.execPath.toLowerCase()), `${me} が見つからない`);
    assert.ok(!list.some((p) => p.path && p.path.toLowerCase().startsWith(`${process.env.windir.toLowerCase()}\\`)), 'Windows のフォルダの中の exe は出さない');
  });
} finally {
  build.close();
}
console.log(`OK ${passed}`);
