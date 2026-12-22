import fs from 'node:fs/promises';
import path from 'node:path';
import { BrowserWindow } from 'electron';
import { t } from '@shared/i18n';
import { devRendererUrl, guardAppWindow, rendererFile } from '../security/appPages';

/**
 * PDF をページごとの画像にする。
 *
 * 描画はアプリに同梱している pdf.js に任せる（外部ツールを増やさない）。pdf.js は画面側で動かすので、
 * 隠しウィンドウでアプリの画面を `#pdfjob` で開き、PDF の読み出しと画像の書き込みだけをこちらで受け持つ。
 * 受け口は `webContents.ipc` に付けるので、この窓からしか呼べない（ファイルの場所は画面側に渡さない）。
 */

/** 1 ページも進まないまま、これだけ経ったらやめる */
const STALL_MS = 5 * 60_000;

const windows = new Set<BrowserWindow>();

/** 開いている窓が、PDF を画像にする隠しウィンドウだけか */
export function onlyPdfWindowsLeft(): boolean {
  const all = BrowserWindow.getAllWindows();
  return all.length > 0 && all.every((w) => windows.has(w));
}

/** PDF の中に JPEG で圧縮された画像があるか（あれば PNG にすると何倍にも膨らむので、JPEG で書き出す） */
async function hasJpeg(file: fs.FileHandle, size: number): Promise<boolean> {
  const word = '/DCTDecode';
  const chunk = Buffer.alloc(4 * 1024 * 1024);
  for (let pos = 0; pos < size; pos += chunk.length - word.length) {
    const { bytesRead } = await file.read(chunk, 0, chunk.length, pos);
    if (bytesRead === 0) break;
    if (chunk.subarray(0, bytesRead).includes(word)) return true;
  }
  return false;
}

/** @returns 書き出したページ数。全ページそろわなければ例外 */
export async function pdfToImages(
  pdf: string,
  outDir: string,
  opts: { signal: AbortSignal; onProgress: (page: number, total: number) => void }
): Promise<number> {
  if (opts.signal.aborted) throw new Error(t('中止しました'));
  const file = await fs.open(pdf, 'r');
  let win: BrowserWindow | null = null;
  let stall: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const { size } = await file.stat();
    const jpeg = await hasJpeg(file, size);
    let written = 0;
    let expected = 0;
    win = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    });
    const opened = win;
    windows.add(opened);
    opened.on('closed', () => windows.delete(opened));
    guardAppWindow(opened, () => undefined);

    await new Promise<void>((resolve, reject) => {
      const alive = (): void => {
        clearTimeout(stall);
        stall = setTimeout(() => reject(new Error(t('PDF の変換が進まなくなったので、やめました。'))), STALL_MS);
      };
      alive();
      onAbort = () => reject(new Error(t('中止しました')));
      opts.signal.addEventListener('abort', onAbort, { once: true });
      if (opts.signal.aborted) onAbort();
      opened.webContents.on('render-process-gone', (_e, details) =>
        reject(new Error(t('PDF の変換中に描画が止まりました（{0}）。', { 0: details.reason })))
      );

      opened.webContents.ipc.handle('pdfjob:open', () => ({ size, jpeg }));
      opened.webContents.ipc.handle('pdfjob:read', async (_e, begin: number, end: number) => {
        const length = Math.max(0, Math.min(end, size) - begin);
        const bytes = new Uint8Array(length);
        let got = 0;
        while (got < length) {
          const { bytesRead } = await file.read(bytes, got, length - got, begin + got);
          if (bytesRead === 0) throw new Error('unexpected end of file');
          got += bytesRead;
        }
        return bytes;
      });
      opened.webContents.ipc.handle('pdfjob:page', async (_e, page: number, total: number, bytes: Uint8Array) => {
        if (page !== written + 1 || page > total || bytes.length === 0) throw new Error(`invalid page ${page}/${total}`);
        const digits = Math.max(3, String(total).length);
        await fs.writeFile(path.join(outDir, `${String(page).padStart(digits, '0')}.${jpeg ? 'jpg' : 'png'}`), bytes);
        written = page;
        expected = total;
        alive();
        opts.onProgress(page, total);
      });
      opened.webContents.ipc.handle('pdfjob:end', (_e, error: string | null) => {
        if (error) reject(new Error(t('PDF を画像にできませんでした: {0}', { 0: error })));
        else resolve();
      });

      const dev = devRendererUrl();
      (dev ? opened.loadURL(`${dev}#pdfjob`) : opened.loadFile(rendererFile(), { hash: 'pdfjob' })).catch(reject);
    });
    if (written === 0 || written !== expected) throw new Error(t('PDF を画像にできませんでした: {0}', { 0: `${written}/${expected}` }));
    return written;
  } finally {
    clearTimeout(stall);
    if (onAbort) opts.signal.removeEventListener('abort', onAbort);
    if (win && !win.isDestroyed()) win.destroy();
    await file.close().catch(() => undefined);
  }
}
