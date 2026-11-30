import { t } from '@shared/i18n';
import { PLAY_KINDS, summarizePlay, type PlayKind, type PlayTimeSummary } from '@shared/playTime';
import { app, dialog, ipcMain } from 'electron';
import { PlayTracker, ProcessWatcher, UsageRecorder } from '../play/playTracker';
import type { IpcServices } from './services';

const TRACK_SETTING = 'play.track';

/**
 * 利用時間（設定の「全般」でオン・オフ。既定はオン）。記録はこの PC の中（ライブラリのデータ）にだけ置く。
 * - ゲーム: このアプリの「▶ 起動」で起動したときだけ数える。動いているプロセスを見るのは、起動したゲームを見張っている間だけ
 * - 内部ビューア: 画像・マンガ・PDF・テキストは見ている間（窓が見えていて、しばらく操作がある間）、ボイス・動画は再生している間。
 *   ビューアが usage:beat / usage:end で知らせてくる。外のビューア（NeeView など）で開いたものは数えない
 */
export function registerPlayIpc({ repo, send, getWindow }: Pick<IpcServices, 'repo' | 'send' | 'getWindow'>) {
  const onChanged = (productRef: number): void => send('play:changed', { productRef });
  const tracker = new PlayTracker({ repo, onChanged });
  // 内部ビューアで見始めた・やめたときは、一覧にも知らせる（利用日順は利用時間の記録の最後でも並ぶので、読み直して先頭に出す）
  const usage = new UsageRecorder({
    repo,
    onChanged: (productRef) => {
      onChanged(productRef);
      send('library:changed', { productRef });
    }
  });
  const watcher = new ProcessWatcher((processes, now) => {
    try {
      tracker.observe(processes, now);
    } catch (err) {
      console.warn('[play] プレイ時間を記録できませんでした:', err);
    }
    // 見張るものが無くなったら、プロセスを見るのもやめる
    if (!tracker.active()) watcher.stop();
  });
  const enabled = (): boolean => repo.getSetting(TRACK_SETTING) !== '0';
  app.on('before-quit', () => watcher.stop());

  /** 「▶ 起動」で起動した（install:launch から呼ぶ） */
  const launched = (productRef: number): void => {
    if (!enabled()) return;
    tracker.arm(productRef);
    watcher.start();
  };

  const summary = (productRef: number): PlayTimeSummary => {
    const now = Date.now();
    const active: PlayKind | null = tracker.isPlaying(productRef) ? 'game' : usage.activeKind(productRef, now);
    return summarizePlay(repo.play.sessions(productRef), now, active);
  };
  const isKind = (kind: unknown): kind is PlayKind => PLAY_KINDS.includes(kind as PlayKind) && kind !== 'game';

  ipcMain.handle('play:summary', (_e, productRef: number): PlayTimeSummary => summary(productRef));
  ipcMain.handle('play:settings', () => ({ enabled: enabled() }));
  ipcMain.handle('play:setEnabled', (_e, on: boolean) => {
    repo.setSetting(TRACK_SETTING, on ? '1' : '0');
    if (!on) {
      watcher.stop();
      tracker.stopAll();
      usage.stopAll();
    }
    return { enabled: enabled() };
  });
  /** 内部ビューアで見ている・再生している（使っている間、一定の間隔で届く） */
  ipcMain.handle('usage:beat', (_e, productRef: number, kind: PlayKind) => {
    if (!enabled() || !isKind(kind) || !repo.getProduct(productRef)) return;
    usage.beat(productRef, kind, Date.now());
  });
  /** 見るのをやめた・止めた。at は終わった時刻（放置で止めたときは最後に操作した時刻） */
  ipcMain.handle('usage:end', (_e, productRef: number, kind: PlayKind, at: number) => {
    if (!isKind(kind)) return;
    usage.end(productRef, kind, Number.isFinite(at) ? at : Date.now(), Date.now());
  });
  /** その作品の記録を消す（確かめてから） */
  ipcMain.handle('play:clear', async (_e, productRef: number): Promise<PlayTimeSummary> => {
    const title = repo.getProduct(productRef)?.title ?? '';
    const options = {
      type: 'warning' as const,
      buttons: [t('消す'), t('キャンセル')],
      defaultId: 1,
      cancelId: 1,
      message: t('「{title}」の利用時間の記録を消しますか？', { title }),
      detail: t('累計・週ごとの時間が 0 に戻ります。元に戻せません。')
    };
    const win = getWindow();
    const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    if (response === 0) {
      repo.play.clear(productRef);
      send('library:changed', { productRef });
    }
    return summary(productRef);
  });

  return { tracker, launched };
}
