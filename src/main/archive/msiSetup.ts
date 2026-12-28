import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { t } from '@shared/i18n';
import { extractArchive } from './sevenZip';

/**
 * Windows Installer（.msi）から、インストール先に入るファイルを 7-Zip で取り出す。**インストーラ（msiexec・setup.exe）は実行しない。**
 *
 * .msi は小さなデータベースで、ファイルの本体は CAB（.msi の中か、隣の `Data.Cab` など）に入っている。
 * CAB の中の名前は識別子（`F1301_data.img`・`_0228BBFE…`）なので、File・Component・Directory の表を読んで、元の名前とフォルダに戻す。
 *
 * - 取り出すのはインストール先（ゲームのフォルダ）に入るファイルだけ。システムフォルダなどに入るもの、
 *   レジストリの登録、ショートカット、付属の処理（CustomAction）は行わない
 * - 表のとおりに置けると言い切れないもの（下の `unsupported`）は、インストーラのまま残す
 */

/** 1つの表。列の名前 → 値（文字列か数。空は null） */
export type MsiRow = Record<string, string | number | null>;

export interface MsiEntry {
  /** CAB の中の名前（File 表のキー） */
  key: string;
  /** インストール先からの相対パス。区切りは '/' */
  path: string;
  size: number;
}

export interface MsiListing {
  /** インストール先に入るファイル */
  app: MsiEntry[];
  /** インストール先の外に入るファイルの数（取り出さない） */
  outside: number;
  /** ファイルの本体が入った CAB。embedded: .msi の中（ストリームの名前） / そうでなければ .msi の隣のファイル名 */
  cabinets: Array<{ name: string; embedded: boolean }>;
}

// ── 表を読む ───────────────────────────────────────────────

const CODE_PAGES: Record<number, string> = {
  874: 'windows-874', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 65001: 'utf-8',
  1250: 'windows-1250', 1251: 'windows-1251', 1252: 'windows-1252', 1253: 'windows-1253', 1254: 'windows-1254'
};

/** 文字列の一覧（_StringPool が長さ、_StringData が中身）。添字が文字列の番号で、0 は空 */
export function parseStringPool(pool: Buffer, data: Buffer): { strings: string[]; wide: boolean } {
  if (pool.length < 4) throw new Error('MSI: _StringPool');
  const decoder = new TextDecoder(CODE_PAGES[pool.readUInt16LE(0)] ?? 'shift_jis');
  // 文字列が 65536 個を超えると、番号が 3 バイトになる
  const wide = (pool.readUInt16LE(2) & 0x8000) !== 0;
  const strings = [''];
  let at = 0;
  for (let i = 4; i + 4 <= pool.length; i += 4) {
    let length = pool.readUInt16LE(i);
    const refs = pool.readUInt16LE(i + 2);
    // 64 KB 以上の文字列は、長さ 0 のあとに 4 バイトで長さが続く
    if (length === 0 && refs !== 0 && i + 8 <= pool.length) {
      i += 4;
      length = pool.readUInt16LE(i) + pool.readUInt16LE(i + 2) * 0x10000;
    }
    if (at + length > data.length) throw new Error('MSI: _StringData');
    strings.push(decoder.decode(data.subarray(at, at + length)));
    at += length;
  }
  return { strings, wide };
}

interface Column {
  name: string;
  kind: 'string' | 'int16' | 'int32' | 'stream';
}

/** 表の中身。列ごとにまとめて並んでいる（1列目の全行、2列目の全行、…） */
function parseTable(raw: Buffer, columns: Column[], strings: string[], wide: boolean): MsiRow[] {
  const ref = wide ? 3 : 2;
  const width = (c: Column): number => (c.kind === 'string' ? ref : c.kind === 'int32' ? 4 : 2);
  const rowSize = columns.reduce((s, c) => s + width(c), 0);
  if (rowSize === 0 || raw.length % rowSize !== 0) throw new Error('MSI: table size');
  const count = raw.length / rowSize;
  const rows: MsiRow[] = Array.from({ length: count }, () => ({}));
  let at = 0;
  for (const c of columns) {
    const w = width(c);
    for (let r = 0; r < count; r++, at += w) {
      const v = raw.readUIntLE(at, w);
      if (c.kind === 'string') {
        if (v >= strings.length) throw new Error('MSI: string index');
        rows[r][c.name] = strings[v] || null;
      } else if (c.kind === 'stream') rows[r][c.name] = v;
      // 数は符号の位置をずらして入っている。0 は「空」
      else rows[r][c.name] = v === 0 ? null : v - (w === 4 ? 0x80000000 : 0x8000);
    }
  }
  return rows;
}

