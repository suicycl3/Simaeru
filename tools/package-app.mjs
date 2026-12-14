/**
 * 配布用のポータブル版を作る。
 *   npm run package
 *
 * 展開してそのまま `Simaeru.exe` を実行できる形にする（インストール不要）。
 * 中身は `out/`（electron-vite の成果物）と、実行時に要る node_modules だけ。
 * ソース・道具・文書は入れない（`ignore` で外す）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packager } from '@electron/packager';

const root = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const outDir = path.join(root, 'dist');

// out/ が無い・古いまま配るのを防ぐ
const mainFile = path.join(root, 'out', 'main', 'index.js');
if (!fs.existsSync(mainFile)) {
  console.error('out/ がありません。先に `npm run build` を実行してください。');
  process.exit(1);
}

/**
 * 配布物に入れるもの。**除くものではなく、入れるものを挙げる。**
 * out/ やリポジトリの直下にはテストの出力・作業ファイル・個人のデータが溜まるので、
 * 除くものを挙げる書き方だと、新しくできたものが黙って公開されてしまう。
 * node_modules は packager が devDependencies を落とし、残りをあとで絞る。
 */
const OUT_DIRS = ['main', 'preload', 'renderer'];
const ASSETS = ['tray.png', 'tray@2x.png'];
// 無いと「このアプリについて」のライセンス一覧が出ない
const DOCS = ['LICENSE', 'README.md', 'README.en.md', 'THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.en.md'];
const TOP = ['package.json', 'node_modules', 'out', 'assets', ...DOCS];
const allowOnly = (prefix, names) =>
  new RegExp(`^${prefix}/(?!(?:${names.map((n) => n.replace(/\./g, '\\.')).join('|')})(?:/|$))`);
const ignore = [allowOnly('', TOP), allowOnly('/out', OUT_DIRS), allowOnly('/assets', ASSETS)];

const appPaths = await packager({
  dir: root,
  out: outDir,
  name: pkg.productName,
  appVersion: pkg.version,
  platform: 'win32',
  arch: 'x64',
  overwrite: true,
  prune: true,
  asar: false, // better-sqlite3 のネイティブモジュールをそのまま置く
  ignore,
  appCopyright: 'Copyright (c) 2026 suicycl3',
  win32metadata: {
    CompanyName: 'suicycl3',
    FileDescription: pkg.description,
    ProductName: pkg.productName
  }
});

const appDir = appPaths[0];
const modules = path.join(appDir, 'resources', 'app', 'node_modules');
const drop = (target, why) => {
  if (!fs.existsSync(target)) return;
  fs.rmSync(target, { recursive: true, force: true });
  console.log(`外した: ${path.relative(appDir, target)}（${why}）`);
};

// pdf.js は画面側の束ね（vite）に入っている。cmaps と標準フォントも out/renderer に書き出し済みなので、
// node_modules の実体は実行時に要らない。@napi-rs/canvas はその pdfjs-dist の依存（Node 用の描画）
drop(path.join(modules, 'pdfjs-dist'), '画面側に束ねてある');
drop(path.join(modules, '@napi-rs'), 'pdfjs-dist の Node 用依存');

// better-sqlite3 は Windows x64 の .node だけあればよい。ほかの OS 用・中間生成物・ソースは外す
const sqlite = path.join(modules, 'better-sqlite3');
for (const name of ['deps', 'src', 'binding.gyp']) drop(path.join(sqlite, name), 'SQLite のソース');
const prebuilds = path.join(sqlite, 'prebuilds');
for (const name of fs.existsSync(prebuilds) ? fs.readdirSync(prebuilds) : []) {
  if (name !== 'win32-x64.node') drop(path.join(prebuilds, name), 'ほかの OS 用');
}
const build = path.join(sqlite, 'build');
for (const name of fs.existsSync(build) ? fs.readdirSync(build) : []) {
  if (name !== 'Release') drop(path.join(build, name), 'ビルドの中間生成物');
}
const release = path.join(build, 'Release');
for (const entry of fs.existsSync(release) ? fs.readdirSync(release, { withFileTypes: true }) : []) {
  if (!entry.isFile() || !entry.name.endsWith('.node')) drop(path.join(release, entry.name), 'ビルドの中間生成物');
}

// 依存パッケージの、実行に要らないもの（型・ソースマップ・テスト・見本・説明書・開発用の設定）。ライセンスは残す
const DEV_DIR = /^(?:tests?|__tests__|examples?|benchmarks?|\.github)$/i;
const LICENSE_FILE = /^(?:licen[cs]e|notice|copying)/i;
const DEV_FILE = /\.(?:ts|cts|mts|map|md|markdown|yml|yaml|gyp|gypi|c|h)$|^\.|^tsconfig.*\.json$/i;
let pruned = 0;
const prune = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      // パッケージ名そのもの（node_modules の直下）は、名前が test などでも消さない
      if (DEV_DIR.test(entry.name) && path.basename(dir) !== 'node_modules') {
        fs.rmSync(full, { recursive: true, force: true });
        pruned++;
        continue;
      }
      prune(full);
      if (fs.readdirSync(full).length === 0) fs.rmdirSync(full);
    } else if (!LICENSE_FILE.test(entry.name) && DEV_FILE.test(entry.name)) {
      fs.rmSync(full, { force: true });
      pruned++;
    }
  }
};
prune(modules);
console.log(`外した: 依存パッケージの型・テスト・説明書など ${pruned} 件`);

/**
 * 公開してはいけないものが残っていないかの最後の確かめ。見つけたら失敗で終える。
 * 入れるものの一覧と食い違うもの・DB やログなどの種類・このPCのユーザーフォルダのパスを含むファイルを見る。
 */
const problems = [];
const app = path.join(appDir, 'resources', 'app');
const onlyHas = (dir, names) => {
  const found = fs.readdirSync(dir);
  for (const n of found) if (!names.includes(n)) problems.push(`入れる予定のないもの: ${path.relative(app, path.join(dir, n))}`);
  for (const n of names) if (!found.includes(n)) problems.push(`足りないもの: ${path.relative(app, path.join(dir, n))}`);
};
onlyHas(app, TOP);
onlyHas(path.join(app, 'out'), OUT_DIRS);
onlyHas(path.join(app, 'assets'), ASSETS);
const PRIVATE_FILE = /\.(?:db|db-shm|db-wal|sqlite|log|dpapi|env|pem|key|bak|tmp)$|^(?:cookies|local state|preferences|\.env.*|\.npmrc)$/i;
const home = os.homedir();
const homePaths = [home, home.replaceAll('\\', '\\\\'), home.replaceAll('\\', '/')].flatMap((p) => [Buffer.from(p), Buffer.from(p, 'utf16le')]);
const inspect = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      inspect(full);
      continue;
    }
    if (PRIVATE_FILE.test(entry.name)) problems.push(`公開しない種類のファイル: ${path.relative(app, full)}`);
    const data = fs.readFileSync(full);
    if (homePaths.some((p) => data.includes(p))) problems.push(`ユーザーフォルダのパスを含む: ${path.relative(app, full)}`);
  }
};
inspect(app);
if (problems.length > 0) {
  console.error(`配布物に問題があります。公開しないでください:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}

const size = (dir) => {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? size(full) : fs.statSync(full).size;
  }
  return total;
};
console.log(`できました: ${appDir}（${Math.round(size(appDir) / 1024 / 1024)} MB）`);
