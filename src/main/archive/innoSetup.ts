import { spawn } from 'node:child_process';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { t } from '@shared/i18n';

/**
 * Inno Setup のインストーラ（setup.exe ＋ setup-1.bin …）から、中身を innounp で取り出す。**インストーラは実行しない。**
 *
 * - 取り出すのはインストール先（`{app}`）に入るファイルだけ。フォントやシステムフォルダ（`{fonts}` `{sys}` など）に入るもの、
 *   レジストリの登録、ショートカット、[Run] の後処理（DirectX など）は行わない
 * - 7-Zip は Inno Setup を開けない（NSIS は開けるが、こちらは扱わない）
 */

/** setup.exe の中の見出し。ローダーの直後（先頭から 1〜2 MB）にある */
const SIGNATURE = Buffer.from('Inno Setup Setup Data (', 'latin1');
/** 見出しを探す範囲。データを exe に抱えたままのインストーラでも、見出しはデータより前にある */
const SCAN_BYTES = 32 * 1024 * 1024;
/** インストール先（{app}）に入るファイル */
const APP_PREFIX = /^\{app\}\\/i;

export interface InnoEntry {
  /** インストーラ内のパス（`{app}\sub\file.exe` の形。区切りは `\`） */
  path: string;
  size: number;
}

export interface InnoListing {
  /** innounp が名乗る版（`6.4.3 (Unicode)` など） */
  version: string | null;
  /** インストール先（{app}）に入るファイル。パスは `{app}\` を除き、区切りは '/' */
  app: Array<{ path: string; size: number }>;
  /** インストール先の外に入るファイルの数（フォントなど。取り出さない） */
  outside: number;
}

/**
 * exe が Inno Setup のインストーラらしいか（先頭の見出しを探すだけ。innounp は呼ばない）。
 * 確かめるのは innounp で一覧を取るとき（対応していない版ならそこで分かる）。
 */
export async function looksLikeInnoSetup(file: string): Promise<boolean> {
  let handle: FileHandle | null = null;
  try {
    handle = await fs.open(file, 'r');
    const chunk = Buffer.alloc(1024 * 1024);
    const overlap = SIGNATURE.length - 1;
    let carry = Buffer.alloc(0);
    for (let pos = 0; pos < SCAN_BYTES; ) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, pos);
      if (bytesRead === 0) return false;
      const view = Buffer.concat([carry, chunk.subarray(0, bytesRead)]);
      if (view.includes(SIGNATURE)) return true;
      carry = Buffer.from(view.subarray(Math.max(0, view.length - overlap)));
      pos += bytesRead;
    }
    return false;
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** `innounp -v` の出力から、ファイルの一覧を取り出す（`   3823104  2025-07-24 03:00     {app}\game.exe`） */
export function parseInnoListing(stdout: string): InnoListing {
  const version = /^Inno Setup version detected:\s*(.+?)\s*$/m.exec(stdout)?.[1] ?? null;
  const app: InnoListing['app'] = [];
  let outside = 0;
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+\d{4}-\d\d-\d\d\s+\d\d:\d\d\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const name = m[2];
    if (APP_PREFIX.test(name)) app.push({ path: name.replace(APP_PREFIX, '').replace(/\\/g, '/'), size: Number(m[1]) });
    // install_script.iss は innounp が作る説明書き（インストーラの中身ではない）
    else if (!/^install_script\.iss$/i.test(name)) outside++;
  }
  return { version, app, outside };
}

/**
 * setup.exe と並ぶ続きのファイル（`setup-1.bin` `setup-2.bin` `setup-1a.bin` …）。
 * @param names 同じフォルダにあるファイル名
 */
export function innoSlices(setupExe: string, names: string[]): string[] {
  const base = path.basename(setupExe, path.extname(setupExe)).toLowerCase();
  return names.filter((n) => {
    const lower = n.toLowerCase();
    return lower.startsWith(`${base}-`) && /^-\d+[a-z]?\.bin$/.test(lower.slice(base.length));
  });
}

