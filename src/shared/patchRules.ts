import { titleSimilarity } from './contentRules';

/**
 * 追加パッチ・DLC（本体に当てて使う作品）の見分けと、当て方の決め方。
 * - 重ねる型: パッチの中のファイルを本体のフォルダにそのまま重ねる（RJ411830 のような形）
 * - exe 型: パッチ作者の差分パッチャー（exe）で当てる（d_826756 の udm Self Extract Updater のような形）
 * **どの本体に当てるかは、必ずユーザーが選ぶ。** ここで出すのは候補と、当て方の見立て。
 */

export interface PatchLikeProduct {
  id: number;
  title: string;
  maker: string | null;
  description: string | null;
  category: string | null;
  workType: string | null;
}

const TITLE_PATCH = /パッチ|DLC|アペンド/i;
/** パッチを当て終えた完全版（「パッチ適用済み」「パッチ特典セット」など）。それだけで遊べる */
const TITLE_COMPLETE = /適用済|適用版|特典|セット|全部入り|同梱|込み/;
/**
 * 説明文で、その作品自身がパッチ・DLC だと名乗っているところ（「〜の追加パッチになります」「本体の購入が必要」
 * 「単体では起動しません」）。本体の説明にある「今までの修正パッチは適用できなく…」のような言及は拾わない
 */
const DESC_PATCH = /(?:パッチ|DLC|アペンド)(?:です|になります|となります|でございます)|本体(?:の購入|が必要|を別途|が別途|をお持ち)|単体では(?:動作|起動)(?:し|でき)(?:ません|ない)|単体では(?:遊べ|プレイでき)(?:ません|ない)/i;

const isGameLike = (p: PatchLikeProduct): boolean =>
  p.workType === 'game' || p.workType === 'tool' || (p.category === 'game' && (!p.workType || p.workType === 'other'));

/** 追加パッチ・DLC らしい作品か（タイトルか、説明文の頭のほうで判断する） */
export function looksLikePatch(p: PatchLikeProduct): boolean {
  if (!isGameLike(p) || TITLE_COMPLETE.test(p.title)) return false;
  if (TITLE_PATCH.test(p.title)) return true;
  return !!p.description && DESC_PATCH.test(p.description.slice(0, 800));
}

/**
 * パッチのタイトルから、本体の名前らしい部分を取り出す。
 * 「【追加パッチ】寝取られ新妻モニカ+～…～」→「寝取られ新妻モニカ～…～」、
 * 「小悪魔スマホ 〜 ヒロイン＆おねだり追加パワーアップパッチ」→「小悪魔スマホ」
 */
export function baseTitleOf(title: string): string {
  return title
    .replace(/【[^】]*(?:パッチ|DLC|アペンド)[^】]*】/gi, '')
    .replace(/[\s　]*[〜～~][^〜～~]*(?:パッチ|DLC|アペンド)[^〜～~]*$/i, '')
    .replace(/[\s　]*[-－―:：][^-－―:：]*(?:パッチ|DLC|アペンド)[^-－―:：]*$/i, '')
    .replace(/(?:追加|アップデート|拡張|修正|差分)?(?:パッチ|DLC)$/i, '')
    .replace(/[+＋](?=[\s　〜～~]|$)/g, '')
    .trim();
}

/** 「作品名 〜 副題」の作品名のほう */
const mainTitleOf = (title: string): string => title.split(/[\s　]*[〜～~][\s　]*|[\s　]+[-－―][\s　]+/)[0]?.trim() ?? title;
const sameMaker = (a: string | null, b: string | null): boolean =>
  !!a && !!b && a.normalize('NFKC').replace(/\s/g, '').toLowerCase() === b.normalize('NFKC').replace(/\s/g, '').toLowerCase();

/**
 * パッチを当てる本体の候補を、近い順に並べる。サイトはまたいでよい（DLsite のパッチを DMM の本体に当てることもある）。
 * 同じサークル・ブランドなら上げる。パッチらしい作品・自分自身は除く。
 */
export function rankPatchBases<T extends PatchLikeProduct>(patch: PatchLikeProduct, products: T[], limit = 20): Array<T & { score: number }> {
  const wanted = baseTitleOf(patch.title);
  return products
    .filter((p) => p.id !== patch.id && isGameLike(p) && !looksLikePatch(p))
    .map((p) => {
      const byTitle = Math.max(titleSimilarity(wanted, p.title), titleSimilarity(wanted, mainTitleOf(p.title)));
      return { ...p, score: Math.min(1, byTitle + (sameMaker(patch.maker, p.maker) ? 0.2 : 0)) };
    })
    .filter((p) => p.score >= 0.35)
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'ja'))
    .slice(0, limit);
}

// ── 当て方の見立て ─────────────────────────────────────────

export interface PatchFile {
  /** パッチのフォルダからの相対パス（'/' 区切り） */
  rel: string;
  size: number;
}

export interface OverlayItem {
  /** パッチのフォルダからの相対パス */
  rel: string;
  /** 本体のフォルダからの相対パス */
  target: string;
  size: number;
  /** 本体のファイルを置き換える（false は新しく足す） */
  replaces: boolean;
}

