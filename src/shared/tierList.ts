/**
 * ティア表（作品・自分の画像・文字を段に並べて順位を付ける一覧）の型と、並びの扱い。
 * 画面・メイン・見本の API で同じ決まりを使う。
 */

export interface TierRow {
  id: string;
  /** 段の名前（S・A など。空でもよい） */
  label: string;
  /** 段の名前の地の色 '#rrggbb' */
  color: string;
}

export interface TierPlacement {
  /** 項目の id（表の中で一意） */
  id: number;
  /** 入っている段の id。null はまだ段に置いていない（未分類） */
  tier: string | null;
}

/** 保存する中身。items の順がそのまま段の中の並び */
export interface TierLayout {
  tiers: TierRow[];
  items: TierPlacement[];
}

/** work: ライブラリの作品 / image: 自分で足した画像 / text: 文字だけ */
export type TierItemKind = 'work' | 'image' | 'text';

export interface TierItem extends TierPlacement {
  kind: TierItemKind;
  /** 作品のとき、その作品の id */
  productRef: number | null;
  /** 作品名・画像の名前・文字 */
  title: string;
  maker: string | null;
  /** 手元の画像のファイル名（libcover://）。作品の表紙か、足した画像。無ければ null か '' */
  coverPath: string | null;
  coverUrl: string | null;
}

export interface TierBoard {
  id: number;
  name: string;
  tiers: TierRow[];
  items: TierItem[];
}

export interface TierListSummary {
  id: number;
  name: string;
  /** 入っている項目の数 */
  count: number;
  updatedAt: number;
}

export interface TierAddResult {
  added: number;
  /** 上限を超えたので入れなかった数 */
  overflow: number;
  /** 画像として読めなかった・大きすぎたファイルの名前 */
  rejected?: string[];
}

/** 足す画像（画面で読んだファイルの中身） */
export interface TierUpload {
  name: string;
  data: Uint8Array;
}

export type TierImageFormat = 'png' | 'jpg' | 'webp';
export type TierCellSize = 'small' | 'medium' | 'large';

/** 画像に書き出すときの設定 */
export interface TierExportOptions {
  format: TierImageFormat;
  /** JPG・WebP の画質（0.5〜1） */
  quality: number;
  /** 1 つの項目の大きさ */
  size: TierCellSize;
  /** 表の名前を上に入れる */
  title: boolean;
  /** 未分類も最後の段として入れる */
  unranked: boolean;
  /** 画像の下に名前を入れる */
  names: boolean;
}

export const DEFAULT_EXPORT: TierExportOptions = { format: 'png', quality: 0.92, size: 'medium', title: true, unranked: false, names: false };

export const IMAGE_FORMATS: Record<TierImageFormat, { mime: string; ext: string; label: string }> = {
  png: { mime: 'image/png', ext: 'png', label: 'PNG' },
  jpg: { mime: 'image/jpeg', ext: 'jpg', label: 'JPEG' },
  webp: { mime: 'image/webp', ext: 'webp', label: 'WebP' }
};

export const MAX_TIERS = 20;
/** 1 つの表に入れられる項目の数。全部を一度に描くので上限を置く */
export const MAX_TIER_ITEMS = 500;
export const MAX_TIER_LABEL = 20;
export const MAX_TIER_TEXT = 100;
/** 足せる画像 1 枚の大きさ */
export const MAX_TIER_UPLOAD_BYTES = 20 * 1024 * 1024;

export const TIER_COLORS = ['#ff7f7f', '#ffbf7f', '#ffdf7f', '#bfff7f', '#7fffff', '#7fbfff', '#bf7fff', '#ff7fdf'];

export function defaultTiers(): TierRow[] {
  return ['S', 'A', 'B', 'C', 'D'].map((label, i) => ({ id: label.toLowerCase(), label, color: TIER_COLORS[i] }));
}

/** 画像の中身から種類を見る（拡張子は当てにしない）。読めない形式なら null */
export function sniffImage(data: Uint8Array): 'png' | 'jpg' | 'webp' | 'gif' | null {
  const ascii = (from: number, to: number): string => String.fromCharCode(...data.subarray(from, to));
  if (data.length >= 8 && data[0] === 0x89 && ascii(1, 4) === 'PNG') return 'png';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpg';
  if (data.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (data.length >= 6 && ascii(0, 4) === 'GIF8') return 'gif';
  return null;
}

/**
 * 保存する前に形を整える。段の id の重なりは捨て、無い段に置いた項目は未分類へ戻し、
 * 同じ項目は最初の 1 つだけにする。
 */
export function normalizeLayout(layout: TierLayout): TierLayout {
  const tiers: TierRow[] = [];
  for (const row of layout?.tiers ?? []) {
    const id = String(row?.id ?? '').slice(0, 40);
    if (!id || tiers.some((t) => t.id === id) || tiers.length >= MAX_TIERS) continue;
    const color = /^#[0-9a-f]{6}$/i.test(row.color) ? row.color : TIER_COLORS[tiers.length % TIER_COLORS.length];
    tiers.push({ id, label: String(row.label ?? '').slice(0, MAX_TIER_LABEL), color });
  }
  const seen = new Set<number>();
  const items: TierPlacement[] = [];
  for (const item of layout?.items ?? []) {
    const id = Number(item?.id);
    if (!Number.isInteger(id) || seen.has(id) || items.length >= MAX_TIER_ITEMS) continue;
    seen.add(id);
    items.push({ id, tier: tiers.some((t) => t.id === item.tier) ? item.tier : null });
  }
  return { tiers, items };
}

/** 項目を tier の段へ移す。before の項目の前に入れ、null ならその段の末尾に入れる */
export function moveItem<T extends TierPlacement>(items: T[], id: number, tier: string | null, before: number | null = null): T[] {
  const moving = items.find((i) => i.id === id);
  if (!moving || before === id) return items;
  const rest = items.filter((i) => i.id !== id);
  const at = before === null ? -1 : rest.findIndex((i) => i.id === before);
  rest.splice(at < 0 ? rest.length : at, 0, { ...moving, tier });
  return rest;
}

/** 段を消す。入っていた項目は未分類へ戻す */
export function removeTier<T extends TierPlacement>(board: { tiers: TierRow[]; items: T[] }, id: string): { tiers: TierRow[]; items: T[] } {
  return { tiers: board.tiers.filter((t) => t.id !== id), items: clearTier(board.items, id) };
}

/** 段を空にする（入っていた項目は未分類の末尾へ）。id が null ならすべての段 */
export function clearTier<T extends TierPlacement>(items: T[], id: string | null): T[] {
  const hit = (i: T): boolean => i.tier !== null && (id === null || i.tier === id);
  return [...items.filter((i) => !hit(i)), ...items.filter(hit).map((i) => ({ ...i, tier: null }))];
}

/** 新しい段の id（すでにある段と重ならない） */
export function newTierId(tiers: TierRow[]): string {
  let n = tiers.length;
  while (tiers.some((t) => t.id === `t${n}`)) n++;
  return `t${n}`;
}
