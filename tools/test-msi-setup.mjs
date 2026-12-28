/**
 * Windows Installer（.msi）から中身を取り出す部分（表の読み取り・置き場所の決め方・一緒に片付けるもの）。
 *   node tools/test-msi-setup.mjs
 *
 * 7-Zip を実際に動かす確かめは test-postprocess.js（SIMAERU_TEST_MSI にインストーラのフォルダを指定したとき）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.join(import.meta.dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'msi-setup-test-'));
const outfile = path.join(work, 'msiSetup.cjs');
require('esbuild').buildSync({
  entryPoints: [path.join(root, 'src/main/archive/msiSetup.ts')],
  outfile, bundle: true, platform: 'node', format: 'cjs', logLevel: 'error',
  alias: { '@shared': path.join(root, 'src', 'shared') }
});
const { parseStringPool, readMsiTables, planMsi, isBootstrapper, autorunTarget, msiLeftovers, TABLES } = require(outfile);

/** 表 → .msi の中のストリーム（本物と同じ並び）。defs: { 表: [[列名, 's' | 2 | 4], …] } */
function encode(defs, data, { wide = false, longString = null } = {}) {
  const strings = [''];
  const id = (s) => {
    if (s === null || s === '') return 0;
    let i = strings.indexOf(s);
    if (i < 0) i = strings.push(s) - 1;
    return i;
  };
  if (longString) id(longString);
  const table = (cols, rows) =>
    Buffer.concat(
      cols.flatMap(([, type], c) =>
        rows.map((row) => {
          const v = row[c];
          const b = Buffer.alloc(type === 's' ? (wide ? 3 : 2) : type);
          b.writeUIntLE(type === 's' ? id(v) : v === null ? 0 : v + (type === 4 ? 0x80000000 : 0x8000), 0, b.length);
          return b;
        })
      )
    );
  const streams = {};
  for (const [name, rows] of Object.entries(data)) streams[`!${name}`] = table(defs[name], rows);
  // 列の一覧は、わざと列の番号の逆順に入れる（番号で並べ直していること）
  const columns = Object.entries(defs).flatMap(([t, cols]) =>
    cols.map(([n, type], i) => [t, i + 1, n, (type === 's' ? 0x0d48 : type === 4 ? 0x0104 : 0x0502)]).reverse()
  );
  streams['!_Columns'] = table([['Table', 's'], ['Number', 2], ['Name', 's'], ['Type', 2]], columns);
  const sjis = (s) => (/^[\x00-\x7f]*$/.test(s) ? Buffer.from(s, 'latin1') : Buffer.from([0x90, 0xe7, 0x89, 0xc4])); // 「千夏」だけ使う
  const pool = [Buffer.from([0xa4, 0x03, 0, wide ? 0x80 : 0])];
  const bytes = strings.slice(1).map(sjis);
  for (const b of bytes) {
    const e = Buffer.alloc(b.length > 0xffff ? 8 : 4);
    if (b.length > 0xffff) {
      e.writeUInt16LE(1, 2);
      e.writeUInt32LE(b.length, 4);
    } else {
      e.writeUInt16LE(b.length, 0);
      e.writeUInt16LE(1, 2);
    }
    pool.push(e);
  }
  streams['!_StringPool'] = Buffer.concat(pool);
  streams['!_StringData'] = Buffer.concat(bytes);
  return (name) => Promise.resolve(streams[name] ?? Buffer.alloc(0));
}

const DEFS = {
  File: [['File', 's'], ['Component_', 's'], ['FileName', 's'], ['FileSize', 4], ['Attributes', 2], ['Sequence', 2]],
  Component: [['Component', 's'], ['Directory_', 's']],
  Directory: [['Directory', 's'], ['Directory_Parent', 's'], ['DefaultDir', 's']],
  Media: [['DiskId', 2], ['LastSequence', 2], ['Cabinet', 's']],
  IniFile: [['IniFile', 's']]
};
const plan = async (data, opts) => planMsi(await readMsiTables(encode(DEFS, data, opts), TABLES));
const paths = (l) => l && l.app.map((e) => e.path).sort();

