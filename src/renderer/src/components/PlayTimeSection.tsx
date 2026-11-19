import { useCallback, useEffect, useState } from 'react';
import type { Product } from '@shared/types';
import { formatPlayTime, PLAY_KINDS, type PlayKind, type PlayTimeSummary } from '@shared/playTime';
import { locale, t } from '@shared/i18n';

const KIND_LABELS = (): Record<PlayKind, string> => ({ game: t('ゲーム'), view: t('閲覧'), listen: t('再生（音声）'), watch: t('再生（動画）') });
const NOW_LABELS = (): Record<PlayKind, string> => ({ game: t('プレイ中'), view: t('閲覧中'), listen: t('再生中'), watch: t('再生中') });

/**
 * 見出し。ゲームは「プレイ時間」、画像・マンガなどを見ていたら「閲覧時間」、ボイス・動画を再生していたら「再生時間」。
 * いくつも混ざっていたら「利用時間」。記録がまだ無ければ、作品の種別で決める
 */
function headingOf(summary: PlayTimeSummary, product: Product): string {
  const kinds = PLAY_KINDS.filter((k) => (summary.byKind[k] ?? 0) > 0);
  const kind: PlayKind | 'mixed' =
    kinds.length > 1 ? 'mixed' : kinds[0] ?? (product.workType === 'voice' || product.workType === 'music' || product.workType === 'video' ? 'listen' : product.installation ? 'game' : 'view');
  if (kind === 'mixed') return t('利用時間');
  if (kind === 'game') return t('プレイ時間');
  return kind === 'view' ? t('閲覧時間') : t('再生時間');
}

/**
 * 利用時間（累計・今週・先週と、週ごとの棒）。「▶ 起動」で遊んだゲームと、内部ビューアで見た・再生した時間。
 * 紐付けたゲームと、記録のある作品に出す。使っている間は 1 分ごとに見直す。
 */
export default function PlayTimeSection({ product }: { product: Product }): JSX.Element | null {
  const [summary, setSummary] = useState<PlayTimeSummary | null>(null);

  const load = useCallback(async () => {
    const id = product.id;
    const next = await window.api.play.summary(id);
    if (id === product.id) setSummary(next);
  }, [product.id]);

  useEffect(() => {
    setSummary(null);
    void load();
    const off = window.api.on.playChanged((p) => {
      if (p.productRef === product.id) void load();
    });
    return off;
  }, [load, product.id]);

  const playing = !!summary?.playing;
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  }, [playing, load]);

  if (!summary || (summary.sessions === 0 && !product.installation)) return null;
  const max = Math.max(1, ...summary.weeks.map((w) => w.ms));
  const day = (at: number): string => new Date(at).toLocaleDateString(locale(), { month: 'numeric', day: 'numeric' });
  // ゲームと閲覧など、いくつも混ざっているときの内訳
  const labels = KIND_LABELS();
  const breakdown = PLAY_KINDS.filter((k) => (summary.byKind[k] ?? 0) > 0).map((k) => t('{0} {1}', { 0: labels[k], 1: formatPlayTime(summary.byKind[k] ?? 0) }));

  return (
    <div className="detail__section">
      <div className="detail__heading">
        {headingOf(summary, product)}
        {summary.activeKind && <span className="playtime__now">{NOW_LABELS()[summary.activeKind]}</span>}
      </div>
      <div className="playtime">
        <dl className="playtime__totals">
          <div>
            <dt>{t('累計')}</dt>
            <dd>{formatPlayTime(summary.totalMs)}</dd>
          </div>
          <div>
            <dt>{t('今週')}</dt>
            <dd>{formatPlayTime(summary.thisWeekMs)}</dd>
          </div>
          <div>
            <dt>{t('先週')}</dt>
            <dd>{formatPlayTime(summary.lastWeekMs)}</dd>
          </div>
        </dl>
        {breakdown.length > 1 && <div className="playtime__kinds muted">{breakdown.join(t(' ・ '))}</div>}
        <div className="playtime__weeks" role="img" aria-label={t('週ごとの時間（{0} 週）', { 0: summary.weeks.length })}>
          {summary.weeks.map((w) => (
            <div key={w.start} className="playtime__week" title={t('{0} の週: {1}', { 0: day(w.start), 1: formatPlayTime(w.ms) })}>
              <div className="playtime__bar" style={{ height: `${Math.round((w.ms / max) * 100)}%` }} />
            </div>
          ))}
        </div>
        <div className="playtime__axis muted">
          <span>{day(summary.weeks[0].start)}</span>
          <span>{t('今週')}</span>
        </div>
      </div>
      <p className="muted detail__note">
        {summary.sessions > 0
          ? t('{0} 回 ・ 最後に使ったのは {1}', { 0: summary.sessions, 1: new Date(summary.lastPlayedAt ?? 0).toLocaleString(locale()) })
          : t('「▶ 起動」で起動すると、ゲームが動いている間を記録します。')}
        {summary.sessions > 0 && (
          <button className="btn btn--xs btn--ghost playtime__clear" onClick={() => void window.api.play.clear(product.id).then(setSummary)}>
            {t('記録を消す')}
          </button>
        )}
      </p>
    </div>
  );
}
