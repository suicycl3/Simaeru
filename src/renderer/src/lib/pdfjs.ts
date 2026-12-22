import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

// pdf.js（Apache-2.0）。重い描画はワーカーに任せる
pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * 日本語の PDF で、フォントを埋め込まずに定義済みの CMap（UniJIS-UCS2-H など）を使っているものは、
 * pdf.js の CMap が無いと文字を正しく読めない。標準の 14 フォント（Symbol など）も同じ。
 * どちらも pdfjs-dist に入っているので、ビルドに同梱して名前から引く。
 */
const CMAP_URLS = import.meta.glob('../../../../node_modules/pdfjs-dist/cmaps/*.bcmap', {
  query: '?url',
  import: 'default',
  eager: true
}) as Record<string, string>;
// フォントの実体だけを取り込む。ライセンス文（LICENSE_FOXIT など）まで拾うと、
// 拡張子の無いファイルが `名前-ハッシュ.` の形で出力され、Windows が扱えない名前になる
const FONT_URLS = import.meta.glob('../../../../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}', {
  query: '?url',
  import: 'default',
  eager: true
}) as Record<string, string>;
const byBaseName = (urls: Record<string, string>): Map<string, string> =>
  new Map(Object.entries(urls).map(([file, url]) => [file.split('/').pop() ?? file, url]));
const cmapUrls = byBaseName(CMAP_URLS);
const fontUrls = byBaseName(FONT_URLS);

async function fetchBytes(url: string | undefined, what: string): Promise<Uint8Array> {
  if (!url) throw new Error(`${what} が見つかりません`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${what} を読めませんでした（HTTP ${res.status}）`);
  return new Uint8Array(await res.arrayBuffer());
}

class BundledCMapReaderFactory {
  constructor(_opts: { baseUrl?: string | null; isCompressed?: boolean }) {}
  async fetch({ name }: { name: string }): Promise<{ cMapData: Uint8Array; isCompressed: boolean }> {
    return { cMapData: await fetchBytes(cmapUrls.get(`${name}.bcmap`), `CMap ${name}`), isCompressed: true };
  }
}

class BundledStandardFontDataFactory {
  constructor(_opts: { baseUrl?: string | null }) {}
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    return fetchBytes(fontUrls.get(filename), `フォント ${filename}`);
  }
}

/** getDocument に渡す、同梱した CMap・フォントの読み方（pdf.js が使うのは constructor と fetch だけ） */
export const PDF_ASSETS = {
  CMapReaderFactory: BundledCMapReaderFactory,
  StandardFontDataFactory: BundledStandardFontDataFactory,
  useWorkerFetch: false
};

export { pdfjs };
