import fs from 'node:fs/promises';
import path from 'node:path';
import type { PatchLink, PatchManifestItem, PatchPlanView } from '@shared/types';
import { planPatch, type OverlayItem, type PatchPlan } from '@shared/patchRules';
import type { Repo } from '../db/repo';
import { walkFolder } from '../content/contentIndex';
import { t } from '@shared/i18n';

/**
 * 追加パッチを本体に当てる（重ねる型）・元に戻す、と、当てたかどうかの確かめ。
 * 上書きする本体のファイルは、当てる前に退避先（アプリのデータフォルダ）へ写しておく。ゲームのフォルダには何も足さない。
 */

const isDir = (p: string): Promise<boolean> => fs.stat(p).then((s) => s.isDirectory(), () => false);
const abs = (root: string, rel: string): string => path.join(root, ...rel.split('/'));

/** 中身がフォルダ1つだけなら、その中へ（作品フォルダ/タイトル/… の二重） */
async function descend(dir: string): Promise<string> {
  const items = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  return items.length === 1 && items[0].isDirectory() ? descend(path.join(dir, items[0].name)) : dir;
}

/**
 * 本体のフォルダ。紐付けた起動ファイルの場所 → 導入先 → 展開したフォルダ（中がフォルダ1つだけなら、その中）。
 * DMM GAMES PLAYER のゲームは DMM GAMES PLAYER が管理しているので当てない。
 */
export async function baseRootOf(repo: Repo, baseRef: number): Promise<string | null> {
  const inst = repo.getProduct(baseRef)?.installation;
  if (inst && inst.kind !== 'dmm_game_player') {
    const dir = inst.executablePath ? path.dirname(inst.executablePath) : inst.installPath;
    if (dir && (await isDir(dir))) return dir;
  }
  for (const f of repo.localFiles(baseRef)) {
    if (!f.missingAt && f.kind === 'folder' && (await isDir(f.path))) return descend(f.path);
  }
  return null;
}

/** パッチの展開したフォルダ */
export async function patchRootOf(repo: Repo, patchRef: number): Promise<string | null> {
  for (const f of repo.localFiles(patchRef)) {
    if (!f.missingAt && f.kind === 'folder' && (await isDir(f.path))) return f.path;
  }
  return null;
}

/** パッチと本体の中身を突き合わせて、当て方を見立てる */
export async function planOf(patchRoot: string, baseRoot: string, fromRel?: string | null): Promise<PatchPlan> {
  const [patch, base] = await Promise.all([walkFolder(patchRoot), walkFolder(baseRoot)]);
  return planPatch(
    patch.filter((f) => !f.isDir).map((f) => ({ rel: f.rel, size: f.size })),
    { files: base.filter((f) => !f.isDir).map((f) => f.rel), dirs: base.filter((f) => f.isDir).map((f) => f.rel) },
    fromRel ?? undefined
  );
}

export function planView(plan: PatchPlan, patchRoot: string): PatchPlanView {
  if (plan.kind === 'overlay') {
    return {
      kind: 'overlay',
      from: plan.from,
      replaces: plan.items.filter((i) => i.replaces).length,
      adds: plan.items.filter((i) => !i.replaces).length,
      bytes: plan.items.reduce((s, i) => s + i.size, 0),
      targets: plan.items.slice(0, 8).map((i) => i.target),
      skipped: plan.skipped.length
    };
  }
  if (plan.kind === 'exe') return { kind: 'exe', exe: abs(patchRoot, plan.exe), skipped: plan.skipped.length };
  return { kind: 'unknown' };
}

/** 重ねる型が、いま本体に当たっているか（重ねるファイルが全部、同じ大きさで本体にある） */
export async function overlayInPlace(items: OverlayItem[], baseRoot: string): Promise<boolean> {
  if (items.length === 0) return false;
  for (const item of items) {
    const st = await fs.stat(abs(baseRoot, item.target)).catch(() => null);
    if (!st || st.size !== item.size) return false;
  }
  return true;
}

/** 本体のフォルダの中に収まる相対パスか（「..」で外へ出ない） */
function inside(root: string, rel: string): string {
  const target = path.resolve(root, ...rel.split('/'));
  const base = path.resolve(root);
  if (!target.toLowerCase().startsWith(base.toLowerCase() + path.sep)) throw new Error(t('本体のフォルダの外を指すファイルがあるため、当てられません: {0}', { 0: rel }));
  return target;
}

/**
 * 重ねる型を当てる。置き換える本体のファイルは backupDir に写してから上書きする。
 * 途中で失敗したら、それまでに当てたぶんを戻してから知らせる。
 * @returns 当てたファイル（元に戻すときに使う）
 */
export async function applyOverlay(items: OverlayItem[], patchRoot: string, baseRoot: string, backupDir: string): Promise<PatchManifestItem[]> {
  const done: PatchManifestItem[] = [];
  try {
    for (const item of items) {
      const target = inside(baseRoot, item.target);
      const existed = await fs.stat(target).then((s) => s.isFile(), () => false);
      if (existed) {
        const saved = inside(backupDir, item.target);
        await fs.mkdir(path.dirname(saved), { recursive: true });
        await fs.copyFile(target, saved);
      }
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.copyFile(abs(patchRoot, item.rel), target);
      done.push({ target: item.target, created: !existed });
    }
    return done;
  } catch (err) {
    await undoOverlay(done, baseRoot, backupDir).catch(() => undefined);
    throw err;
  }
}

