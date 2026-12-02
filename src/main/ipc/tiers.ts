import { app, dialog, ipcMain } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { t } from '@shared/i18n';
import {
  IMAGE_FORMATS,
  MAX_TIER_TEXT,
  MAX_TIER_UPLOAD_BYTES,
  sniffImage,
  type TierAddResult,
  type TierImageFormat,
  type TierLayout,
  type TierUpload
} from '@shared/tierList';
import type { IpcServices } from './services';

const MIME: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
/** 足した画像は表紙と同じ場所（libcover:// で見える）に、この名前で置く */
const PREFIX = 'tier-';

/** ティア表の窓口（作る・消す・項目を足す・並びを保存する・画像に書き出す） */
export function registerTiersIpc({ repo, getWindow }: Pick<IpcServices, 'repo' | 'getWindow'>) {
  const coversDir = (): string => path.join(app.getPath('userData'), 'covers');
  const nameOf = (value: unknown): string => {
    const trimmed = String(value ?? '').trim();
    if (!trimmed) throw new Error(t('ティア表の名前を入れてください。'));
    return trimmed.slice(0, 100);
  };

  /** どの表も使わなくなった、足した画像を消す */
  const sweepImages = (): void => {
    const used = repo.tiers.usedImageFiles();
    let names: string[] = [];
    try {
      names = fs.readdirSync(coversDir());
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.startsWith(PREFIX) || used.has(name)) continue;
      fs.promises.rm(path.join(coversDir(), name), { force: true }).catch(() => undefined);
    }
  };

  ipcMain.handle('tiers:list', () => repo.tiers.list());
  ipcMain.handle('tiers:get', (_e, id: number) => repo.tiers.get(id));
  ipcMain.handle('tiers:create', (_e, name: string) => repo.tiers.create(nameOf(name)));
  ipcMain.handle('tiers:duplicate', (_e, id: number) => {
    const source = repo.tiers.get(id);
    if (!source) return null;
    return repo.tiers.duplicate(id, t('{name} のコピー', { name: source.name }).slice(0, 100));
  });
  ipcMain.handle('tiers:rename', (_e, id: number, name: string) => repo.tiers.rename(id, nameOf(name)));
  ipcMain.handle('tiers:delete', (_e, id: number) => {
    repo.tiers.remove(id);
    sweepImages();
  });
  ipcMain.handle('tiers:add', (_e, id: number, productRefs: number[]) => repo.tiers.add(id, productRefs ?? []));
  ipcMain.handle('tiers:save', (_e, id: number, layout: TierLayout) => {
    repo.tiers.save(id, layout);
    sweepImages();
  });

  /** 文字だけの項目を足す */
  ipcMain.handle('tiers:addText', (_e, id: number, text: string): TierAddResult => {
    const label = String(text ?? '').trim().slice(0, MAX_TIER_TEXT);
    if (!label) throw new Error(t('文字を入れてください。'));
    return repo.tiers.addCustom(id, [{ imageFile: null, label }]);
  });

  /** 自分の画像を足す。中身で PNG・JPEG・WebP・GIF と確かめ、表紙と同じ場所に置く */
  ipcMain.handle('tiers:addImages', async (_e, id: number, files: TierUpload[]): Promise<TierAddResult> => {
    const entries: Array<{ imageFile: string; label: string }> = [];
    const rejected: string[] = [];
    fs.mkdirSync(coversDir(), { recursive: true });
    for (const file of Array.isArray(files) ? files : []) {
      const name = String(file?.name ?? '').slice(0, 200);
      const data = file?.data instanceof Uint8Array ? file.data : null;
      const kind = data && data.length <= MAX_TIER_UPLOAD_BYTES ? sniffImage(data) : null;
      if (!data || !kind) {
        rejected.push(name || '?');
        continue;
      }
      const imageFile = `${PREFIX}${crypto.createHash('sha1').update(data).digest('hex')}.${kind}`;
      const target = path.join(coversDir(), imageFile);
      if (!fs.existsSync(target)) await fs.promises.writeFile(target, data);
      entries.push({ imageFile, label: (path.parse(name).name || name).slice(0, MAX_TIER_TEXT) });
    }
    const result = repo.tiers.addCustom(id, entries);
    sweepImages(); // 上限で入らなかった画像は置いたままにしない
    return { ...result, rejected };
  });

  /**
   * 画像に書き出すための画像（data: URL、項目の id ごと）。画面の libcover:// の画像は canvas に描くと書き出せなくなるので、
   * 中身を渡す。手元に画像が無い項目は入らない
   */
  ipcMain.handle('tiers:covers', (_e, id: number): Record<number, string> => {
    const out: Record<number, string> = {};
    for (const { id: itemId, file } of repo.tiers.imageFiles(id)) {
      const name = path.basename(file);
      try {
        const mime = MIME[path.extname(name).toLowerCase()] ?? 'image/jpeg';
        out[itemId] = `data:${mime};base64,${fs.readFileSync(path.join(coversDir(), name)).toString('base64')}`;
      } catch {
        /* 読めない画像は、名前を描く */
      }
    }
    return out;
  });

  /** 保存先を選ばせて、画像（PNG・JPEG・WebP）を書く。取り消したら null */
  ipcMain.handle('tiers:exportImage', async (_e, image: Uint8Array, defaultName: string, format: TierImageFormat = 'png'): Promise<string | null> => {
    if (!(image instanceof Uint8Array) || image.length === 0) throw new Error('bad image');
    const kind = IMAGE_FORMATS[format];
    if (!kind) throw new Error('bad format');
    const safeName = String(defaultName || 'tier').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
    const options = {
      defaultPath: path.join(app.getPath('downloads'), `${safeName}.${kind.ext}`),
      filters: [{ name: kind.label, extensions: format === 'jpg' ? ['jpg', 'jpeg'] : [kind.ext] }]
    };
    const win = getWindow();
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    await fs.promises.writeFile(result.filePath, image);
    return result.filePath;
  });
}
