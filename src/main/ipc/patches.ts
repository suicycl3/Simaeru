import { t } from '@shared/i18n';
import { looksLikePatch, rankPatchBases } from '@shared/patchRules';
import type { PatchBaseCandidate, PatchLink, PatchStatus } from '@shared/types';
import { app, clipboard, dialog, ipcMain } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { runAndWatch } from '../install/processWatch';
import {
  applyOverlayLink,
  backupSaves,
  baseRootOf,
  changedFiles,
  overlayInPlace,
  patchRootOf,
  planOf,
  planView,
  reapplyAfterExtract,
  snapshot,
  undoOverlay
} from '../patch/patchService';
import type { IpcServices } from './services';

/**
 * 追加パッチ・DLC を本体に当てる（詳細の「追加パッチ」）。
 * - どの本体に当てるかは、ユーザーが選ぶ（候補を近い順に出すだけ）
 * - 重ねる型: 「当てる」で当てる。一度当てたものは、本体・パッチを展開し直して外れたときに自動で当て直す
 * - exe 型: パッチ作者のアップデータを起動するところまで。当てる先はアップデータの画面でユーザーが選ぶ
 */
export function registerPatchIpc({ repo, getWindow, filesChanged, send }: Pick<IpcServices, 'repo' | 'getWindow' | 'filesChanged' | 'send'>) {
  const backupRoot = path.join(app.getPath('userData'), 'patch-backups');
  const newBackupDir = (patchRef: number): string => path.join(backupRoot, `${patchRef}-${Date.now()}`);
  const changed = (link: PatchLink): void => {
    filesChanged(link.baseRef);
    filesChanged(link.patchRef);
    send('library:changed', { productRef: null });
  };
  const requireLink = (patchRef: number): PatchLink => {
    const link = repo.patchLinks.get(patchRef);
    if (!link) throw new Error(t('当てる本体が選ばれていません'));
    return link;
  };

  async function status(productRef: number): Promise<PatchStatus> {
    const product = repo.getProduct(productRef);
    const patches = repo.patchLinks.forBase(productRef).map((l) => {
      const p = repo.getProduct(l.patchRef);
      return { productRef: l.patchRef, title: p?.title ?? '', productId: p?.productId ?? '', appliedAt: l.appliedAt };
    });
    const link = repo.patchLinks.get(productRef);
    const looks = !!product && looksLikePatch(product);
    if (!link) return { looksLikePatch: looks, link: null, patches };
    const base = repo.getProduct(link.baseRef);
    const [baseRoot, patchRoot] = await Promise.all([baseRootOf(repo, link.baseRef), patchRootOf(repo, productRef)]);
    let problem: string | null = null;
    let plan = null;
    let inPlace = false;
    if (!patchRoot) problem = t('パッチを展開すると当てられます（ダウンロードして展開してください）');
    else if (!baseRoot) problem = t('本体のフォルダが見つかりません。本体を展開するか、インストールして紐付けてください。');
    else {
      const p = await planOf(patchRoot, baseRoot, link.kind === 'overlay' ? link.fromRel : null);
      plan = planView(p, patchRoot);
      inPlace = p.kind === 'overlay' && (await overlayInPlace(p.items, baseRoot));
    }
    const inst = base?.installation;
    return {
      looksLikePatch: looks,
      link: {
        base: { id: link.baseRef, title: base?.title ?? '', productId: base?.productId ?? '', siteId: base?.siteId ?? '' },
        kind: link.kind,
        appliedAt: link.appliedAt,
        baseRoot,
        patchRoot,
        plan,
        problem,
        inPlace,
        baseLaunchable: !!inst && inst.state === 'installed' && (!!inst.executablePath || inst.kind === 'dmm_game_player')
      },
      patches
    };
  }

  /** 展開が済んだあとに呼ぶ。一度当てた重ねる型のパッチが外れていたら当て直す */
  async function afterExtract(productRef: number | null): Promise<void> {
    if (productRef === null) return;
    for (const link of await reapplyAfterExtract(repo, productRef, backupRoot)) changed(link);
  }

  ipcMain.handle('patch:status', (_e, productRef: number) => status(productRef));

  ipcMain.handle('patch:candidates', (_e, patchRef: number): PatchBaseCandidate[] => {
    const patch = repo.getProduct(patchRef);
    if (!patch) return [];
    return rankPatchBases(patch, repo.patchLinks.games()).map((p) => ({
      id: p.id, title: p.title, productId: p.productId, siteId: p.siteId, maker: p.maker, score: p.score
    }));
  });

  ipcMain.handle('patch:link', async (_e, patchRef: number, baseRef: number) => {
    const current = repo.patchLinks.get(patchRef);
    if (current?.appliedAt && current.kind === 'overlay') throw new Error(t('当ててあるパッチです。先に「元に戻す」で外してください。'));
    if (patchRef === baseRef || !repo.getProduct(baseRef)) throw new Error(t('その作品は本体に選べません'));
    repo.patchLinks.link(patchRef, baseRef);
    send('library:changed', { productRef: null });
    return status(patchRef);
  });

  ipcMain.handle('patch:unlink', async (_e, patchRef: number) => {
    const link = requireLink(patchRef);
    if (link.kind === 'overlay' && link.appliedAt) {
      const baseRoot = await baseRootOf(repo, link.baseRef);
      const patchRoot = await patchRootOf(repo, patchRef);
      const plan = baseRoot && patchRoot ? await planOf(patchRoot, baseRoot, link.fromRel) : null;
      if (baseRoot && plan?.kind === 'overlay' && (await overlayInPlace(plan.items, baseRoot))) {
        throw new Error(t('当ててあるパッチです。先に「元に戻す」で外してください。'));
      }
    }
    if (link.backupDir) await fs.rm(link.backupDir, { recursive: true, force: true });
    repo.patchLinks.unlink(patchRef);
    send('library:changed', { productRef: null });
    return status(patchRef);
  });

  /** 当てる。重ねる型はそのまま当て、exe 型は確かめてからアップデータを起動する */
  ipcMain.handle('patch:apply', async (_e, patchRef: number): Promise<{ status: PatchStatus; message: string | null }> => {
    const link = requireLink(patchRef);
    const [baseRoot, patchRoot] = await Promise.all([baseRootOf(repo, link.baseRef), patchRootOf(repo, patchRef)]);
    if (!baseRoot || !patchRoot) throw new Error(t('本体かパッチのフォルダが見つかりません'));
    const plan = await planOf(patchRoot, baseRoot, link.kind === 'overlay' ? link.fromRel : null);

    if (plan.kind === 'overlay') {
      const n = await applyOverlayLink(repo, link, backupRoot);
      changed(link);
      return { status: await status(patchRef), message: n > 0 ? t('{0} ファイルを本体に当てました', { 0: n }) : t('もう当ててあります') };
    }
    if (plan.kind !== 'exe') throw new Error(t('当て方が分かりませんでした。同梱の説明書に従って当ててください。'));

    const exe = path.join(patchRoot, ...plan.exe.split('/'));
    const base = repo.getProduct(link.baseRef);
    const options = {
      type: 'question' as const,
      buttons: [t('アップデータを起動'), t('キャンセル')],
      defaultId: 0,
      cancelId: 1,
      message: t('「{title}」にパッチを当てますか？', { title: base?.title ?? '' }),
      detail: t(
        'パッチのアップデータ（{name}）を起動します。当てる先を選ぶ画面では、本体のフォルダを選んでください（場所はコピーしておくので、貼り付けられます）:\n{root}\n\n起動する前に、本体のセーブ（save フォルダ）をアプリのデータフォルダに写しておきます。',
        { name: path.basename(exe), root: baseRoot }
      )
    };
    const win = getWindow();
    const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    if (response !== 0) return { status: await status(patchRef), message: null };

    const backupDir = newBackupDir(patchRef);
    const saves = await backupSaves(baseRoot, path.join(backupDir, 'save'));
    clipboard.writeText(baseRoot);
    const before = await snapshot(baseRoot);
    let result;
    try {
      result = await runAndWatch({ file: exe, args: '', cwd: path.dirname(exe) });
    } catch (err) {
      throw new Error(t('アップデータを起動できませんでした: {0}', { 0: err instanceof Error ? err.message : String(err) }));
    }
    if (result === 'canceled') return { status: await status(patchRef), message: null };
    const touched = changedFiles(before, await snapshot(baseRoot));
    const olds = touched.filter((rel) => /\.old$/i.test(rel));
    const updated = touched.length - olds.length;
    if (updated === 0) {
      if (saves === 0) await fs.rm(backupDir, { recursive: true, force: true });
      return { status: await status(patchRef), message: t('本体のフォルダは変わっていません。アップデータで別のフォルダを選んだか、途中でやめたようです。') };
    }
    repo.patchLinks.markApplied(patchRef, { kind: 'exe', appliedTo: baseRoot, backupDir: saves > 0 ? backupDir : null });
    if (saves === 0) await fs.rm(backupDir, { recursive: true, force: true });
    changed(link);
    const notes = [t('本体に当てました（変わったファイル {0} 件）', { 0: updated })];
    if (olds.length > 0) notes.push(t('アップデータの退避ファイル（*.old）が {0} 件残っています。動くのを確かめたら消してかまいません。', { 0: olds.length }));
    return { status: await status(patchRef), message: notes.join(t('・')) };
  });

  /** 重ねる型を外す（足したファイルを消し、置き換えたファイルを戻す） */
  ipcMain.handle('patch:undo', async (_e, patchRef: number): Promise<{ status: PatchStatus; message: string | null }> => {
    const link = requireLink(patchRef);
    if (link.kind !== 'overlay' || !link.appliedAt || !link.appliedTo || !link.backupDir) {
      throw new Error(t('元に戻せるのは、このアプリで重ねたパッチだけです'));
    }
    await undoOverlay(link.manifest, link.appliedTo, link.backupDir);
    repo.patchLinks.markUndone(patchRef);
    changed(link);
    return { status: await status(patchRef), message: t('パッチを外して、本体を元に戻しました') };
  });

  return { reapplyAfterExtract: afterExtract };
}