/** 重ねる型を外す。足したファイルは消し、置き換えたファイルは退避しておいたものを戻す。済んだら退避先を消す */
export async function undoOverlay(manifest: PatchManifestItem[], baseRoot: string, backupDir: string): Promise<void> {
  for (const item of [...manifest].reverse()) {
    const target = inside(baseRoot, item.target);
    if (item.created) await fs.rm(target, { force: true });
    else await fs.copyFile(inside(backupDir, item.target), target);
  }
  await fs.rm(backupDir, { recursive: true, force: true });
}

/**
 * 重ねる型を当てる（紐付けどおりに）。前に当てたものが本体の入れ直しで外れていたら、古い退避は捨てて当て直す。
 * @param backupRoot 退避先を作る場所（アプリのデータフォルダの中）
 * @returns 当てたファイル数（もう当たっていれば 0）
 */
export async function applyOverlayLink(repo: Repo, link: PatchLink, backupRoot: string): Promise<number> {
  const [baseRoot, patchRoot] = await Promise.all([baseRootOf(repo, link.baseRef), patchRootOf(repo, link.patchRef)]);
  if (!baseRoot || !patchRoot) throw new Error(t('本体かパッチのフォルダが見つかりません'));
  const plan = await planOf(patchRoot, baseRoot, link.kind === 'overlay' ? link.fromRel : null);
  if (plan.kind !== 'overlay') throw new Error(t('ファイルを重ねる型のパッチではありません'));
  if (await overlayInPlace(plan.items, baseRoot)) return 0;
  if (link.backupDir) await fs.rm(link.backupDir, { recursive: true, force: true });
  const backupDir = path.join(backupRoot, `${link.patchRef}-${Date.now()}`);
  const manifest = await applyOverlay(plan.items, patchRoot, baseRoot, backupDir);
  repo.patchLinks.markApplied(link.patchRef, { kind: 'overlay', fromRel: plan.from, appliedTo: baseRoot, manifest, backupDir });
  return manifest.length;
}

/**
 * 展開が済んだあとに呼ぶ。一度当てた重ねる型のパッチが、本体・パッチを展開し直して外れていたら当て直す
 * （「元に戻す」で外したものは当て直さない）。
 * @returns 当て直したパッチ
 */
export async function reapplyAfterExtract(repo: Repo, productRef: number, backupRoot: string): Promise<PatchLink[]> {
  const links = [repo.patchLinks.get(productRef), ...repo.patchLinks.forBase(productRef)].filter(
    (l): l is PatchLink => !!l && l.kind === 'overlay' && l.appliedAt !== null
  );
  const done: PatchLink[] = [];
  for (const link of links) {
    try {
      const n = await applyOverlayLink(repo, link, backupRoot);
      if (n > 0) {
        console.log(`[patch] 展開し直したので、追加パッチを当て直しました（${n} ファイル）`);
        done.push(link);
      }
    } catch (err) {
      console.warn('[patch] 追加パッチを当て直せませんでした:', err);
    }
  }
  return done;
}

// ── exe 型（パッチ作者のアップデータで当てる） ─────────────────

/** フォルダの中のファイル（相対パス → 大きさ:更新日時）。アップデータの前後で比べる */
export async function snapshot(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (dir: string, rel: string): Promise<void> => {
    const items = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    await Promise.all(
      items
        .filter((i) => i.isFile())
        .map(async (i) => {
          const st = await fs.stat(path.join(dir, i.name)).catch(() => null);
          if (st) out.set(rel ? `${rel}/${i.name}` : i.name, `${st.size}:${Math.round(st.mtimeMs)}`);
        })
    );
    for (const d of items.filter((i) => i.isDirectory())) await walk(path.join(dir, d.name), rel ? `${rel}/${d.name}` : d.name);
  };
  await walk(root, '');
  return out;
}

/** 前後で増えた・変わったファイル */
export function changedFiles(before: Map<string, string>, after: Map<string, string>): string[] {
  return [...after].filter(([rel, stamp]) => before.get(rel) !== stamp).map(([rel]) => rel);
}

const SAVE_DIR = /^(?:save|saves|savedata|save_data)$/i;

/** 本体のセーブ（save フォルダ。2 段下まで）を退避先へ写す。@returns 写したファイル数 */
export async function backupSaves(baseRoot: string, dest: string): Promise<number> {
  let count = 0;
  const visit = async (dir: string, rel: string, depth: number): Promise<void> => {
    const items = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const d of items.filter((i) => i.isDirectory())) {
      const childRel = rel ? `${rel}/${d.name}` : d.name;
      if (SAVE_DIR.test(d.name)) {
        await fs.cp(path.join(dir, d.name), abs(dest, childRel), { recursive: true });
        count += (await snapshot(path.join(dir, d.name))).size;
      } else if (depth < 2) {
        await visit(path.join(dir, d.name), childRel, depth + 1);
      }
    }
  };
  await visit(baseRoot, '', 0);
  return count;
}
