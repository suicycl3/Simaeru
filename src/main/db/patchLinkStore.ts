import type { DB } from './database';
import type { PatchLink, PatchManifestItem } from '@shared/types';

interface PatchLinkRow {
  patch_ref: number;
  base_ref: number;
  kind: string | null;
  from_rel: string | null;
  applied_at: number | null;
  applied_to: string | null;
  manifest: string | null;
  backup_dir: string | null;
  linked_at: number;
}

const toLink = (r: PatchLinkRow): PatchLink => {
  let manifest: PatchManifestItem[] = [];
  try {
    manifest = r.manifest ? (JSON.parse(r.manifest) as PatchManifestItem[]) : [];
  } catch {
    manifest = [];
  }
  return {
    patchRef: r.patch_ref,
    baseRef: r.base_ref,
    kind: r.kind === 'overlay' || r.kind === 'exe' ? r.kind : null,
    fromRel: r.from_rel,
    appliedAt: r.applied_at,
    appliedTo: r.applied_to,
    manifest,
    backupDir: r.backup_dir,
    linkedAt: r.linked_at
  };
};

/** 追加パッチと、それを当てる本体（ユーザーが選んだもの） */
export class PatchLinkStore {
  constructor(private db: DB) {}

  /** 本体の候補を探す元（ゲーム・ツールの作品。説明文は頭のほうだけ） */
  games(): Array<{ id: number; title: string; maker: string | null; description: string | null; category: string | null; workType: string | null; productId: string; siteId: string }> {
    return this.db
      .prepare(
        `SELECT id, title, maker, substr(description, 1, 800) AS description, category, work_type AS workType,
                product_id AS productId, site_id AS siteId
           FROM products WHERE work_type IN ('game', 'tool') OR category = 'game'`
      )
      .all() as Array<{ id: number; title: string; maker: string | null; description: string | null; category: string | null; workType: string | null; productId: string; siteId: string }>;
  }

  get(patchRef: number): PatchLink | null {
    const row = this.db.prepare('SELECT * FROM patch_links WHERE patch_ref = ?').get(patchRef) as PatchLinkRow | undefined;
    return row ? toLink(row) : null;
  }

  /** この作品を本体にしているパッチ */
  forBase(baseRef: number): PatchLink[] {
    return (this.db.prepare('SELECT * FROM patch_links WHERE base_ref = ? ORDER BY linked_at').all(baseRef) as PatchLinkRow[]).map(toLink);
  }

  /** 本体を選ぶ（選び直したら、当て方の見立ては決め直す） */
  link(patchRef: number, baseRef: number): void {
    this.db
      .prepare(
        `INSERT INTO patch_links (patch_ref, base_ref, linked_at) VALUES (?, ?, ?)
         ON CONFLICT(patch_ref) DO UPDATE SET base_ref = excluded.base_ref, kind = NULL, from_rel = NULL, linked_at = excluded.linked_at`
      )
      .run(patchRef, baseRef, Date.now());
  }

  unlink(patchRef: number): void {
    this.db.prepare('DELETE FROM patch_links WHERE patch_ref = ?').run(patchRef);
  }

  /** 当てた（重ねる型は、当てたファイルと退避先も） */
  markApplied(
    patchRef: number,
    input: { kind: 'overlay' | 'exe'; fromRel?: string | null; appliedTo: string; manifest?: PatchManifestItem[]; backupDir?: string | null }
  ): void {
    this.db
      .prepare(
        `UPDATE patch_links SET kind = @kind, from_rel = @from_rel, applied_at = @applied_at, applied_to = @applied_to,
                manifest = @manifest, backup_dir = @backup_dir
          WHERE patch_ref = @patch_ref`
      )
      .run({
        patch_ref: patchRef,
        kind: input.kind,
        from_rel: input.fromRel ?? null,
        applied_at: Date.now(),
        applied_to: input.appliedTo,
        manifest: input.manifest ? JSON.stringify(input.manifest) : null,
        backup_dir: input.backupDir ?? null
      });
  }

  /** 元に戻した（当て方の見立ては残す。もう一度当てるときに使う） */
  markUndone(patchRef: number): void {
    this.db
      .prepare('UPDATE patch_links SET applied_at = NULL, applied_to = NULL, manifest = NULL, backup_dir = NULL WHERE patch_ref = ?')
      .run(patchRef);
  }
}