const COLUMNS_TABLE: Column[] = [
  { name: 'Table', kind: 'string' },
  { name: 'Number', kind: 'int16' },
  { name: 'Name', kind: 'string' },
  { name: 'Type', kind: 'int16' }
];

/** 要る表だけを読む。無い表・空の表は [] */
export async function readMsiTables<T extends string>(stream: (name: string) => Promise<Buffer>, names: readonly T[]): Promise<Record<T, MsiRow[]>> {
  const [pool, data, columnsRaw] = await Promise.all(['!_StringPool', '!_StringData', '!_Columns'].map(stream));
  const { strings, wide } = parseStringPool(pool, data);
  const columns = parseTable(columnsRaw, COLUMNS_TABLE, strings, wide);
  const out = {} as Record<T, MsiRow[]>;
  await Promise.all(
    names.map(async (name) => {
      const mine = columns
        .filter((c) => c.Table === name)
        .sort((a, b) => Number(a.Number) - Number(b.Number))
        .map((c): Column => {
          const type = Number(c.Type) & 0xffff;
          const kind = (type & 0xf00) === 0x900 ? 'stream' : type & 0x800 ? 'string' : (type & 0xff) > 2 ? 'int32' : 'int16';
          return { name: String(c.Name), kind };
        });
      out[name] = mine.length === 0 ? [] : parseTable(await stream(`!${name}`), mine, strings, wide);
    })
  );
  return out;
}

// ── 置き場所を決める ───────────────────────────────────────

export const TABLES = ['File', 'Component', 'Directory', 'Media', 'DuplicateFile', 'MoveFile', 'IniFile'] as const;
export type MsiTables = Record<(typeof TABLES)[number], MsiRow[]>;

/** Windows が場所を決めるフォルダ。マージモジュール由来のものは後ろに `.GUID` が付く */
const SYSTEM_DIR = new RegExp(
  `^(?:(?:${[
    'AdminTools', 'AppData', 'CommonAppData', 'CommonFiles', 'CommonFiles64', 'Desktop', 'Favorites', 'Fonts', 'LocalAppData', 'MyPictures',
    'NetHood', 'Personal', 'PrintHood', 'ProgramFiles', 'ProgramFiles64', 'ProgramMenu', 'Recent', 'SendTo', 'StartMenu', 'Startup',
    'System', 'System16', 'System64', 'Temp', 'Template', 'Windows'
  ].join('|')})Folder|WindowsVolume|GlobalAssemblyCache)(?:\\.[0-9A-Fa-f_-]+)?$`
);
const PROGRAM_FILES = /^ProgramFiles(?:64)?Folder$/;
/** インストール先の名前としてよく使われるもの */
const INSTALL_DIRS = ['INSTALLDIR', 'INSTALLLOCATION', 'APPLICATIONFOLDER', 'INSTALLFOLDER', 'APPDIR', 'APPLICATIONROOTDIRECTORY'];

