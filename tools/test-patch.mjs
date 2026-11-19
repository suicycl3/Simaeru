/**
 * 追加パッチ・DLC を本体に当てる（src/shared/patchRules.ts・src/main/patch/patchService.ts）。
 *   node tools/test-patch.mjs
 * 一時フォルダに本体とパッチの見本を作って、当てる・元に戻す・当て直すを確かめる。exe は起動しない。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testBuild } from './test-support.mjs';

const build = testBuild();
let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
};

const { looksLikePatch, baseTitleOf, rankPatchBases, planPatch } = build.load('src/shared/patchRules.ts');
const service = build.load('src/main/patch/patchService.ts');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-test-'));
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (file) => fs.readFileSync(file, 'utf8');

const game = (id, title, maker, extra = {}) => ({ id, title, maker, description: null, category: 'doujin', workType: 'game', ...extra });
// 実際の作品と同じ形（タイトル・サークル。説明文は頭だけ）
const monicaPatch = game(3266, '【追加パッチ】寝取られ新妻モニカ+～ツンデレな奥さんのHなお仕事～', 'あせろら', { description: 'こちらは「寝取られ新妻モニカ～ツンデレな奥さんのHなお仕事～」\n\nの追加パッチになります。' });
const monica = game(1480, '寝取られ新妻モニカ〜ツンデレな奥さんのHなお仕事〜', 'あせろら');
const smaPatch = game(3745, '小悪魔スマホ  〜  ヒロイン＆おねだり追加パワーアップパッチ', 'サークル冥魅亭', { description: '本製品は「小悪魔スマホ」のDLCです。\n\nご利用には本体の購入が必要となります' });
const sma = game(2236, '小悪魔スマホ 〜 美人エロ姉妹とボクのイチャイチャハーレム', 'サークル冥魅亭');
const others = [game(10, '寝取られ勇者の冒険', 'ほかのサークル'), game(11, 'スマホの小悪魔', 'ほかのサークル'), game(12, 'まったく別のゲーム', 'あせろら')];

try {
  await test('追加パッチ・DLC を見分ける（タイトル・説明文）。ゲームでない作品・ふつうのゲームは外す', async () => {
    assert.equal(looksLikePatch(monicaPatch), true);
    assert.equal(looksLikePatch(smaPatch), true);
    assert.equal(looksLikePatch(game(1, 'ふつうのゲーム', null, { description: '本体のみで遊べます' })), false);
    assert.equal(looksLikePatch(game(2, '体験版', null, { description: '単体では動作しません' })), true, '説明文でも分かる');
    assert.equal(looksLikePatch(game(3, '修正パッチ付きCG集', null, { workType: 'cg', category: 'doujin' })), false, 'ゲームでない');
    // 本体の説明にある、パッチへの言及は拾わない（d_198813 の説明文の形）
    assert.equal(looksLikePatch({ ...monica, description: 'ウディタのバージョンを 3 に更新しました。\n\nこれにより、今までの修正パッチは適用できなくなりましたので、' }), false);
    assert.equal(looksLikePatch(game(4, 'アフターストーリー', null, { description: '「本編」をご購入いただいた方のみ、ご利用いただけるパッチとなります。\n単体では起動しませんのでご注意ください。' })), true);
    // パッチを当て終えた完全版は、それだけで遊べる
    assert.equal(looksLikePatch(game(5, 'お嬢様と憐れな（こ）執事【下着アペンドパッチ適用済み】', null)), false);
    assert.equal(looksLikePatch(game(6, 'まいてつ 全部入り パッチ特典セット', null)), false);
  });

  await test('本体の名前を取り出す', async () => {
    assert.equal(baseTitleOf(monicaPatch.title), '寝取られ新妻モニカ～ツンデレな奥さんのHなお仕事～');
    assert.equal(baseTitleOf(smaPatch.title), '小悪魔スマホ');
    assert.equal(baseTitleOf('ゲームA DLC'), 'ゲームA');
    assert.equal(baseTitleOf('ゲームB - 追加シナリオパッチ'), 'ゲームB');
  });

  await test('本体の候補: サイトをまたいで近い順。パッチ自身・ほかのパッチは出さない', async () => {
    const all = [monicaPatch, monica, smaPatch, sma, ...others];
    assert.equal(rankPatchBases(monicaPatch, all)[0].id, monica.id);
    assert.equal(rankPatchBases(smaPatch, all)[0].id, sma.id);
    const ids = rankPatchBases(smaPatch, all).map((p) => p.id);
    assert.ok(!ids.includes(smaPatch.id) && !ids.includes(monicaPatch.id));
    assert.ok(rankPatchBases(monicaPatch, all)[0].score >= 0.8, '同じ名前・同じサークルは ★近い');
  });

  await test('重ねる型: パッチの中の包みのフォルダを外して、本体の場所に重ねる。説明書・セーブは重ねない', async () => {
    const base = { files: ['Game.exe', 'Data/BasicData/CDataBase.dat', 'Data/Picture/a.png', 'readme.txt', 'Save/SaveData01.sav'], dirs: ['Data', 'Data/BasicData', 'Data/Picture', 'Save'] };
    const patch = [
      { rel: 'モニカ+パッチ/Data/BasicData/CDataBase.dat', size: 10 },
      { rel: 'モニカ+パッチ/Data/Picture/new.png', size: 20 },
      { rel: 'モニカ+パッチ/Game.exe', size: 30 },
      { rel: 'モニカ+パッチ/readme.txt', size: 1 },
      { rel: 'モニカ+パッチ/Save/SaveData99.sav', size: 2 },
      { rel: 'はじめにお読みください.txt', size: 1 }
    ];
    const plan = planPatch(patch, base);
    assert.equal(plan.kind, 'overlay');
    assert.equal(plan.from, 'モニカ+パッチ');
    assert.deepEqual(plan.items.map((i) => [i.target, i.replaces]), [['Data/BasicData/CDataBase.dat', true], ['Data/Picture/new.png', false], ['Game.exe', true]]);
    assert.deepEqual(plan.skipped.sort(), ['はじめにお読みください.txt', 'モニカ+パッチ/Save/SaveData99.sav', 'モニカ+パッチ/readme.txt'].sort());
    // 前に決めた起点があれば、それを使う
    assert.equal(planPatch(patch, base, 'モニカ+パッチ').kind, 'overlay');
    assert.equal(planPatch(patch, base, 'ちがう').kind, 'exe', '起点が合わなければ重ねない（exe は Game.exe しかないので exe 型と見る）');
  });

  await test('exe 型: アップデータの exe と説明の画像だけ（d_826756 の形）。おまけのセーブは数えない', async () => {
    const base = { files: ['Game.exe', 'save/file1.rmmzsave', 'www/data/Map001.json'], dirs: ['save', 'www', 'www/data'] };
    const patch = [
      { rel: '小悪魔スマホアップデートパッチ/fm001_patchall_1_00_08a_to_2_0_00.exe', size: 3598570733 },
      { rel: '小悪魔スマホアップデートパッチ/アップデートパッチの使い方.png', size: 453488 },
      { rel: '全エッチシーン解放セーブファイル/save/file19.rmmzsave', size: 23953 },
      { rel: '全エッチシーン解放セーブファイル/save/global.rmmzsave', size: 781 },
      { rel: '全エッチシーン解放セーブファイル/適用の仕方.txt', size: 197 }
    ];
    const plan = planPatch(patch, base);
    assert.equal(plan.kind, 'exe');
    assert.equal(plan.exe, '小悪魔スマホアップデートパッチ/fm001_patchall_1_00_08a_to_2_0_00.exe');
  });

  await test('当て方が分からないもの（本体と重ならず、exe も無い）', async () => {
    assert.equal(planPatch([{ rel: 'おまけ/壁紙.png', size: 1 }], { files: ['Game.exe'], dirs: ['Data'] }).kind, 'unknown');
  });

  // ── 実際のファイルで当てる・元に戻す ─────────────────────────
  const baseDir = path.join(work, '本体', 'd_198813');
  const patchDir = path.join(work, 'パッチ', 'RJ411830');
  write(path.join(baseDir, 'Game.exe'), 'game v1');
  write(path.join(baseDir, 'Data', 'BasicData', 'CDataBase.dat'), 'db v1');
  write(path.join(baseDir, 'Data', 'Picture', 'a.png'), 'a');
  write(path.join(baseDir, 'Save', 'SaveData01.sav'), 'my save');
  write(path.join(patchDir, 'モニカ+パッチ', 'Data', 'BasicData', 'CDataBase.dat'), 'db v2 (patched)');
  write(path.join(patchDir, 'モニカ+パッチ', 'Data', 'Picture', 'new.png'), 'new picture');
  write(path.join(patchDir, 'モニカ+パッチ', 'Save', 'SaveData01.sav'), 'patch save');
  write(path.join(patchDir, 'モニカ+パッチ', 'readme.txt'), 'readme');

  // 台帳の代わり（本体・パッチの展開したフォルダと、紐付け）
  let link = { patchRef: 2, baseRef: 1, kind: null, fromRel: null, appliedAt: null, appliedTo: null, manifest: [], backupDir: null, linkedAt: 0 };
  const repo = {
    getProduct: () => ({ installation: null }),
    localFiles: (ref) => [{ path: ref === 1 ? path.dirname(baseDir) : patchDir, kind: 'folder', missingAt: null }],
    patchLinks: {
      get: (ref) => (ref === 2 ? link : null),
      forBase: (ref) => (ref === 1 ? [link] : []),
      markApplied: (_ref, input) => { link = { ...link, kind: input.kind, fromRel: input.fromRel, appliedAt: Date.now(), appliedTo: input.appliedTo, manifest: input.manifest, backupDir: input.backupDir }; },
      markUndone: () => { link = { ...link, appliedAt: null, appliedTo: null, manifest: [], backupDir: null }; }
    }
  };
  const backupRoot = path.join(work, 'userData', 'patch-backups');

  await test('本体のフォルダ: 展開したフォルダの中がフォルダ1つだけなら、その中', async () => {
    assert.equal(await service.baseRootOf(repo, 1), baseDir);
    assert.equal(await service.patchRootOf(repo, 2), patchDir);
  });

  await test('当てる: 置き換えるファイルは退避してから上書きし、新しいファイルを足す。セーブ・説明書には触らない', async () => {
    assert.equal(await service.applyOverlayLink(repo, link, backupRoot), 2);
    assert.equal(read(path.join(baseDir, 'Data', 'BasicData', 'CDataBase.dat')), 'db v2 (patched)');
    assert.equal(read(path.join(baseDir, 'Data', 'Picture', 'new.png')), 'new picture');
    assert.equal(read(path.join(baseDir, 'Save', 'SaveData01.sav')), 'my save');
    assert.equal(fs.existsSync(path.join(baseDir, 'readme.txt')), false);
    assert.equal(read(path.join(link.backupDir, 'Data', 'BasicData', 'CDataBase.dat')), 'db v1', '退避はアプリのデータフォルダへ');
    assert.ok(link.backupDir.startsWith(backupRoot));
    assert.equal(link.kind, 'overlay');
    assert.equal(link.fromRel, 'モニカ+パッチ');
    assert.equal(await service.applyOverlayLink(repo, link, backupRoot), 0, 'もう当たっていれば何もしない');
  });

  await test('本体を展開し直して外れたら、自動で当て直す（古い退避は捨てる）', async () => {
    const oldBackup = link.backupDir;
    fs.rmSync(baseDir, { recursive: true });
    write(path.join(baseDir, 'Game.exe'), 'game v1');
    write(path.join(baseDir, 'Data', 'BasicData', 'CDataBase.dat'), 'db v1');
    write(path.join(baseDir, 'Data', 'Picture', 'a.png'), 'a');
    write(path.join(baseDir, 'Save', 'SaveData01.sav'), 'my save');
    const redone = await service.reapplyAfterExtract(repo, 1, backupRoot);
    assert.equal(redone.length, 1);
    assert.equal(read(path.join(baseDir, 'Data', 'BasicData', 'CDataBase.dat')), 'db v2 (patched)');
    assert.equal(fs.existsSync(oldBackup), false);
    assert.equal((await service.reapplyAfterExtract(repo, 2, backupRoot)).length, 0, '当たっていれば当て直さない');
  });

  await test('元に戻す: 足したファイルを消し、置き換えたファイルを戻す。退避先も片付ける', async () => {
    const backup = link.backupDir;
    await service.undoOverlay(link.manifest, link.appliedTo, link.backupDir);
    repo.patchLinks.markUndone();
    assert.equal(read(path.join(baseDir, 'Data', 'BasicData', 'CDataBase.dat')), 'db v1');
    assert.equal(fs.existsSync(path.join(baseDir, 'Data', 'Picture', 'new.png')), false);
    assert.equal(read(path.join(baseDir, 'Data', 'Picture', 'a.png')), 'a');
    assert.equal(fs.existsSync(backup), false);
    assert.equal((await service.reapplyAfterExtract(repo, 1, backupRoot)).length, 0, '「元に戻す」で外したものは当て直さない');
  });

  await test('本体のフォルダの外を指すファイルは当てない。途中で失敗したら、当てたぶんを戻す', async () => {
    const items = [
      { rel: 'モニカ+パッチ/Data/BasicData/CDataBase.dat', target: 'Data/BasicData/CDataBase.dat', size: 15, replaces: true },
      { rel: 'x', target: '../外.txt', size: 1, replaces: false }
    ];
    await assert.rejects(service.applyOverlay(items, patchDir, baseDir, path.join(backupRoot, 'fail')), /本体のフォルダの外/);
    assert.equal(read(path.join(baseDir, 'Data', 'BasicData', 'CDataBase.dat')), 'db v1', '1つ目も戻っている');
    assert.equal(fs.existsSync(path.join(path.dirname(baseDir), '外.txt')), false);
  });

  await test('exe 型: アップデータの前後で変わったファイルを数える。セーブは前に写しておく', async () => {
    const before = await service.snapshot(baseDir);
    await new Promise((r) => setTimeout(r, 20));
    write(path.join(baseDir, 'Data', 'BasicData', 'CDataBase.dat'), 'db v3 from updater');
    write(path.join(baseDir, 'Data', 'BasicData', 'CDataBase.dat.old'), 'db v1');
    const changed = service.changedFiles(before, await service.snapshot(baseDir)).sort();
    assert.deepEqual(changed, ['Data/BasicData/CDataBase.dat', 'Data/BasicData/CDataBase.dat.old']);
    const saves = await service.backupSaves(baseDir, path.join(work, 'save-backup'));
    assert.equal(saves, 1);
    assert.equal(read(path.join(work, 'save-backup', 'Save', 'SaveData01.sav')), 'my save');
  });
} finally {
  fs.rmSync(work, { recursive: true, force: true });
  build.close();
}
console.log(`OK ${passed}`);
