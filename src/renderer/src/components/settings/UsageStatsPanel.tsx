import { useEffect, useRef, useState } from 'react';
import { locale, t } from '@shared/i18n';
import { formatPlayTime, PLAY_KINDS, type PlayKind } from '@shared/playTime';
import type { RankItem, StatsFilter, UsageStats } from '@shared/purchaseStats';
import ShareMenu from '../ShareMenu';
import { drawStatsImage, type StatsImageSpec } from '../../lib/statsImage';

const KIND_COLORS: Record<PlayKind, string> = { game: '#66c0f4', view: '#9bd36b', listen: '#e3a35b', watch: '#c78ae6' };
const KIND_LABELS = (): Record<PlayKind, string> => ({ game: t('ゲーム'), view: t('閲覧'), listen: t('再生（音声）'), watch: t('再生（動画）') });

const formatMonth = (month: string): string => {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(locale(), { year: 'numeric', month: 'short' });
};

/**
 * 統計の「利用時間」。ゲームのプレイ時間と、内部ビューアで見た・再生した時間を、期間（使った月）・サイトで集計する。
 * 作品・種別・タグ・ブランド・人は、使った時間の長い順に並べる
 */
/** 利用時間を、共有の画像の形に詰める */
function usageImageSpec(stats: UsageStats, period: string, note: string): StatsImageSpec {
  const labels = KIND_LABELS();
  const kinds = PLAY_KINDS.filter((k) => stats.byKind[k] > 0);
  const ranking = (items: RankItem[]): StatsImageSpec['lists'][number]['items'] =>
    items.slice(0, 10).map((r) => ({ label: r.label, value: formatPlayTime(r.count), count: r.count }));
  return {
    title: t('利用時間'),
    period,
    note,
    cards: [
      { value: formatPlayTime(stats.totalMs), label: t('{works} 作品 ・ {sessions} 回', { works: stats.works, sessions: stats.sessions }) },
      ...kinds.map((k) => ({ value: formatPlayTime(stats.byKind[k]), label: labels[k] }))
    ],
    chart: {
      title: t('月ごとの利用時間'),
      months: stats.monthly.map((m) => m.month),
      series: kinds.map((k) => ({ label: labels[k], color: KIND_COLORS[k], values: stats.monthly.map((m) => m.byKind[k]) }))
    },
    lists: [
      { title: t('よく使った作品'), items: ranking(stats.topWorks) },
      { title: t('タグ'), items: ranking(stats.tags) },
      { title: t('ブランド・サークル'), items: ranking(stats.makers) },
      { title: t('声優'), items: ranking(stats.voices) }
    ],
    footer: new Date().toLocaleDateString(locale())
  };
}

export default function UsageStatsPanel({
  filter,
  siteLabels,
  period,
  note,
  onShareResult
}: {
  filter: StatsFilter;
  siteLabels: Record<string, string>;
  /** 期間の文（集計の最初・最後の月を渡すと、指定の無い端を埋める） */
  period: (first: string | null, last: string | null) => string;
  note: string;
  onShareResult: (message: string, error?: boolean) => void;
}): JSX.Element {
  const [stats, setStats] = useState<UsageStats | null>(null);
  useEffect(() => {
    let cancelled = false;
    void window.api.stats.usage(filter).then((s) => {
      if (!cancelled) setStats(s);
    });
    return () => {
      cancelled = true;
    };
  }, [filter]);

  if (!stats) return <p className="muted">{t('集計しています…')}</p>;
  if (stats.totalMs === 0) {
    return (
      <p className="muted">
        {t('この期間の利用時間の記録はありません。ゲームは「▶ 起動」で起動したとき、内蔵のビューアは見ている・再生している間を記録します（設定の「全般」でオン・オフ）。')}
      </p>
    );
  }
  const labels = KIND_LABELS();
  const kinds = PLAY_KINDS.filter((k) => stats.byKind[k] > 0);
  const periodText = period(stats.firstMonth, stats.lastMonth);
  return (
    <>
      <div className="stats__head">
        <div className="detail__heading">{t('概要')}</div>
        <ShareMenu
          className="btn btn--xs"
          source={{ name: t('利用時間'), render: (format) => drawStatsImage(usageImageSpec(stats, periodText, note), format) }}
          onResult={onShareResult}
        />
      </div>
      <div className="stats__cards">
        <div className="stats__card">
          <div className="stats__value">{formatPlayTime(stats.totalMs)}</div>
          <div className="muted">
            {stats.firstMonth && stats.lastMonth
              ? `${periodText} ・ ${t('{works} 作品 ・ {sessions} 回', { works: stats.works, sessions: stats.sessions })}`
              : t('{works} 作品 ・ {sessions} 回', { works: stats.works, sessions: stats.sessions })}
          </div>
        </div>
        {kinds.map((k) => (
          <div key={k} className="stats__card">
            <div className="stats__value">{formatPlayTime(stats.byKind[k])}</div>
            <div className="muted">{labels[k]}</div>
          </div>
        ))}
      </div>

      <div className="detail__heading">{t('月ごとの利用時間')}</div>
      <UsageMonthly stats={stats} kinds={kinds} />

      <div className="stats__grid">
        <TimeRankList
          title={t('よく使った作品')}
          items={stats.topWorks.slice(0, 15)}
          total={stats.totalMs}
          note={(item) => {
            const work = stats.topWorks.find((w) => w.key === item.key);
            return work ? `${work.productId} ・ ${siteLabels[work.siteId] ?? work.siteId}` : '';
          }}
        />
        <TimeRankList title={t('種別')} items={stats.byWorkType.map((w) => ({ ...w, label: t(w.label) }))} total={stats.totalMs} />
        <TimeRankList title={t('タグ')} items={stats.tags.slice(0, 15)} total={stats.totalMs} />
        <TimeRankList title={t('ブランド・サークル')} items={stats.makers.slice(0, 10)} total={stats.totalMs} />
        <TimeRankList title={t('声優')} items={stats.voices.slice(0, 10)} total={stats.totalMs} />
        <TimeRankList title={t('作者・イラスト・シナリオ')} items={stats.authors.slice(0, 10)} total={stats.totalMs} />
        <UsageWeekHour cells={stats.weekHour} />
      </div>
      <p className="muted detail__note">
        {t('タグ・ブランド・人は、その作品で使った時間をそれぞれに足しています（1 つの作品に複数のタグがあれば、どのタグにも同じ時間が入ります）。')}
      </p>
    </>
  );
}

