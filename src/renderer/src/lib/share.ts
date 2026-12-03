import { t } from '@shared/i18n';
import { IMAGE_FORMATS, type ImageFormat } from '@shared/share';

/**
 * 共有する画像の元。ティア表・統計など、画像にできる結果がこれを渡す。
 * 行き先（コピー・保存など）は、画像を作る側を知らずに render を呼ぶだけ
 */
export interface ShareSource {
  /** 保存するときのファイル名の元（拡張子なし） */
  name: string;
  /** 画像を作る。コピーは PNG を頼む */
  render: (format: ImageFormat) => Promise<Uint8Array>;
}

/**
 * 共有の行き先。足すときはここに並べる（SNS へ送る・別の形式で保存する など）。
 * run は結果の知らせ（取り消したら null）を返す。失敗は例外で知らせる
 */
export interface ShareAction {
  id: string;
  label: () => string;
  hint?: () => string;
  run: (source: ShareSource) => Promise<string | null>;
}

const copyImage: ShareAction = {
  id: 'copy',
  label: () => t('画像をコピー'),
  hint: () => t('SNS やチャットにそのまま貼り付けられます'),
  run: async (source) => {
    await window.api.share.copyImage(await source.render('png'));
    return t('画像をコピーしました。');
  }
};

const saveAs = (format: ImageFormat): ShareAction => ({
  id: `save-${format}`,
  label: () => t('{0} で保存…', { 0: IMAGE_FORMATS[format].label }),
  run: async (source) => {
    const saved = await window.api.share.saveImage(await source.render(format), source.name, format);
    return saved ? t('画像を保存しました: {path}', { path: saved }) : null;
  }
});

export const SHARE_ACTIONS: ShareAction[] = [copyImage, saveAs('png'), saveAs('jpg'), saveAs('webp')];

/** canvas を画像のバイト列にする（JPEG・WebP は画質つき） */
export async function canvasBytes(canvas: HTMLCanvasElement, format: ImageFormat, quality = 0.92): Promise<Uint8Array> {
  const { mime } = IMAGE_FORMATS[format] ?? IMAGE_FORMATS.png;
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, format === 'png' ? undefined : quality));
  if (!blob) throw new Error('canvas');
  return new Uint8Array(await blob.arrayBuffer());
}
