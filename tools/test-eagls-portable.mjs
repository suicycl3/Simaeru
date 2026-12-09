/**
 * EAGLS の作品を、インストーラを実行せずに起動できるようにする準備（src/main/install/eaglsPortable.ts）。
 *   node tools/test-eagls-portable.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const root = path.resolve(import.meta.dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'eagls-test-'));
const outfile = path.join(work, 'eaglsPortable.cjs');
esbuild.buildSync({
  entryPoints: [path.join(root, 'src/main/install/eaglsPortable.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  logLevel: 'silent'
});
const { prepareEagls } = require(outfile);

// Shift_JIS の「あ」。書き換えても他のバイトが変わらないことを見る
const SJIS = Buffer.from([0x82, 0xa0]);
const config = Buffer.concat([Buffer.from('[WindowState]\r\nWindowTitle='), SJIS, Buffer.from('\r\n[SystemState]\r\nEnableRegister=1\r\nErrorLog=0\r\n')]);
const installIni = [
  '[Software Data]',
  'MainProgram=GAME.EXE',
  'SourceFolder=GAMEDL\\',
  '[MinimumCopyFileDst]',
  'file00=wave\\BGM01.wav',
  'file01=EAGLS.dll',
  'file02=..\\outside.txt',
  '[MinimumCopyFileSrcHigh]',
  'file00=wave\\44\\BGM01.wav',
  'file01=EAGLS.dll',
  'file02=wave\\44\\BGM01.wav',
  ''
].join('\r\n');

function make(name, { withInstallIni = true, folder = 'GAMEDL' } = {}) {
  const base = path.join(work, name);
  const dir = path.join(base, folder);
  fs.mkdirSync(path.join(dir, 'WAVE', '44'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'WAVE', '44', 'bgm01.wav'), 'bgm');
  fs.writeFileSync(path.join(dir, 'EAGLS.INI'), config);
  fs.writeFileSync(path.join(dir, 'Game.exe'), 'MZ');
  if (withInstallIni) fs.writeFileSync(path.join(base, 'Inst.ini'), installIni);
  return { base, dir, exe: path.join(dir, 'Game.exe') };
}

try {
  const game = make('dist');
  assert.equal(await prepareEagls(game.exe), true);
  const after = fs.readFileSync(path.join(game.dir, 'EAGLS.INI'));
  assert.deepEqual(after, Buffer.from(config.toString('latin1').replace('EnableRegister=1', 'EnableRegister=0'), 'latin1'));
  assert.deepEqual(fs.readFileSync(path.join(game.dir, 'EAGLS.INI.orig')), config, '元の設定を残す');
  assert.equal(fs.readFileSync(path.join(game.dir, 'wave', 'BGM01.wav'), 'utf8'), 'bgm');
  assert.equal(fs.existsSync(path.join(game.base, 'outside.txt')), false, 'フォルダの外には書かない');
  assert.equal(await prepareEagls(game.exe), false, '2回目は何もしない');

  const installed = make('installed', { withInstallIni: false });
  assert.equal(await prepareEagls(installed.exe), false, 'インストーラで入れた先は触らない');
  assert.deepEqual(fs.readFileSync(path.join(installed.dir, 'EAGLS.INI')), config);

  const other = make('other', { folder: 'ELSE' });
  assert.equal(await prepareEagls(other.exe), false, 'Inst.ini の指すフォルダでなければ触らない');

  console.log('ok test-eagls-portable');
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
