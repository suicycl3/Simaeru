/**
 * 導入済みプログラムのアンインストール（src/main/install/uninstall.ts）。
 *   node tools/test-uninstall.mjs
 * 実物の確認は、HKCU に一時的な Uninstall キー（設定のアプリ一覧には出ない SystemComponent=1）を作り、
 * reg.exe・cmd.exe を「アンインストーラ」にして確かめる。作ったキーは最後に必ず消す。ほかのソフトには触らない。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { testBuild } from './test-support.mjs';

const build = testBuild();
let passed = 0;
const test = async (name, fn) => {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
};

const { parseUninstallCommand, isUninstallKey, isRunnableUninstaller, readUninstallEntry, runUninstaller } = build.load('src/main/install/uninstall.ts');
const sys32 = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32`;
const keyName = `SimaeruUninstallTest-${process.pid}`;
const key = `HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${keyName}`;
const reg = (...args) => spawnSync(`${sys32}\\reg.exe`, args, { windowsHide: true, encoding: 'utf8' });
const makeKey = (command) => {
  assert.equal(reg('add', key, '/v', 'DisplayName', '/d', 'テスト用のソフト', '/f').status, 0);
  assert.equal(reg('add', key, '/v', 'SystemComponent', '/t', 'REG_DWORD', '/d', '1', '/f').status, 0);
  assert.equal(reg('add', key, '/v', 'UninstallString', '/d', command, '/f').status, 0);
};
const keyExists = () => reg('query', key).status === 0;

try {
  await test('UninstallString を、起動するファイルと引数に分ける', async () => {
    assert.deepEqual(parseUninstallCommand('"D:\\Game\\lilim\\鳳凰戦姫 舞夢\\unins000.exe"'), { file: 'D:\\Game\\lilim\\鳳凰戦姫 舞夢\\unins000.exe', args: '' });
    assert.deepEqual(parseUninstallCommand('"C:\\x\\uninst.exe" /S _?=C:\\x'), { file: 'C:\\x\\uninst.exe', args: '/S _?=C:\\x' });
    assert.deepEqual(parseUninstallCommand('C:\\Program Files\\Game A\\uninstall.exe /log'), { file: 'C:\\Program Files\\Game A\\uninstall.exe', args: '/log' });
    assert.deepEqual(parseUninstallCommand('MsiExec.exe /X{12345678-1234-1234-1234-123456789012}'), { file: 'MsiExec.exe', args: '/X{12345678-1234-1234-1234-123456789012}' });
    assert.equal(parseUninstallCommand(''), null);
    assert.equal(parseUninstallCommand(null), null);
    assert.equal(parseUninstallCommand('rundll32 something'), null, 'exe でないものは起動しない');
  });

  await test('受け付けるのは Uninstall キーと、実在するアンインストーラ（または Windows Installer）だけ', async () => {
    assert.equal(isUninstallKey('HKEY_LOCAL_MACHINE\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\鳳凰戦姫 舞夢 ソフト電池版_is1'), true);
    assert.equal(isUninstallKey(key), true);
    assert.equal(isUninstallKey('HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'), false);
    assert.equal(isUninstallKey('HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\a\\b'), false);
    assert.equal(isUninstallKey('dgp:sai_0008'), false, 'DMM GAMES PLAYER の紐付けは対象外');
    assert.equal(isUninstallKey(null), false);
    assert.equal(isRunnableUninstaller('MsiExec.exe'), true);
    assert.equal(isRunnableUninstaller(`${sys32}\\reg.exe`), true);
    assert.equal(isRunnableUninstaller('C:\\nowhere\\unins000.exe'), false);
    assert.equal(isRunnableUninstaller('unins000.exe'), false, '場所の分からない exe は起動しない');
  });

  await test('登録を読む: 名前とアンインストーラ。無ければ exists=false', async () => {
    reg('delete', key, '/f');
    assert.deepEqual(await readUninstallEntry(key), { exists: false, displayName: null, command: null });
    makeKey('"C:\\x\\unins000.exe"');
    assert.deepEqual(await readUninstallEntry(key), { exists: true, displayName: 'テスト用のソフト', command: '"C:\\x\\unins000.exe"' });
    await assert.rejects(readUninstallEntry('HKEY_CURRENT_USER\\Software\\Other'));
  });

  await test('アンインストーラが登録を消したら removed', async () => {
    makeKey('x');
    assert.equal(await runUninstaller(key, { file: `${sys32}\\reg.exe`, args: `delete "${key}" /f` }), 'removed');
    assert.equal(keyExists(), false);
  });

  await test('終わっても登録が残っていたら kept（途中でやめたとき）', async () => {
    makeKey('x');
    assert.equal(await runUninstaller(key, { file: `${sys32}\\cmd.exe`, args: '/c exit 0' }), 'kept');
    assert.equal(keyExists(), true);
  });

  await test('自分を写して起動し直すアンインストーラ（起動したものが先に終わる）も、続きが終わるまで待つ', async () => {
    makeKey('x');
    // 起動した cmd はすぐ終わり、そこから起動した cmd が 2 秒ほどあとに登録を消す
    const later = `/c start "" /b ${sys32}\\cmd.exe /c "ping -n 3 127.0.0.1 >nul & ${sys32}\\reg.exe delete "${key}" /f >nul"`;
    const started = Date.now();
    assert.equal(await runUninstaller(key, { file: `${sys32}\\cmd.exe`, args: later }), 'removed');
    assert.ok(Date.now() - started >= 1500, '続きを待っている');
    assert.equal(keyExists(), false);
  });

  await test('起動できないアンインストーラは知らせる', async () => {
    makeKey('x');
    await assert.rejects(runUninstaller(key, { file: 'C:\\nowhere\\unins000.exe', args: '' }), /アンインストーラを起動できませんでした/);
    await assert.rejects(runUninstaller('HKEY_CURRENT_USER\\Software\\Other', { file: `${sys32}\\cmd.exe`, args: '' }));
  });
} finally {
  reg('delete', key, '/f');
  build.close();
}
console.log(`OK ${passed}`);
