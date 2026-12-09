/**
 * Inno Setup のインストーラから中身を取り出す部分（innounp の出力の読み取り・続きの .bin・見分け方・ツールの取得元）。
 *   node tools/test-inno-setup.mjs
 *
 * innounp を実際に動かす確かめは test-postprocess.js（SIMAERU_TEST_INNO にインストーラを指定したとき）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const root = path.join(import.meta.dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inno-setup-test-'));
const electronStub = path.join(work, 'electron-stub.cjs');
fs.writeFileSync(electronStub, 'module.exports = {};');
const build = (entry, name) => {
  const outfile = path.join(work, name);
  esbuild.buildSync({
    entryPoints: [path.join(root, entry)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['better-sqlite3'],
    alias: { '@shared': path.join(root, 'src', 'shared'), electron: electronStub },
    logLevel: 'error'
  });
  return require(outfile);
};

const { parseInnoListing, innoSlices, looksLikeInnoSetup, fitsBesideFolders } = build('src/main/archive/innoSetup.ts', 'innoSetup.cjs');
const { TOOL_SPECS } = build('src/main/tools/toolInstaller.ts', 'toolInstaller.cjs');

try {
  // ── innounp -v の一覧 ──
  const listing = parseInnoListing(
    [
      'Inno Setup archive:           apt286_setup.exe',
      'Inno Setup version detected:  6.4.3 (Unicode)',
      '',
      'Size        Date/Time            Filename',
      '-------------------------------------------------',
      '   3823104  2025-07-24 03:00     {app}\\game.exe',
      '       212  2025-07-24 03:00     {app}\\bgm.xp3.sig',
      '     81920  2025-07-24 03:00     {app}\\plugin\\addFont.dll',
      '       837  2025-07-24 03:00     {app}\\ファイル破損チェックツール.ini',
      '    120000  2025-07-24 03:00     {fonts}\\gothic.ttf',
      '      5000  2025-07-24 03:00     {tmp}\\helper.dll',
      '     10407  2026-11-30 18:53     install_script.iss',
      '-------------------------------------------------'
    ].join('\r\n')
  );
  assert.equal(listing.version, '6.4.3 (Unicode)');
  assert.deepEqual(
    listing.app,
    [
      { path: 'game.exe', size: 3823104 },
      { path: 'bgm.xp3.sig', size: 212 },
      { path: 'plugin/addFont.dll', size: 81920 },
      { path: 'ファイル破損チェックツール.ini', size: 837 }
    ],
    'インストール先（{app}）のファイルだけを、{app}\\ を除いた形で拾う'
  );
  assert.equal(listing.outside, 2, 'インストール先の外（フォント・一時ファイル）は数だけ。install_script.iss は数えない');
  assert.deepEqual(parseInnoListing('').app, []);

  // ── 続きの .bin ──
  assert.deepEqual(
    innoSlices('D:\\x\\Apt286_setup.exe', ['apt286_setup-1.bin', 'APT286_SETUP-2.BIN', 'apt286_setup-1a.bin', 'apt286_setup.bin', 'other-1.bin', 'apt286_setup-1.txt', 'readme.txt']),
    ['apt286_setup-1.bin', 'APT286_SETUP-2.BIN', 'apt286_setup-1a.bin'],
    '同じ名前の -N.bin / -Na.bin だけ（大文字小文字は問わない）'
  );

  // ── パッチなどのフォルダが並んでいるとき ──
  const game = [{ path: 'game.exe', size: 1 }, { path: 'Data/a.dat', size: 1 }];
  assert.equal(fitsBesideFolders(game, ['Game_Patch_v1.05']), true, '本体を入れるインストーラ');
  assert.equal(fitsBesideFolders(game, ['data']), false, '同じ名前のフォルダがある');
  assert.equal(fitsBesideFolders([{ path: 'Data/a.dat', size: 1 }], ['extra']), false, 'exe が無い（パッチ）');

  // ── 見出しで見分ける（読み込みの区切りをまたいでも見つける） ──
  const sig = Buffer.from('Inno Setup Setup Data (6.4.3)', 'latin1');
  const across = path.join(work, 'across.exe');
  const body = Buffer.alloc(3 * 1024 * 1024, 0x90);
  sig.copy(body, 1024 * 1024 - 7);
  fs.writeFileSync(across, body);
  assert.equal(await looksLikeInnoSetup(across), true, '1 MB の区切りをまたぐ見出し');
  const plain = path.join(work, 'plain.exe');
  fs.writeFileSync(plain, Buffer.concat([Buffer.from('MZ'), Buffer.alloc(2 * 1024 * 1024, 0x41), Buffer.from('Inno Setup Messages (6.4.0)', 'latin1')]));
  assert.equal(await looksLikeInnoSetup(plain), false, 'ほかの文字列（Messages）では当たらない');
  assert.equal(await looksLikeInnoSetup(path.join(work, 'missing.exe')), false, '無いファイルは false');

  // ── 取得元: コンソール版の zip を選び、版は本文から取る ──
  const spec = TOOL_SPECS.innounp;
  const release = {
    tag_name: 'ui_2_2_14',
    body: '- **Inno Setup Unpacker - Windows GUI v 2.2.14**\r\n- **Inno Unpacker console version 2.71.4** suitable for setups made with Inno Setup up to version 7.1.1',
    assets: [
      { name: 'InnoUnpacker-setup.exe', size: 4336905, browser_download_url: 'x', digest: 'sha256:a' },
      { name: 'innounp-2.zip', size: 621366, browser_download_url: 'y', digest: 'sha256:b' }
    ]
  };
  const picked = spec.pick(release.assets);
  assert.deepEqual(picked.map((a) => a.name), ['innounp-2.zip'], 'GUI のインストーラは取らない');
  assert.equal(spec.version(release, picked), '2.71.4');
  assert.equal(spec.version({ ...release, body: '' }, picked), 'ui_2_2_14', '本文に版が無ければリリースの名前');
  assert.deepEqual(spec.expect, ['innounp.exe']);

  console.log('ok test-inno-setup');
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
