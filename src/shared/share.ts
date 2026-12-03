/**
 * 結果を画像にして共有する（ティア表・統計）。画面とメインで同じ決まりを使う。
 * 共有の行き先（コピー・保存。あとから足すもの）は画面の lib/share.ts に並べる
 */

export type ImageFormat = 'png' | 'jpg' | 'webp';

export const IMAGE_FORMATS: Record<ImageFormat, { mime: string; ext: string; label: string }> = {
  png: { mime: 'image/png', ext: 'png', label: 'PNG' },
  jpg: { mime: 'image/jpeg', ext: 'jpg', label: 'JPEG' },
  webp: { mime: 'image/webp', ext: 'webp', label: 'WebP' }
};

export const isImageFormat = (value: unknown): value is ImageFormat => typeof value === 'string' && value in IMAGE_FORMATS;

/** 共有する画像の大きさの上限（これより大きいものは受け取らない） */
export const MAX_SHARE_IMAGE_BYTES = 64 * 1024 * 1024;

/** ファイル名に使えない文字を _ にし、長さをそろえる。空なら fallback */
export function safeFileName(name: unknown, fallback = 'image'): string {
  const cleaned = String(name ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}
