import { app, clipboard, ClipboardItem, dialog, ipcMain } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { IMAGE_FORMATS, MAX_SHARE_IMAGE_BYTES, isImageFormat, safeFileName, type ImageFormat } from '@shared/share';
import type { IpcServices } from './services';

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const isPng = (bytes: Uint8Array): boolean => PNG_MAGIC.every((b, i) => bytes[i] === b);

const checkImage = (image: unknown): Uint8Array => {
  if (!(image instanceof Uint8Array) || image.length === 0 || image.length > MAX_SHARE_IMAGE_BYTES) throw new Error('bad image');
  return image;
};

/**
 * 結果の画像を共有する窓口（ティア表・統計）。
 * - 保存: 利用者が選んだ場所に 1 つのファイルを書くだけ
 * - コピー: クリップボードに画像を置く（PNG・JPEG）
 * どちらも外へは通信しない
 */
export function registerShareIpc({ getWindow }: Pick<IpcServices, 'getWindow'>) {
  /** 保存先を選ばせて、画像（PNG・JPEG・WebP）を書く。取り消したら null */
  ipcMain.handle('share:saveImage', async (_e, image: Uint8Array, defaultName: string, format: ImageFormat = 'png'): Promise<string | null> => {
    const bytes = checkImage(image);
    if (!isImageFormat(format)) throw new Error('bad format');
    const kind = IMAGE_FORMATS[format];
    const options = {
      defaultPath: path.join(app.getPath('downloads'), `${safeFileName(defaultName)}.${kind.ext}`),
      filters: [{ name: kind.label, extensions: format === 'jpg' ? ['jpg', 'jpeg'] : [kind.ext] }]
    };
    const win = getWindow();
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    await fs.promises.writeFile(result.filePath, bytes);
    return result.filePath;
  });

  /** 画像（PNG）をクリップボードに置く。貼り付け先が広く受け取れる PNG だけにする */
  ipcMain.handle('share:copyImage', async (_e, image: Uint8Array): Promise<boolean> => {
    const bytes = checkImage(image);
    if (!isPng(bytes)) throw new Error('bad image');
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(bytes)], { type: 'image/png' }) })]);
    return true;
  });
}
