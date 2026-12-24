import type { Creator } from '@shared/types';

/**
 * DLsite の作品ページ（www 側）から、play API に無いメタを読む純粋関数。
 *
 * play の works API が返すのは workno / 名前 / サークル / ジャンルID / 容量ぐらいで、
 * **説明文とスタッフ（シナリオ・イラスト・声優…）が無い**。どちらも作品ページにしかない。
 * HTML依存で壊れやすいので通信を持たない形に切り出し、実キャプチャで検証している
 * （tools/test-dlsite-store.mjs）。
 */

export interface DlsiteStoreMeta {
  description: string | null;
  /** 作者・シナリオ・イラスト・声優など。役割はページの見出しをそのまま使う */
  creators: Creator[];
  /** 「ジャンル」欄。play 側のジャンル名と重なるが、取りこぼしを埋める */
  tags: string[];
  /** 「ファイル容量」欄。"1.37GB" のような表示文字列 */
  fileSizeText: string | null;
  /**
   * 「作品情報/動作環境」の一覧（CPU・メモリ・必要解像度・DirectX など）。
   * PCゲーム(pro/soft)にしか無い。
   */
  spec: Array<{ label: string; value: string }>;
  /** 「販売日」欄。"YYYY-MM-DD" */
  releasedAt: string | null;
  seriesName: string | null;
}

/** 作品ページの見出しのうち、人・団体を指すもの。値はそのまま役割名にする */
const CREATOR_LABELS = new Set([
  'サークル名',
  'ブランド名',
  'メーカー',
  '作者',
  '著者',
  '原作',
  'シナリオ',
  'イラスト',
  '原画',
  '声優',
  '音楽',
  '翻訳',
  '出版社',
  'レーベル'
]);

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/[ \t　]+/g, ' ').trim();
}

/** 改行を保った本文向け。<br> と </p> は改行にする（<br> の直後のソース上の改行は、二重に数えない） */
function stripTagsKeepBreaks(html: string): string {
  const text = html
    .replace(/<br\s*\/?>[ \t]*(?:\r?\n)?/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(text)
    .split('\n')
    .map((line) => line.replace(/[ \t　]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** "2024年05月17日" → "2024-05-17" */
function jpDate(text: string): string | null {
  const m = text.match(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/);
  if (!m) return null;
  const p = (v: string): string => v.padStart(2, '0');
  return `${m[1]}-${p(m[2])}-${p(m[3])}`;
}

/** td の中の <a> をひとつずつ取り出す。無ければテキスト全体を1件として返す */
function cellValues(td: string): string[] {
  const links = [...td.matchAll(/<a[^>]*>([\s\S]*?)<\/a>/g)]
    .map((m) => stripTags(m[1]))
    .filter(Boolean);
  if (links.length) return [...new Set(links)];
  const text = stripTags(td);
  return text ? [text] : [];
}

interface Row {
  label: string;
  /** 値の欄の HTML */
  cell: string;
}

/** 正規表現の1つ目を見出し、2つ目を値の欄として取り出す */
function rowsOf(html: string, pattern: RegExp): Row[] {
  return [...html.matchAll(pattern)].map((m) => ({ label: stripTags(m[1]), cell: m[2] }));
}

const DT_DD = /<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/g;

/** 作品内容。新しいページは見出しと本文を section.c-productContent ごとに分けて並べる */
function descriptionOf(html: string): string | null {
  const sections = [...html.matchAll(/<section[^>]*class="c-productContent"[^>]*>([\s\S]*?)<\/section>/g)]
    .map((m) => stripTagsKeepBreaks(m[1]))
    .filter(Boolean);
  if (sections.length) return sections.join('\n\n');

  const old =
    html.match(/<div[^>]*itemprop="description"[^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/)?.[1] ??
    html.match(/<div[^>]*itemprop="description"[^>]*>([\s\S]*?)<div id="work_/)?.[1];
  const text = old ? stripTagsKeepBreaks(old) : '';
  if (text) return text;

  // 作品ページの構造が変わっていても、meta description なら残っていることが多い
  const m = html.match(/<meta name="description" content="([^"]*)"/);
  return m ? decodeEntities(m[1]).trim() || null : null;
}

/** 販売日・スタッフ・ジャンルなどの一覧 */
function outlineRows(html: string): Row[] {
  const list = html.match(/<dl[^>]*class="[^"]*c-productInfoPc__list--outline[^"]*"[^>]*>([\s\S]*?)<\/dl>/)?.[1];
  if (list) return rowsOf(list, DT_DD);
  const table = html.match(/<table[^>]*id="work_outline"[^>]*>([\s\S]*?)<\/table>/)?.[1] ?? '';
  return rowsOf(table, /<tr>\s*<th>([\s\S]*?)<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>/g);
}

/** 「作品情報/動作環境」。PCゲーム(pro/soft)はファイル容量もここに入っている */
function specRows(html: string): Row[] {
  const block = html.match(
    /<div[^>]*class="[^"]*c-productSystemRequirements[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*(?:id="version_up"|id="work_review"|class="p-work__side")|$)/
  )?.[1];
  return rowsOf(block ?? html.match(/<dl class="work_spec_list">([\s\S]*?)<\/dl>/)?.[1] ?? '', DT_DD);
}

/** ジャンル欄には特集ページへのリンクも混ざる（新しいページでは /genres/works?genrekey=…）。タグではないので除く */
function genreNames(cell: string): string[] {
  return cellValues(cell.replace(/<a[^>]*href="[^"]*[?&]genrekey=[^"]*"[^>]*>[\s\S]*?<\/a>/g, ''));
}

/**
 * 作品ページ。2026年11月ごろにページの作りが変わったので、新旧の両方を読む:
 *   - 説明文  : 新 <section class="c-productContent"> の並び / 旧 <div itemprop="description">
 *   - 諸元    : 新 <dl class="… c-productInfoPc__list--outline"> の dt・dd / 旧 <table id="work_outline"> の th・td
 *   - 動作環境: 新 <div class="… c-productSystemRequirements"> の dt・dd / 旧 <dl class="work_spec_list">
 */
export function parseDlsiteWorkPage(html: string): DlsiteStoreMeta {
  const meta: DlsiteStoreMeta = {
    description: descriptionOf(html),
    creators: [],
    tags: [],
    fileSizeText: null,
    spec: [],
    releasedAt: null,
    seriesName: null
  };

  for (const { label, cell } of outlineRows(html)) {
    if (label === '販売日' || label === '発売日') {
      meta.releasedAt = jpDate(stripTags(cell));
    } else if (label === 'ファイル容量') {
      meta.fileSizeText = stripTags(cell).replace(/^合計\s*/, '') || null;
    } else if (label === 'ジャンル') {
      meta.tags.push(...genreNames(cell));
    } else if (label === 'シリーズ名') {
      meta.seriesName = cellValues(cell)[0] ?? null;
    } else if (CREATOR_LABELS.has(label)) {
      for (const name of cellValues(cell)) {
        meta.creators.push({ role: label, name, id: null });
      }
    }
  }

  for (const { label, cell } of specRows(html)) {
    const value = stripTags(cell);
    if (!label || !value) continue;
    if (label === 'ファイル容量') meta.fileSizeText = meta.fileSizeText ?? value;
    else meta.spec.push({ label, value });
  }

  meta.tags = [...new Set(meta.tags)];
  return meta;
}
