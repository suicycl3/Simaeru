import type { Database as DB } from 'better-sqlite3';
import {
  MAX_TIER_ITEMS,
  defaultTiers,
  normalizeLayout,
  type TierAddResult,
  type TierBoard,
  type TierItem,
  type TierLayout,
  type TierListSummary,
  type TierRow
} from '@shared/tierList';
import { parseJson } from './productRows';

/** 自分で足す項目（画像か文字） */
export interface TierCustomInput {
  /** 表紙と同じ場所（covers）に置いた画像のファイル名。文字だけなら null */
  imageFile: string | null;
  label: string;
}

/**
 * ティア表。段の定義は tier_lists に JSON で、項目の置き場所は tier_items に持つ。
 * 項目は作品か、自分で足した画像・文字。作品を消したら表からも消えるよう、外部キーは ON DELETE CASCADE。
 */
export class TierStore {
  constructor(private db: DB) {}

  list(): TierListSummary[] {
    return this.db
      .prepare(
        `SELECT tl.id, tl.name, tl.updated_at AS updatedAt,
                (SELECT count(*) FROM tier_items ti WHERE ti.list_ref = tl.id) AS count
           FROM tier_lists tl
          ORDER BY tl.updated_at DESC, tl.id DESC`
      )
      .all() as TierListSummary[];
  }

  get(id: number): TierBoard | null {
    const row = this.db.prepare('SELECT id, name, tiers FROM tier_lists WHERE id = ?').get(id) as
      | { id: number; name: string; tiers: string }
      | undefined;
    if (!row) return null;
    const items = this.db
      .prepare(
        `SELECT ti.id, ti.tier, ti.product_ref AS productRef,
                CASE WHEN ti.product_ref IS NOT NULL THEN 'work' WHEN ti.image_file IS NOT NULL THEN 'image' ELSE 'text' END AS kind,
                coalesce(p.title, ti.label, '') AS title, p.maker,
                coalesce(ti.image_file, p.cover_file) AS coverPath, p.cover_url AS coverUrl
           FROM tier_items ti LEFT JOIN products p ON p.id = ti.product_ref
          WHERE ti.list_ref = ?
          ORDER BY ti.position, ti.id`
      )
      .all(id) as TierItem[];
    return { id: row.id, name: row.name, tiers: parseJson<TierRow[]>(row.tiers, defaultTiers()), items };
  }

  create(name: string, tiers: TierRow[] = defaultTiers()): TierBoard {
    const now = Date.now();
    const info = this.db
      .prepare('INSERT INTO tier_lists (name, tiers, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(name, JSON.stringify(tiers), now, now);
    return this.get(Number(info.lastInsertRowid)) as TierBoard;
  }

  /** 段も項目の置き場所もそのまま写す */
  duplicate(id: number, name: string): TierBoard | null {
    const source = this.get(id);
    if (!source) return null;
    return this.db.transaction(() => {
      const copy = this.create(name, source.tiers);
      this.db
        .prepare(
          `INSERT INTO tier_items (list_ref, product_ref, image_file, label, tier, position)
           SELECT ?, product_ref, image_file, label, tier, position FROM tier_items WHERE list_ref = ?`
        )
        .run(copy.id, id);
      return this.get(copy.id);
    })();
  }

  rename(id: number, name: string): void {
    this.db.prepare('UPDATE tier_lists SET name = ?, updated_at = ? WHERE id = ?').run(name, Date.now(), id);
  }

  remove(id: number): void {
    this.db.prepare('DELETE FROM tier_lists WHERE id = ?').run(id);
  }

  /** 未分類の末尾に入れる。insert が false を返したものは数えない */
  private append<T>(id: number, values: T[], insert: (value: T, position: number) => boolean): TierAddResult {
    const result: TierAddResult = { added: 0, overflow: 0 };
    this.db.transaction(() => {
      if (!this.db.prepare('SELECT 1 FROM tier_lists WHERE id = ?').get(id)) return;
      const state = this.db
        .prepare('SELECT count(*) AS count, coalesce(max(position), 0) AS last FROM tier_items WHERE list_ref = ?')
        .get(id) as { count: number; last: number };
      for (const value of values) {
        if (state.count + result.added >= MAX_TIER_ITEMS) {
          result.overflow++;
          continue;
        }
        if (insert(value, state.last + result.added + 1)) result.added++;
      }
      if (result.added) this.db.prepare('UPDATE tier_lists SET updated_at = ? WHERE id = ?').run(Date.now(), id);
    })();
    return result;
  }

  /** 作品を未分類の末尾に足す。すでに入っている作品・無い作品は足さない */
  add(id: number, productRefs: number[]): TierAddResult {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO tier_items (list_ref, product_ref, tier, position)
       SELECT ?, id, NULL, ? FROM products WHERE id = ?`
    );
    return this.append(id, [...new Set(productRefs)], (ref, position) => insert.run(id, position, ref).changes > 0);
  }

  /** 自分の画像・文字を未分類の末尾に足す（同じ画像でも、足しただけ増える） */
  addCustom(id: number, entries: TierCustomInput[]): TierAddResult {
    const insert = this.db.prepare('INSERT INTO tier_items (list_ref, image_file, label, tier, position) VALUES (?, ?, ?, NULL, ?)');
    return this.append(id, entries, (e, position) => insert.run(id, e.imageFile, e.label, position).changes > 0);
  }

  /** 段と項目の並びを、渡された形に置き換える。渡されなかった項目は表から外す */
  save(id: number, layout: TierLayout): void {
    const { tiers, items } = normalizeLayout(layout);
    this.db.transaction(() => {
      const changed = this.db
        .prepare('UPDATE tier_lists SET tiers = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(tiers), Date.now(), id).changes;
      if (!changed) return;
      const keep = new Set(items.map((i) => i.id));
      const remove = this.db.prepare('DELETE FROM tier_items WHERE id = ?');
      for (const { id: itemId } of this.db.prepare('SELECT id FROM tier_items WHERE list_ref = ?').all(id) as Array<{ id: number }>) {
        if (!keep.has(itemId)) remove.run(itemId);
      }
      const update = this.db.prepare('UPDATE tier_items SET tier = ?, position = ? WHERE id = ? AND list_ref = ?');
      items.forEach((item, position) => update.run(item.tier, position + 1, item.id, id));
    })();
  }

  /** その表の項目の、手元の画像のファイル名（作品の表紙か、足した画像） */
  imageFiles(id: number): Array<{ id: number; file: string }> {
    return this.db
      .prepare(
        `SELECT ti.id, coalesce(ti.image_file, p.cover_file) AS file FROM tier_items ti LEFT JOIN products p ON p.id = ti.product_ref
          WHERE ti.list_ref = ? AND coalesce(ti.image_file, p.cover_file, '') <> ''`
      )
      .all(id) as Array<{ id: number; file: string }>;
  }

  /** どれかの表が使っている、足した画像のファイル名 */
  usedImageFiles(): Set<string> {
    const rows = this.db.prepare('SELECT DISTINCT image_file AS file FROM tier_items WHERE image_file IS NOT NULL').all() as Array<{ file: string }>;
    return new Set(rows.map((r) => r.file));
  }
}