/** 時間の長い順の一覧（購入数の一覧と同じ見た目） */
function TimeRankList({ title, items, total, note }: { title: string; items: RankItem[]; total: number; note?: (item: RankItem) => string }): JSX.Element {
  const max = Math.max(1, ...items.map((i) => i.count));
  return (
    <div>
      <div className="stats__listTitle">{title}</div>
      {items.length === 0 && <p className="muted">{t('該当なし')}</p>}
      <ol className="stats__list">
        {items.map((item) => (
          <li key={item.key} title={[note?.(item), t('{0}（{1}%）', { 0: formatPlayTime(item.count), 1: ((item.count / total) * 100).toFixed(1) })].filter(Boolean).join('\n')}>
            <span className="stats__bar" style={{ width: `${(item.count / max) * 100}%` }} />
            <span className="stats__name">{item.label}</span>
            <span className="stats__count">{formatPlayTime(item.count)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** 月ごとの利用時間（種類ごとに積み上げ） */
function UsageMonthly({ stats, kinds }: { stats: UsageStats; kinds: PlayKind[] }): JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null);
  const labels = KIND_LABELS();
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || stats.monthly.length === 0) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = 140;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const max = Math.max(1, ...stats.monthly.map((m) => m.ms));
    const bw = w / stats.monthly.length;
    stats.monthly.forEach((m, i) => {
      let y = h - 16;
      for (const k of kinds) {
        const bh = (m.byKind[k] / max) * (h - 24);
        ctx.fillStyle = KIND_COLORS[k];
        ctx.fillRect(i * bw, y - bh, Math.max(1, bw - 1), bh);
        y -= bh;
      }
    });
    // 年の区切り（1 月だけ。年の幅が狭いときは間引く）。期間が 1 年に満たなければ最初の月
    ctx.fillStyle = '#8f98a0';
    ctx.font = '11px sans-serif';
    const every = Math.max(1, Math.ceil(36 / (bw * 12)));
    stats.monthly.forEach((m, i) => {
      if ((m.month.endsWith('-01') && Number(m.month.slice(0, 4)) % every === 0) || i === 0) ctx.fillText(formatMonth(m.month), i * bw + 2, h - 3);
    });
  }, [stats, kinds.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const peak = stats.monthly.reduce((a, b) => (b.ms > a.ms ? b : a), stats.monthly[0]);
  return (
    <div>
      <canvas ref={ref} className="stats__monthly" style={{ height: 140 }} role="img" aria-label={t('月ごとの利用時間')} />
      <div className="stats__legend muted">
        {kinds.map((k) => (
          <span key={k}>
            <i style={{ background: KIND_COLORS[k] }} />
            {labels[k]}
          </span>
        ))}
        {peak && peak.ms > 0 && <span>{t('最も長い月: {0}（{1}）', { 0: formatMonth(peak.month), 1: formatPlayTime(peak.ms) })}</span>}
      </div>
    </div>
  );
}

/** 曜日 × 時間帯ごとの利用時間 */
function UsageWeekHour({ cells }: { cells: number[][] }): JSX.Element {
  const days = [t('日'), t('月'), t('火'), t('水'), t('木'), t('金'), t('土')];
  const max = Math.max(1, ...cells.flat());
  return (
    <div>
      <div className="stats__listTitle">{t('曜日・時間帯')}</div>
      <p className="muted detail__note">{t('使っていた時間を、曜日と時間帯ごとに')}</p>
      <div className="stats__heat" role="img" aria-label={t('曜日・時間帯')}>
        {cells.map((row, d) => (
          <div key={d} className="stats__heatRow">
            <span className="stats__heatDay">{days[d]}</span>
            {row.map((v, h) => (
              <span key={h} className="stats__heatCell" style={{ opacity: v ? 0.15 + (0.85 * v) / max : 0.05 }} title={`${days[d]} ${h}:00 ${formatPlayTime(v)}`} />
            ))}
          </div>
        ))}
        <div className="stats__heatRow muted">
          <span className="stats__heatDay" />
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="stats__heatHour">{h % 6 === 0 ? h : ''}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
