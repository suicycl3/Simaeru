import fs from 'node:fs';
import path from 'node:path';
import { t } from '@shared/i18n';
import { powershell, runAndWatch } from './processWatch';

/**
 * 導入済みプログラムと紐付けた作品のアンインストール。
 * Windows に登録されているそのソフト自身のアンインストーラ（UninstallString）を、ふだんの画面のまま起動するだけ。
 * 黙って消す（QuietUninstallString）ことはしない。UAC や確認は、そのソフトのアンインストーラどおりにユーザーが操作する。
 */

/** Uninstall キーとして受け付ける形（台帳に入っているのは導入済みプログラムの一覧から選んだもの） */
const UNINSTALL_KEY = /^HKEY_(LOCAL_MACHINE|CURRENT_USER)\\Software\\(WOW6432Node\\)?Microsoft\\Windows\\CurrentVersion\\Uninstall\\[^\\]+$/i;

export function isUninstallKey(key: string | null): key is string {
  return !!key && UNINSTALL_KEY.test(key);
}

/**
 * UninstallString を、起動するファイルと引数に分ける。
 * - `"D:\Game\x\unins000.exe"` / `"C:\x\uninst.exe" /S`（引用符つき）
 * - `C:\Program Files\x\uninstall.exe /arg`（引用符なし。空白を含むパス）
 * - `MsiExec.exe /X{GUID}`（Windows Installer）
 */
export function parseUninstallCommand(command: string | null): { file: string; args: string } | null {
  const text = command?.trim();
  if (!text) return null;
  const quoted = /^"([^"]+)"\s*(.*)$/.exec(text);
  const m = quoted ?? /^(.+?\.exe)(?=\s|$)\s*(.*)$/i.exec(text);
  if (!m || !/\.exe$/i.test(m[1])) return null;
  return { file: m[1], args: m[2].trim() };
}

/** 起動してよいアンインストーラか（場所の分かる exe が実在する・または Windows Installer） */
export function isRunnableUninstaller(file: string, exists: (p: string) => boolean = fs.existsSync): boolean {
  if (/^msiexec(\.exe)?$/i.test(file)) return true;
  return path.isAbsolute(file) && exists(file);
}

const READ_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$p = 'Registry::' + $env:SIMAERU_UNINSTALL_KEY
if (-not (Test-Path -LiteralPath $p)) { '{"exists":false}'; exit 0 }
$v = Get-ItemProperty -LiteralPath $p
ConvertTo-Json -Compress -InputObject @{ exists = $true; displayName = [string]$v.DisplayName; command = [string]$v.UninstallString }
`;

/** Windows に登録されているアンインストールの情報を読む（読むだけ） */
export async function readUninstallEntry(key: string): Promise<{ exists: boolean; displayName: string | null; command: string | null }> {
  if (!isUninstallKey(key)) throw new Error(t('アンインストールの登録の場所が正しくありません'));
  const { code, stdout, stderr } = await powershell(READ_SCRIPT, { SIMAERU_UNINSTALL_KEY: key });
  if (code !== 0) throw new Error(t('アンインストールの登録を読めませんでした: {0}', { 0: stderr.slice(0, 200) }));
  const raw = JSON.parse(stdout || '{"exists":false}') as { exists: boolean; displayName?: string; command?: string };
  return { exists: raw.exists, displayName: raw.displayName || null, command: raw.command || null };
}

/**
 * @returns removed: 登録が消えた（アンインストールした） / kept: 終わっても登録が残っている（途中でやめたなど） /
 *   canceled: UAC で取りやめた
 */
export async function runUninstaller(key: string, command: { file: string; args: string }): Promise<'removed' | 'kept' | 'canceled'> {
  if (!isUninstallKey(key)) throw new Error(t('アンインストールの登録の場所が正しくありません'));
  try {
    return (await runAndWatch(command, key)) as 'removed' | 'kept' | 'canceled';
  } catch (err) {
    throw new Error(t('アンインストーラを起動できませんでした: {0}', { 0: err instanceof Error ? err.message : String(err) }));
  }
}