/**
 * フォルダ（パッチなどの添付）が並んでいる場所に、インストーラの中身を出してよいか。
 * 中身に exe がある（本体を入れるインストーラで、あとから当てるパッチではない）ことと、
 * 一番上のフォルダ名がぶつからない（ぶつかると「名前 (2)」になって動かなくなる）ことを見る。
 */
export function fitsBesideFolders(app: InnoListing['app'], folders: string[]): boolean {
  const taken = new Set(folders.map((f) => f.toLowerCase()));
  return (
    app.some((e) => /\.exe$/i.test(e.path)) &&
    !app.some((e) => e.path.includes('/') && taken.has(e.path.split('/')[0].toLowerCase()))
  );
}

interface RunResult {
  code: number | null;
  output: string;
}

function runInnounp(exe: string, args: string[], opts: { signal?: AbortSignal; onLine?: (line: string) => void } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new Error(t('中止しました')));
    // -u: UTF-8 で出す（日本語のファイル名） -h: 見出しを出さない -o: 色を付けない -b: 何も聞かない（パスワード・ディスクの入れ替え）
    const child = spawn(exe, ['-u', '-h', '-o', '-b', ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let partial = '';
    const onAbort = (): void => {
      child.kill();
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const take = (chunk: string): void => {
      output += chunk;
      if (output.length > 4 * 1024 * 1024) output = output.slice(-1024 * 1024);
      if (!opts.onLine) return;
      partial += chunk;
      const lines = partial.split(/\r?\n/);
      partial = lines.pop() ?? '';
      for (const line of lines) opts.onLine(line);
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (err) => {
      opts.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', (code) => {
      opts.signal?.removeEventListener('abort', onAbort);
      if (opts.signal?.aborted) return reject(new Error(t('中止しました')));
      resolve({ code, output });
    });
  });
}

function failure(code: number | null, output: string): Error {
  // 終了コード: 1 対応していない版 / 2 壊れている・Inno Setup ではない / 3 その他
  if (code === 1) return new Error(t('このインストーラの Inno Setup の版には、innounp が対応していません。innounp を更新してください。'));
  if (code === 2) return new Error(t('Inno Setup のインストーラとして開けませんでした（壊れているか、対応していない形式です）。'));
  const tail = output.trim().split(/\r?\n/).slice(-3).join(' / ');
  return new Error(t('innounp がエラーで終了しました（code={code}）{1}', { code, 1: tail ? `: ${tail}` : '' }));
}

/** インストーラの中身の一覧（innounp で見出しを読むだけ。展開はしない） */
export async function listInnoSetup(exe: string, file: string): Promise<InnoListing> {
  const { code, output } = await runInnounp(exe, ['-v', file]);
  if (code !== 0) throw failure(code, output);
  return parseInnoListing(output);
}

/**
 * インストール先（{app}）に入るファイルを dest に取り出す。dest の下はインストール先と同じ並び（`{app}` の段は作らない）。
 * @param total 進み具合の分母（一覧の {app} の数）
 */
export async function extractInnoSetup(
  exe: string,
  file: string,
  dest: string,
  opts: { total: number; signal?: AbortSignal; onProgress?: (fraction: number, name: string | null) => void }
): Promise<void> {
  // innounp は dest の下に `{app}` を作るので、作業用の段に出してから中身を dest へ移す
  const raw = path.join(dest, '.innounp');
  await fs.mkdir(raw, { recursive: true });
  let done = 0;
  const { code, output } = await runInnounp(exe, ['-x', '-y', `-d${raw}`, file, '{app}\\*'], {
    signal: opts.signal,
    onLine: (line) => {
      const m = /^#\d+\s+(.+?) - extracted\s*$/.exec(line);
      if (!m) return;
      done++;
      opts.onProgress?.(Math.min(1, done / Math.max(1, opts.total)), path.basename(m[1].replace(/\\/g, '/')));
    }
  });
  if (code !== 0) throw failure(code, output);
  const app = path.join(raw, '{app}');
  for (const name of await fs.readdir(app).catch(() => [] as string[])) {
    await fs.rename(path.join(app, name), path.join(dest, name));
  }
  await fs.rm(raw, { recursive: true, force: true });
}
