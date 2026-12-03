import { t } from '@shared/i18n';
import { ipcMain,shell } from 'electron';
import { DLSITE_PARTITION } from '../sites/dlsite/client';
import { DMM_PARTITION } from '../sites/dmm/client';
import { prepareBookViewer } from '../sites/dmm/book';
import { videoPartUrl } from '../sites/dmm/video';
import { openExternalWeb,openSiteBrowser } from '../viewer/siteBrowser';
import type { IpcServices } from './services';

export function registerBrowserIpc({ repo, send }: Pick<IpcServices, "repo" | "send">) {
  /** エクスプローラでファイルの場所を開く */
  ipcMain.handle('shell:showInFolder', (_e, filePath: string) => {
    shell.showItemInFolder(filePath);
  });

  ipcMain.handle('shell:openPath', (_e, filePath: string) => shell.openPath(filePath));

  /**
   * 作品の「ブラウザで読む・遊ぶ・再生」をアプリの中の窓で開く。開けるのはその作品の導線だけ。
   * DMM 動画は、ストリーミング（公式の HTML5 プレイヤー）と、ダウンロード画面（作品ページ。公式のボタンから DMM プレイヤーに渡す）をアプリ内で開く。
   * @returns inApp: アプリ内で開いたか
   */
  ipcMain.handle('browser:open', async (_e, productRef: number, url: string, external?: boolean) => {
    const product = repo.getProduct(productRef);
    if (!product) throw new Error(t('作品が見つかりません'));
    // 電子書籍は巻ごとの「読む」も、その作品の導線として受ける
    const volume = product.volumes?.owned.find((v) => v.streamingUrl === url);
    const link = product.links.find((l) => l.url === url) ?? (volume ? { label: '読む', url, kind: 'stream' as const } : undefined);
    if (!link && product.detailUrl !== url) throw new Error(t('この作品の導線ではありません'));
    if (link?.kind === 'stream' && repo.markViewed(productRef)) send('library:changed', { productRef });
    const videoStream = product.floorId === 'video' && link?.kind === 'stream';
    const target = videoStream ? videoPartUrl(url) : url;
    // DMM 動画の公式プレイヤーは、アプリ内の窓では DRM のエラー（V6007）で再生できない（実機で確認）。外部ブラウザで開く
    if (external || videoStream || !link || link.kind === 'download' || link.kind === 'page') {
      await openExternalWeb(target);
      return { inApp: false, reason: null };
    }
    // 本のビューアは、窓で開く前にセッションを起こしておく（切れた Cookie が残っていると窓の中では自動ログインが走らない）
    if (product.siteId === 'dmm' && product.floorId === 'book') await prepareBookViewer(target);
    openSiteBrowser(target, { partition: product.siteId === 'dlsite' ? DLSITE_PARTITION : DMM_PARTITION, title: product.title });
    return { inApp: true, reason: null };
  });

}