export type PatchPlan =
  | {
      kind: 'overlay';
      /** パッチのフォルダの中で、本体のフォルダに重ねる起点（'' はパッチのフォルダそのもの） */
      from: string;
      items: OverlayItem[];
      /** 重ねないもの（説明書・セーブ・起点の外） */
      skipped: string[];
    }
  | { kind: 'exe'; exe: string; skipped: string[] }
  | { kind: 'unknown'; skipped: string[] };

/** セーブ（勝手に上書きするとプレイ記録が消える）。パッチに入っていても重ねない */
const SAVE_SEGMENT = /^(?:save|saves|savedata|save_data)$|セーブ/i;
/** 説明書など（本体の一番上に重ねない） */
const DOC_EXT = /\.(?:txt|md|rtf|pdf|url|lnk)$/i;
const DOC_NAME = /readme|read_me|お読み|はじめに|説明|使い方|注意|更新履歴|history|patch|パッチ|アップデート/i;
const PATCHER_NAME = /patch|update|差分|パッチ|アップデート|dlc/i;

const lower = (s: string): string => s.normalize('NFC').toLowerCase();
const parentOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
const nameOf = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1);

function isDocAtTop(rel: string): boolean {
  if (rel.includes('/')) return false;
  if (DOC_EXT.test(rel)) return true;
  return /\.(?:html?|png|jpe?g|gif|bmp|webp)$/i.test(rel) && DOC_NAME.test(rel);
}

/**
 * パッチの中身と本体のフォルダを突き合わせて、当て方を見立てる。
 * 重ねる型は、パッチの中のどのフォルダを本体の一番上に重ねると、本体にある場所といちばん多く重なるかで起点を決める
 * （「モニカ+/Data/…」を本体の「Data/…」に重ねる、など）。
 * 本体と重ならない（本体に無い場所に置くことになる）ものしか無ければ、exe があれば exe 型、無ければ分からない。
 * @param base 本体のフォルダにあるファイル・フォルダ（相対パス）
 * @param fixedFrom 前に決めた起点（あればそれを使う）
 */
export function planPatch(patchFiles: PatchFile[], base: { files: string[]; dirs: string[] }, fixedFrom?: string): PatchPlan {
  const baseFiles = new Set(base.files.map(lower));
  const baseDirs = new Set(base.dirs.map(lower));
  const skipped: string[] = [];
  const usable: PatchFile[] = [];
  for (const f of patchFiles) {
    if (f.rel.split('/').some((seg, i, all) => i < all.length - 1 && SAVE_SEGMENT.test(seg))) skipped.push(f.rel);
    else usable.push(f);
  }

  const evaluate = (from: string): { score: number; fits: number; items: OverlayItem[]; skipped: string[] } => {
    const items: OverlayItem[] = [];
    const out: string[] = [];
    let score = 0;
    let fits = 0;
    for (const f of usable) {
      if (from && !f.rel.startsWith(`${from}/`)) {
        out.push(f.rel);
        continue;
      }
      const target = from ? f.rel.slice(from.length + 1) : f.rel;
      if (isDocAtTop(target)) {
        out.push(f.rel);
        continue;
      }
      const replaces = baseFiles.has(lower(target));
      const parent = parentOf(target);
      if (replaces) score += 2;
      else if (parent && baseDirs.has(lower(parent))) score += 1;
      if (replaces || !parent || baseDirs.has(lower(parent))) fits++;
      items.push({ rel: f.rel, target, size: f.size, replaces });
    }
    return { score, fits, items, skipped: out };
  };

  // 起点の候補: パッチの中のフォルダ全部（と、パッチのフォルダそのもの）
  const prefixes = new Set<string>(['']);
  for (const f of usable) {
    const parts = f.rel.split('/');
    for (let i = 1; i < parts.length; i++) prefixes.add(parts.slice(0, i).join('/'));
  }
  const candidates = fixedFrom !== undefined ? [fixedFrom] : [...prefixes].sort((a, b) => a.length - b.length);
  let best: { from: string; score: number; fits: number; items: OverlayItem[]; skipped: string[] } | null = null;
  for (const from of candidates) {
    const r = evaluate(from);
    if (!best || r.score > best.score) best = { from, ...r };
  }
  // 重なる場所があり、重ねるものの半分以上が本体にある場所に収まるときだけ、重ねる型とみなす
  if (best && best.score > 0 && best.items.length > 0 && best.fits * 2 >= best.items.length) {
    return { kind: 'overlay', from: best.from, items: best.items, skipped: [...skipped, ...best.skipped] };
  }

  const exes = usable.filter((f) => /\.exe$/i.test(f.rel));
  const exe = exes.length === 1 ? exes[0] : exes.find((f) => PATCHER_NAME.test(nameOf(f.rel)));
  if (exe) return { kind: 'exe', exe: exe.rel, skipped: [...skipped, ...usable.filter((f) => f !== exe).map((f) => f.rel)] };
  return { kind: 'unknown', skipped: patchFiles.map((f) => f.rel) };
}