try {
  // ── Program Files の下の INSTALLDIR、CAB は隣（InstallShield） ──
  const shield = {
    Directory: [
      ['TARGETDIR', null, 'SourceDir'],
      ['ProgramFilesFolder', 'TARGETDIR', '.:PROGRA~1|program files'],
      ['SystemFolder', 'TARGETDIR', '.:System32'],
      ['INSTALLDIR', 'ProgramFilesFolder', 'GAME~1|Game Win'],
      ['SUB', 'INSTALLDIR', 'plugin']
    ],
    Component: [['main', 'INSTALLDIR'], ['sub', 'SUB'], ['sys', 'SystemFolder']],
    File: [
      ['F1_game.exe', 'main', 'GAME~1.EXE|GameWin.exe', 393216, 0x4000, 1],
      ['F2_data.img', 'main', 'data.img', 1073678336, 0x4000, 2],
      ['F3_x', 'sub', 'x.dll', 5, null, 3],
      ['F4_s', 'sys', 'y.dll', 5, null, 4]
    ],
    Media: [[1, 4, 'Data.Cab']]
  };
  const a = await plan(shield);
  assert.deepEqual(paths(a), ['GameWin.exe', 'data.img', 'plugin/x.dll'], '長い名前で、インストール先からの相対パスになる');
  assert.equal(a.outside, 1, 'システムフォルダのものは数だけ');
  assert.deepEqual(a.cabinets, [{ name: 'Data.Cab', embedded: false }]);
  assert.equal(a.app.find((e) => e.key === 'F2_data.img').size, 1073678336, '4 バイトの数');

  // ── TARGETDIR がインストール先、CAB は中（Visual Studio）。日本語の名前 ──
  const studio = {
    Directory: [['TARGETDIR', null, 'SourceDir'], ['_D', 'TARGETDIR', 'DATA|data'], ['_A', '_D', 'A|a'], ['DesktopFolder', 'TARGETDIR', '.:Desktop']],
    Component: [['c0', 'TARGETDIR'], ['c1', '_A']],
    File: [['_1', 'c0', 'G.EXE|千夏', 10, 0x205, 1], ['_2', 'c1', 'A01|A01', 20, 0x205, 2]],
    Media: [[1, 2, '#_CAB']]
  };
  const b = await plan(studio);
  assert.deepEqual(paths(b), ['data/a/A01', '千夏'], 'フォルダを戻し、Shift_JIS を読む');
  assert.deepEqual(b.cabinets, [{ name: '_CAB', embedded: true }]);
  assert.deepEqual(paths(await plan(studio, { wide: true })), ['data/a/A01', '千夏'], '文字列の番号が 3 バイト');
  assert.deepEqual(paths(await plan(studio, { longString: 'x'.repeat(70000) })), ['data/a/A01', '千夏'], '64 KB を超える文字列があってもずれない');

  // ── 名前の決まりが無いとき: 共通のフォルダまでをインストール先とみなす ──
  const nested = {
    ...shield,
    Directory: [
      ['TARGETDIR', null, 'SourceDir'], ['ProgramFilesFolder', 'TARGETDIR', '.'],
      ['Maker', 'ProgramFilesFolder', 'Maker'], ['Game', 'Maker', 'Game'], ['SUB', 'Game', 'plugin']
    ],
    Component: [['main', 'Game'], ['sub', 'SUB']],
    File: shield.File.slice(0, 3)
  };
  assert.deepEqual(paths(await plan(nested)), ['GameWin.exe', 'data.img', 'plugin/x.dll']);

  // ── 触らないもの ──
  const refuse = async (label, change) => assert.equal(await plan({ ...studio, ...change }), null, label);
  await refuse('外へ出る名前', { Directory: [['TARGETDIR', null, 'SourceDir'], ['_D', 'TARGETDIR', '..'], ['_A', '_D', 'a']] });
  await refuse('区切りを含む名前', { File: [['_1', 'c0', 'a\\..\\..\\b.exe', 1, null, 1]] });
  await refuse('ドライブを指す名前', { File: [['_1', 'c0', 'C:evil.exe', 1, null, 1]] });
  await refuse('フォルダの輪', { Directory: [['TARGETDIR', null, 'SourceDir'], ['_D', '_A', 'd'], ['_A', '_D', 'a']] });
  await refuse('同じ場所に2つ（条件で入れ分ける）', { File: [['_1', 'c0', 'a.exe', 1, null, 1], ['_2', 'c0', 'A.EXE', 1, null, 2]] });
  await refuse('識別子が大文字小文字だけ違う', { File: [['_a', 'c0', 'a.exe', 1, null, 1], ['_A', 'c0', 'b.exe', 1, null, 2]] });
  // File 表の識別子は、CAB から出したファイルを探すパスになる
  const accepted = [];
  for (const key of ['..\\..\\x.exe', '../x.exe', 'a\\b', 'a/b', '\\x.exe', 'C:x.exe', 'C:\\x.exe', '\\\\host\\share\\x', '..', '.', 'x.', '']) {
    if ((await plan({ ...studio, File: [[key, 'c0', 'a.exe', 1, null, 1]] })) !== null) accepted.push(key);
  }
  assert.deepEqual(accepted, [], '識別子が作業フォルダの外を指す');
  // 取り出しの作業に使う名前（dest/.msi・.streams・.streams.txt）
  const clash = [];
  for (const name of ['.msi', '.MSI', '.streams', '.streams.txt']) {
    if ((await plan({ ...studio, File: [['_1', 'c0', name, 1, null, 1]] })) !== null) clash.push(name);
    const Directory = [['TARGETDIR', null, 'SourceDir'], ['_D', 'TARGETDIR', name], ['_A', '_D', 'a']];
    if ((await plan({ ...studio, Directory })) !== null) clash.push(`${name}/`);
  }
  assert.deepEqual(clash, [], '作業用のフォルダと混ざる名前');
  assert.deepEqual(paths(await plan({ ...studio, File: [['F1_x.msi', 'c0', 'x.msi', 1, null, 1]] })), ['x.msi'], 'ふつうの識別子と名前は通す');
  await refuse('圧縮されていないファイル', { File: [['_1', 'c0', 'a.exe', 1, 0x2000, 1]] });
  await refuse('設定ファイルを書く', { IniFile: [['ini']] });
  await refuse('CAB の名前が外を指す', { Media: [[1, 1, '..\\x.cab']] });
  await refuse('CAB が無い', { Media: [[1, 1, null]] });
  assert.throws(() => parseStringPool(Buffer.from([0xa4, 3, 0, 0, 9, 0, 1, 0]), Buffer.from('abc')), '長さが中身を超える');
  await assert.rejects(readMsiTables(() => Promise.resolve(Buffer.alloc(0)), TABLES), '.msi でないもの');

  // ── 一緒に入っているもの ──
  for (const n of ['setup.exe', 'InstMsiW.exe', 'dxsetup.exe', 'vcredist_x86.exe', 'dotnetfx35.exe']) assert.equal(isBootstrapper(n), true, n);
  for (const n of ['game.exe', 'setup_config.exe', 'InterludeWin.exe']) assert.equal(isBootstrapper(n), false, n);
  assert.equal(autorunTarget('[autorun]\r\nopen = MenuInst.exe\r\nicon = icon.ico\r\n'), 'MenuInst.exe');
  assert.equal(autorunTarget('[autorun]\r\nopen="Menu Inst.exe" /x\r\n'), 'Menu Inst.exe');
  assert.equal(autorunTarget('[autorun]\r\nopen=..\\x\\evil.exe\r\n'), null, 'ほかのフォルダは見ない');
  assert.deepEqual(
    msiLeftovers('D:\\x\\Game.msi', a, ['AUTORUN.INF', 'Data.Cab', 'Game.msi', 'MenuInst.exe', 'Setup.exe', 'setup.ini', 'icon.ico', 'readme.txt', 'other.cab'], 'MenuInst.exe'),
    ['AUTORUN.INF', 'Data.Cab', 'Game.msi', 'MenuInst.exe', 'Setup.exe', 'setup.ini'],
    'インストーラの側だけを片付け、ほかは残す'
  );
  console.log('ok test-msi-setup');
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