const longName = (value: string): string => value.slice(value.indexOf('|') + 1);
const isSafeName = (name: string): boolean =>
  // eslint-disable-next-line no-control-regex
  name !== '' && !/^\.+$/.test(name) && !/[\\/:*?"<>|\x00-\x1f]/.test(name) && !/[. ]$/.test(name);

/** extractMsi が取り出し先に作る作業用の名前。同じ名前のものが中にあると混ざる */
const RAW_DIR = '.msi';
const STREAMS_DIR = '.streams';
const STREAMS_LIST = '.streams.txt';
const WORK_NAMES = new Set([RAW_DIR, STREAMS_DIR, STREAMS_LIST]);

/**
 * 表から、どのファイルをどこへ置くかを決める。
 * @returns 表のとおりに置けると言い切れないとき（読めない・CAB に入っていない・ほかの後処理が要る）は null
 */
export function planMsi(tables: MsiTables): MsiListing | null {
  // インストールの途中でファイルを写す・設定ファイルを書くものは、取り出すだけでは同じ形にならない
  if (tables.DuplicateFile.length > 0 || tables.MoveFile.length > 0 || tables.IniFile.length > 0) return null;
  const directories = new Map(tables.Directory.map((d) => [String(d.Directory), d]));
  const components = new Map(tables.Component.map((c) => [String(c.Component), String(c.Directory_)]));

  /** 起点（TARGETDIR か Windows のフォルダ）と、そこからのフォルダの並び。id は並びと同じ順の Directory のキー */
  const resolve = (id: string): { anchor: string; names: string[]; ids: string[] } | null => {
    const names: string[] = [];
    const ids: string[] = [];
    const seen = new Set<string>();
    for (let at = id; ; ) {
      const row = directories.get(at);
      if (!row || seen.has(at)) return null;
      seen.add(at);
      const parent = row.Directory_Parent === null ? null : String(row.Directory_Parent);
      if (SYSTEM_DIR.test(at) || parent === null || parent === at) return { anchor: at, names, ids };
      // `インストール先:元の場所`、それぞれ `短い名前|長い名前`。`.` は「親と同じ」
      const name = longName(String(row.DefaultDir ?? '').split(':')[0]);
      if (name !== '.') {
        if (!isSafeName(name)) return null;
        names.unshift(name);
        ids.unshift(at);
      }
      at = parent;
    }
  };

  const placed: Array<{ key: string; name: string; size: number; names: string[]; ids: string[]; inProgramFiles: boolean }> = [];
  let outside = 0;
  for (const f of tables.File) {
    const dir = components.get(String(f.Component_));
    const at = dir === undefined ? null : resolve(dir);
    const name = longName(String(f.FileName ?? ''));
    if (!at || !isSafeName(name)) return null;
    if (at.anchor !== 'TARGETDIR' && !PROGRAM_FILES.test(at.anchor)) {
      outside++;
      continue;
    }
    // 0x2000: 圧縮せずに .msi の横へ置いてあるファイル
    if (Number(f.Attributes ?? 0) & 0x2000) return null;
    // 識別子も、CAB から出したファイルを探すパスになる（`..\` を含むと、作業フォルダの外のファイルを移してしまう）
    const key = String(f.File ?? '');
    if (!isSafeName(key)) return null;
    placed.push({ key, name, size: Number(f.FileSize ?? 0), names: at.names, ids: at.ids, inProgramFiles: at.anchor !== 'TARGETDIR' });
  }
  if (placed.length === 0) return null;
  // 2通りの起点に分かれていると、どちらがゲームのフォルダか決められない
  if (new Set(placed.map((p) => p.inProgramFiles)).size > 1) return null;

  // TARGETDIR が起点なら、それがインストール先。Program Files の下なら、その中のゲームのフォルダを決める
  let drop = 0;
  if (placed[0].inProgramFiles) {
    const depth = INSTALL_DIRS.map((id) => placed[0].ids.indexOf(id)).find((i) => i >= 0);
    if (depth !== undefined) drop = depth + 1;
    else {
      const first = placed[0].ids;
      while (drop < first.length && placed.every((p) => p.ids[drop] === first[drop])) drop++;
    }
    const root = placed[0].ids.slice(0, drop);
    if (drop === 0 || !placed.every((p) => root.every((id, i) => p.ids[i] === id))) return null;
  }

  const app = placed.map((p): MsiEntry => ({ key: p.key, path: [...p.names.slice(drop), p.name].join('/'), size: p.size }));
  if (app.some((e) => WORK_NAMES.has(e.path.split('/')[0].toLowerCase()))) return null;
  // 条件で入れ分けるもの（OS ごとに違うファイルを同じ名前で置くなど）は、どれを置くか決められない
  if (new Set(app.map((e) => e.path.toLowerCase())).size !== app.length) return null;
  // CAB から出したときに Windows の上で重なる識別子（大文字小文字だけの違い）
  if (new Set(app.map((e) => e.key.toLowerCase())).size !== app.length) return null;

  const cabinets: MsiListing['cabinets'] = [];
  for (const m of tables.Media) {
    if (m.Cabinet === null) continue;
    const name = String(m.Cabinet);
    const embedded = name.startsWith('#');
    if (!isSafeName(embedded ? name.slice(1) : name)) return null;
    cabinets.push({ name: embedded ? name.slice(1) : name, embedded });
  }
  return cabinets.length > 0 ? { app, outside, cabinets } : null;
}

/** 7-Zip で .msi の中の1つ（表・CAB）を読む。無ければ空。表は大きくても数 MB */
function readStream(exe: string, file: string, name: string, maxBytes = 64 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['e', '-tCompound', '-so', '-spd', '-bso0', '-bsp0', '--', file, name], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const chunks: Buffer[] = [];
    let total = 0;
    child.stdout.on('data', (c: Buffer) => {
      total += c.length;
      if (total > maxBytes) child.kill();
      else chunks.push(c);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if ((code === 0 || code === 1) && total <= maxBytes) resolve(Buffer.concat(chunks));
      else reject(new Error(t('Windows Installer（.msi）として開けませんでした（壊れているか、対応していない形式です）。')));
    });
  });
}

