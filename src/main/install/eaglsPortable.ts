import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * EAGLS（美少女ゲームのエンジン）の作品を、付属のインストーラを実行せずに起動できるようにする。
 *
 * 配布物は「Inst.ini ＋ setup.exe ＋ ゲームのフォルダ」で、中のファイルはそのまま使える形で置かれている。
 * ただしそのまま起動すると、インストーラがレジストリに書くはずのインストール先が無いので
 * 「ゲームがインストールされていません」で止まる。インストーラの代わりに次の2つをする:
 *
 * - 置き場所が変わるファイル（`wave\44\BGM01.wav` → `wave\BGM01.wav`）を、Inst.ini のとおりにコピーする
 * - EAGLS.INI の `EnableRegister=1` を 0 にして、レジストリではなく exe の隣のフォルダを読ませる
 *   （書き換える前のものは `EAGLS.INI.orig` に残す）
 *
 * 手を付けるのは、起動する exe のフォルダが Inst.ini の指す配布物そのもののときだけ。
 * インストーラで入れた先には隣に Inst.ini が無いので、触らない。
 */

const REGISTER_ON = /^(EnableRegister[ \t]*=[ \t]*)1(?=[ \t]*\r?$)/im;

/** INI を読む。セクション名とキーは小文字にそろえる */
function parseIni(text: string): Map<string, Map<string, string>> {
  const sections = new Map<string, Map<string, string>>();
  let current: Map<string, string> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const head = /^\[(.+)\]$/.exec(line);
    if (head) {
      current = new Map();
      sections.set(head[1].toLowerCase(), current);
      continue;
    }
    const eq = line.indexOf('=');
    if (current && eq > 0) current.set(line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1).trim());
  }
  return sections;
}

/** Inst.ini に書かれた相対パスを base の下のパスにする。外に出るものは null */
function inside(base: string, relative: string): string | null {
  const parts = relative.split(/[\\/]/).filter(Boolean);
  if (parts.length === 0 || parts.some((p) => p === '..' || p.includes(':'))) return null;
  return path.join(base, ...parts);
}

const exists = (p: string): Promise<boolean> =>
  fs.access(p).then(
    () => true,
    () => false
  );

/**
 * 起動する前に呼ぶ。対象でなければ何もしない。2回目からも何もしない。
 * @returns 準備をしたら true
 */
export async function prepareEagls(exe: string): Promise<boolean> {
  const dir = path.dirname(exe);
  const configFile = path.join(dir, 'EAGLS.INI');
  const installIni = await fs.readFile(path.join(path.dirname(dir), 'Inst.ini')).catch(() => null);
  if (!installIni) return false;
  // 設定は Shift_JIS。書き戻すときに中身を変えないよう、latin1（1バイト＝1文字）で扱う
  const config = await fs.readFile(configFile, 'latin1').catch(() => null);
  if (config === null || !REGISTER_ON.test(config)) return false;

  const ini = parseIni(new TextDecoder('shift_jis').decode(installIni));
  const software = ini.get('software data');
  const source = software?.get('sourcefolder')?.replace(/[\\/]+$/, '');
  if (source?.toLowerCase() !== path.basename(dir).toLowerCase()) return false;
  if (software?.get('mainprogram')?.toLowerCase() !== path.basename(exe).toLowerCase()) return false;

  const targets = ini.get('minimumcopyfiledst');
  const sources = ini.get('minimumcopyfilesrchigh');
  for (const [key, to] of targets ?? []) {
    const from = sources?.get(key);
    if (!from || from.toLowerCase() === to.toLowerCase()) continue;
    const src = inside(dir, from);
    const dest = inside(dir, to);
    if (!src || !dest || (await exists(dest)) || !(await exists(src))) continue;
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.copyFile(src, dest);
  }

  const backup = `${configFile}.orig`;
  if (!(await exists(backup))) await fs.copyFile(configFile, backup);
  // 最後に書き換える（コピーの途中で失敗したら、次の起動でやり直す）
  await fs.writeFile(configFile, config.replace(REGISTER_ON, '$10'), 'latin1');
  return true;
}
