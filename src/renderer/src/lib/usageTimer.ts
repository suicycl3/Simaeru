import { useEffect, useRef, useState } from 'react';
import { USAGE_BEAT_MS, USAGE_IDLE_MS, type PlayKind } from '@shared/playTime';

/**
 * 内部ビューアで使っている時間を記録する（使っている間、一定の間隔で本体に知らせ、やめたら終わりを知らせる）。
 * @param active いま使っているか（再生している・見ている）
 * @param lastActivity 放置で止まったときに、最後に操作した時刻を返す（無ければ止めた時刻で終える）
 */
export function useUsageTimer(productRef: number, kind: PlayKind, active: boolean, lastActivity?: () => number | null): void {
  const last = useRef(lastActivity);
  last.current = lastActivity;
  /** 止めたばかりの終わり（すぐ再開したら取り消して、続きとして数える。次の動画へ送ったときなど） */
  const pending = useRef<{ key: string; timer: ReturnType<typeof setTimeout>; flush: () => void } | null>(null);
  useEffect(() => {
    if (!active) return;
    const key = `${productRef}:${kind}`;
    if (pending.current) {
      clearTimeout(pending.current.timer);
      // 同じ作品をすぐ再開したなら続き。別の作品に変わったなら、前のぶんはここで終える
      if (pending.current.key === key) pending.current = null;
      else pending.current.flush();
    }
    const beat = (): void => void window.api.usage.beat(productRef, kind).catch(() => undefined);
    beat();
    const timer = setInterval(beat, USAGE_BEAT_MS);
    return () => {
      clearInterval(timer);
      const at = last.current?.() ?? Date.now();
      const flush = (): void => {
        pending.current = null;
        void window.api.usage.end(productRef, kind, at).catch(() => undefined);
      };
      pending.current = { key, timer: setTimeout(flush, RESUME_MS), flush };
    };
  }, [productRef, kind, active]);
  // 閉じたら待たずに終える
  useEffect(
    () => () => {
      if (!pending.current) return;
      clearTimeout(pending.current.timer);
      pending.current.flush();
    },
    []
  );
}

/** 止めてからこの間に再開したら、続きとして数える */
const RESUME_MS = 3000;

/**
 * 見ているか（画像・マンガ・PDF・テキスト）。窓が見えていて、しばらく（5 分）の間に操作があれば見ている。
 * 操作はページめくり・スクロール・拡大・マウスの動きなど。止まったら、最後に操作した時刻を idleSince で返す。
 */
export function useAttentive(idleMs = USAGE_IDLE_MS): { attentive: boolean; idleSince: () => number | null } {
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  const [recent, setRecent] = useState(true);
  const lastAt = useRef(Date.now());
  useEffect(() => {
    const touch = (): void => {
      lastAt.current = Date.now();
      setRecent(true);
    };
    const onVisibility = (): void => {
      const shown = document.visibilityState === 'visible';
      setVisible(shown);
      if (shown) touch();
    };
    const events = ['keydown', 'wheel', 'pointerdown', 'pointermove', 'touchstart'] as const;
    for (const e of events) window.addEventListener(e, touch, { passive: true });
    // スクロールは伝わってこないので、取り込みの段階で拾う（PDF・テキストの中のスクロール）
    document.addEventListener('scroll', touch, { capture: true, passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    const timer = setInterval(() => {
      if (Date.now() - lastAt.current > idleMs) setRecent(false);
    }, 15_000);
    return () => {
      for (const e of events) window.removeEventListener(e, touch);
      document.removeEventListener('scroll', touch, { capture: true });
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(timer);
    };
  }, [idleMs]);
  // 窓を隠した・しまったときは止めた時刻で、放置で止まったときは最後に操作した時刻で終える
  const idleSince = (): number | null => (Date.now() - lastAt.current > idleMs ? lastAt.current : null);
  return { attentive: visible && recent, idleSince };
}

/** 画像・マンガ・PDF・テキストを見ている時間 */
export function useViewingTimer(productRef: number): void {
  const { attentive, idleSince } = useAttentive();
  useUsageTimer(productRef, 'view', attentive, idleSince);
}

/** フックを使えない場所（条件で出し分ける画面）に置く、見ている時間の記録 */
export function ViewingTimer({ productRef }: { productRef: number }): null {
  useViewingTimer(productRef);
  return null;
}