/**
 * .msi の中身の一覧（表を読むだけ。展開も実行もしない）。
 * @returns 表のとおりに置けないもの・隣の CAB が足りないものは null
 */
export async function listMsi(exe: string, file: string): Promise<MsiListing | null> {
  const tables = await readMsiTables((name) => readStream(exe, file, name), TABLES);
  const listing = planMsi(tables);
  if (!listing) return null;
  for (const cab of listing.cabinets) {
    if (!cab.embedded && !(await fs.stat(path.join(path.dirname(file), cab.name)).catch(() => null))) return null;
  }
  return listing;
}

// ── 取り出す ───────────────────────────────────────────────

/**
 * インストール先に入るファイルを dest に取り出す。dest の下はインストール先と同じ並び。
 * 大きさが表と違うもの・足りないものがあれば、エラーにする。
 */
export async function extractMsi(
  exe: string,
  file: string,
  dest: string,
  listing: MsiListing,
  opts: { signal?: AbortSignal; onProgress?: (fraction: number) => void } = {}
): Promise<void> {
  const raw = path.join(dest, RAW_DIR);
  await fs.mkdir(raw, { recursive: true });
  const { cabinets } = listing;
  for (const [i, cab] of cabinets.entries()) {
    const onProgress = (fraction: number): void => opts.onProgress?.((i + fraction) / cabinets.length);
    const options = { signal: opts.signal, onProgress, type: 'cab' };
    if (!cab.embedded) await extractArchive(exe, path.join(path.dirname(file), cab.name), raw, options);
    // 中の CAB が1つなら、.msi をそのまま CAB として開ける（いったん書き出すと、空きが倍要る）
    else if (cabinets.length === 1) await extractArchive(exe, file, raw, options);
    else {
      const streams = path.join(dest, STREAMS_DIR);
      const list = path.join(dest, STREAMS_LIST);
      await fs.writeFile(list, cab.name, 'utf8');
      await extractArchive(exe, file, streams, { signal: opts.signal, type: 'Compound', includeListFile: list });
      await extractArchive(exe, path.join(streams, cab.name), raw, options);
      await fs.rm(streams, { recursive: true, force: true });
      await fs.rm(list, { force: true });
    }
  }
  for (const e of listing.app) {
    const from = path.join(raw, e.key);
    const stat = await fs.stat(from).catch(() => null);
    if (!stat || stat.size !== e.size) {
      throw new Error(t('取り出したファイルがインストーラの一覧と合わないため、やめました: {0}', { 0: e.path }));
    }
    // 読み取り専用のままだと、あとからパッチを当てられない
    await fs.chmod(from, 0o666);
    const to = path.join(dest, ...e.path.split('/'));
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.rename(from, to);
  }
  await fs.rm(raw, { recursive: true, force: true });
}

// ── 一緒に入っているもの ───────────────────────────────────

/** .msi を起動するだけの exe や、ランタイムのインストーラ。ゲーム本体ではない */
const BOOTSTRAPPER = /^(?:setup|instmsi[aw]?|autorun|dxsetup|dxwebsetup|directx\w*|dotnetfx\w*|ndp[\w-]*|vc_?redist[\w.-]*|windowsinstaller[\w.-]*)\.exe$/i;
export const isBootstrapper = (name: string): boolean => BOOTSTRAPPER.test(name);

/** AUTORUN.INF が起動する、同じフォルダの exe（インストーラを開くためのメニュー） */
export function autorunTarget(text: string): string | null {
  const m = /^[ \t]*open[ \t]*=[ \t]*"?([^"\r\n\\/]+?\.exe)\b/im.exec(text);
  return m ? m[1].trim() : null;
}

/**
 * 取り出したあとに要らなくなる、インストーラの側のファイル（.msi・CAB・それを起動する exe）。
 * readme や DirectX のフォルダなど、ほかのものは残す。
 * @param names 同じフォルダにあるファイル名
 */
export function msiLeftovers(msi: string, listing: MsiListing, names: string[], autorun: string | null): string[] {
  const drop = new Set([
    path.basename(msi).toLowerCase(),
    ...listing.cabinets.filter((c) => !c.embedded).map((c) => c.name.toLowerCase()),
    'setup.exe', 'setup.ini', 'instmsi.exe', 'instmsia.exe', 'instmsiw.exe',
    ...(autorun ? ['autorun.inf', autorun.toLowerCase()] : [])
  ]);
  return names.filter((n) => drop.has(n.toLowerCase()));
}
