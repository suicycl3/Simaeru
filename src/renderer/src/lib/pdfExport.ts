import type { PDFPageProxy } from 'pdfjs-dist';
import { t } from '@shared/i18n';
import { pdfjs, PDF_ASSETS } from './pdfjs';

/**
 * PDF をページごとの画像にする（隠しウィンドウの中で動く。main の media/pdfToImages.ts）。
 *
 * マンガ・CG の PDF は「1 ページに画像 1 枚」がほとんどなので、その画像の元の画素数で描く。
 * 決まった dpi で描くと、縮んで細部が失われたり、引き伸ばされてぼけたりする。
 */

/** 画像がほとんど無いページ（文字や線だけ）を描く密度 */
const VECTOR_DPI = 300;
/** 文字も載っているページは、画像が小さくても長辺がこれ以上になるように描く */
const TEXT_LONG_SIDE = 2400;
/** キャンバスの上限（Chromium は 1 辺 16384 まで） */
const MAX_SIDE = 16384;
const MAX_PIXELS = 160_000_000;
const JPEG_QUALITY = 0.95;

type Matrix = [number, number, number, number, number, number];

/** ページを何画素で描くか。いちばん大きく載っている画像の 1 画素が、そのまま 1 画素になる大きさ */
async function pageSize(page: PDFPageProxy): Promise<{ width: number; height: number }> {
  const view = page.getViewport({ scale: 1 });
  const { fnArray, argsArray } = await page.getOperatorList({ intent: 'print' });
  const { OPS, Util } = pdfjs;
  let ctm = view.transform as Matrix;
  const stack: Matrix[] = [];
  let covered = 0;
  let hasText = false;
  let best: { area: number; x: number; y: number; turned: boolean; w: number; h: number } | null = null;
  for (let i = 0; i < fnArray.length; i++) {
    const args = argsArray[i];
    switch (fnArray[i]) {
      case OPS.save:
        stack.push(ctm);
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
        ctm = stack.pop() ?? ctm;
        break;
      case OPS.transform:
        ctm = Util.transform(ctm, args) as Matrix;
        break;
      case OPS.paintFormXObjectBegin:
        stack.push(ctm);
        if (args?.[0]) ctm = Util.transform(ctm, args[0]) as Matrix;
        break;
      case OPS.showText:
        hasText = true;
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject: {
        const [w, h] = fnArray[i] === OPS.paintImageXObject ? [args[1], args[2]] : [args[0]?.width, args[0]?.height];
        const x = Math.hypot(ctm[0], ctm[1]);
        const y = Math.hypot(ctm[2], ctm[3]);
        if (!(w > 0 && h > 0 && x > 0 && y > 0)) break;
        covered += x * y;
        if (!best || x * y > best.area) best = { area: x * y, x, y, turned: Math.abs(ctm[1]) > Math.abs(ctm[0]), w, h };
        break;
      }
    }
  }

  let width: number;
  let height: number;
  if (best && covered >= view.width * view.height * 0.3) {
    // 横と縦の密度は別々に取る（ページの大きさは端数が丸められていて、片方から求めると 1 画素ずれる）
    const dx = best.w / best.x;
    const dy = best.h / best.y;
    const long = Math.max(view.width, view.height);
    const boost = hasText ? Math.max(1, TEXT_LONG_SIDE / (long * Math.max(dx, dy))) : 1;
    width = view.width * (best.turned ? dy : dx) * boost;
    height = view.height * (best.turned ? dx : dy) * boost;
  } else {
    width = (view.width * VECTOR_DPI) / 72;
    height = (view.height * VECTOR_DPI) / 72;
  }
  const shrink = Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
  return { width: Math.max(1, Math.round(width * shrink)), height: Math.max(1, Math.round(height * shrink)) };
}

async function renderPage(page: PDFPageProxy, jpeg: boolean): Promise<Uint8Array> {
  const { width, height } = await pageSize(page);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const canvasContext = canvas.getContext('2d', { alpha: false });
  if (!canvasContext) throw new Error('canvas');
  const viewport = page.getViewport({ scale: 1 });
  // intent: 'print' … 画面向けの描画は requestAnimationFrame を待つので、隠しウィンドウでは進まない
  await page.render({
    canvasContext,
    viewport,
    transform: [width / viewport.width, 0, 0, height / viewport.height, 0, 0],
    intent: 'print'
  }).promise;
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, jpeg ? 'image/jpeg' : 'image/png', JPEG_QUALITY));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error(`canvas ${width}x${height}`);
  return new Uint8Array(await blob.arrayBuffer());
}

export async function runPdfExport(): Promise<void> {
  const job = window.api.pdfJob;
  try {
    const { size, jpeg } = await job.open();
    await new Promise<void>((resolve, reject) => {
      // 数百 MB の PDF を丸ごと渡さず、要るところだけ読む
      const range = new pdfjs.PDFDataRangeTransport(size, null);
      range.requestDataRange = (begin: number, end: number): void => {
        job.read(begin, end).then((bytes) => range.onDataRange(begin, bytes), reject);
      };
      const task = pdfjs.getDocument({ range, rangeChunkSize: 1024 * 1024, disableAutoFetch: true, disableStream: true, ...PDF_ASSETS });
      void (async () => {
        const doc = await task.promise;
        for (let n = 1; n <= doc.numPages; n++) {
          const page = await doc.getPage(n);
          await job.page(n, doc.numPages, await renderPage(page, jpeg));
          page.cleanup();
        }
      })().then(resolve, reject);
    });
    await job.end(null);
  } catch (err) {
    const locked = err instanceof Error && err.name === 'PasswordException';
    await job.end(locked ? t('パスワード付きの PDF です') : err instanceof Error ? err.message : String(err));
  }
}
