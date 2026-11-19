import type { DB } from './database';
import type { PlayKind, PlaySession } from '@shared/playTime';

/** ゲームのプレイ時間と、内部ビューアで見ていた・再生していた時間（続いていた間を1行ずつ） */
export class PlayStore {
  constructor(private db: DB) {}

  /** 遊び始めた・見始めた。@returns 行の id（続いている間は extend で延ばす） */
  start(productRef: number, at: number, kind: PlayKind = 'game'): number {
    return Number(
      this.db.prepare('INSERT INTO play_sessions (product_ref, started_at, ended_at, kind) VALUES (?, ?, ?, ?)').run(productRef, at, at, kind).lastInsertRowid
    );
  }

  /** まだ動いている（最後に見た日時まで延ばす） */
  extend(id: number, at: number): void {
    this.db.prepare('UPDATE play_sessions SET ended_at = max(ended_at, ?) WHERE id = ?').run(at, id);
  }

  /**
   * 終わった時刻を決める（放置で止めたときは、最後に操作した時刻まで縮める）。
   * 1 秒に満たないもの（開いてすぐ閉じたなど）は記録から外す
   */
  finish(id: number, at: number): void {
    this.db.prepare('UPDATE play_sessions SET ended_at = max(started_at, ?) WHERE id = ?').run(at, id);
    this.db.prepare('DELETE FROM play_sessions WHERE id = ? AND ended_at - started_at < 1000').run(id);
  }

  sessions(productRef: number): PlaySession[] {
    return this.db
      .prepare('SELECT started_at AS startedAt, ended_at AS endedAt, kind FROM play_sessions WHERE product_ref = ? ORDER BY started_at')
      .all(productRef) as PlaySession[];
  }

  /** 全部の作品の記録（統計の「利用時間」で集計する） */
  allSessions(): Array<PlaySession & { productRef: number }> {
    return this.db
      .prepare('SELECT product_ref AS productRef, started_at AS startedAt, ended_at AS endedAt, kind FROM play_sessions ORDER BY started_at')
      .all() as Array<PlaySession & { productRef: number }>;
  }

  /** プレイ時間を消す（記録し直したいとき） */
  clear(productRef: number): void {
    this.db.prepare('DELETE FROM play_sessions WHERE product_ref = ?').run(productRef);
  }
}
