import { useEffect, useMemo, useState } from 'react';
import { t } from '@shared/i18n';
import { parseDay, type DateField } from '@shared/dateRange';
import { WORK_TYPE_LABELS, type LibraryQuery, type Product, type SortKey, type WorkType } from '@shared/types';
import type { TierItem } from '@shared/tierList';

const PAGE = 60;

/** 表紙（手元の表紙が読めなければ元の URL、それも無ければ名前） */
export function TierCover({ item }: { item: Pick<TierItem, 'title' | 'kind' | 'coverPath' | 'coverUrl'> }): JSX.Element {
  const local = item.coverPath ? `libcover://${item.coverPath}` : null;
  const [src, setSrc] = useState(local ?? item.coverUrl);
  return src ? (
    <img
      src={src}
      alt={item.title}
      draggable={false}
      loading="lazy"
      onError={() => setSrc(item.coverUrl && src !== item.coverUrl ? item.coverUrl : null)}
    />
  ) : (
    <span className={`tier__noCover ${item.kind === 'text' ? 'tier__noCover--text' : ''}`}>{item.title}</span>
  );
}

interface Props {
  /** 表に入っている作品の id と、置いてある段の名前（未分類は null） */
  placement: Map<number, string | null>;
  busy: boolean;
  /** 未分類に足す */
  onAdd: (productRefs: number[]) => void;
  /** 段へドラッグし始めた・やめた作品 */
  onDrag: (productRef: number | null) => void;
  /** 表の項目がここへドラッグされてきたら（未分類へ戻す）。受けたら true */
  onDropBack: () => boolean;
  onClose: () => void;
}

/**
 * ティア表の「作品を探す」。一覧に戻らずに、ここで条件を変えながら作品を探して足す。
 * 押すと未分類に足し、段へドラッグするとその段に置く
 */
export default function TierFinder({ placement, busy, onAdd, onDrag, onDropBack, onClose }: Props): JSX.Element {
  const [search, setSearch] = useState('');
  const [workType, setWorkType] = useState<WorkType | ''>('');
  const [favorite, setFavorite] = useState(false);
  const [used, setUsed] = useState(false);
  const [dateField, setDateField] = useState<DateField | ''>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sort, setSort] = useState<SortKey>('purchased');
  const [hidePlaced, setHidePlaced] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [page, setPage] = useState<{ items: Product[]; total: number } | null>(null);

  const query: LibraryQuery = useMemo(() => {
    const dateFrom = parseDay(from);
    const dateTo = parseDay(to);
    return {
      search: search.trim() || undefined,
      searchFields: ['title', 'maker', 'creators'],
      workTypes: workType ? [workType] : undefined,
      favoriteOnly: favorite || undefined,
      usedOnly: used || undefined,
      ...(dateField && (dateFrom || dateTo) ? { dateField, dateFrom: dateFrom ?? undefined, dateTo: dateTo ?? undefined } : {}),
      sortKey: sort,
      sortDir: sort === 'title' ? 'asc' : 'desc'
    };
  }, [search, workType, favorite, used, dateField, from, to, sort]);

  // 条件を変えたら最初のページから
  useEffect(() => setLimit(PAGE), [query]);

  useEffect(() => {
    let cancelled = false;
    // 打っている途中は少し待つ
    const timer = setTimeout(() => {
      void window.api.library.query({ ...query, limit, offset: 0 }).then((result) => {
        if (!cancelled) setPage({ items: result.items, total: result.total });
      });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, limit]);

  // 段に置いた作品だけを「済み」にする。未分類の作品はまだ並べていないので、ふつうに出す
  const isPlaced = (id: number): boolean => typeof placement.get(id) === 'string';
  const items = (page?.items ?? []).filter((p) => !hidePlaced || !isPlaced(p.id));
  const addAll = async (): Promise<void> => onAdd(await window.api.library.queryIds(query));

  return (
    <aside
      className="tier__finder"
      aria-label={t('作品を探す')}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        if (onDropBack()) e.preventDefault();
      }}
    >
      <div className="tier__finderHead">
        <strong>{t('作品を探す')}</strong>
        <button className="detail__close" onClick={onClose} aria-label={t('作品を探すを閉じる')}>
          ×
        </button>
      </div>
      <input
        className="input input--sm"
        type="search"
        value={search}
        placeholder={t('タイトル・ブランド・人で検索')}
        aria-label={t('タイトル・ブランド・人で検索')}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div className="tier__finderRow">
        <select className="select select--xs" value={workType} aria-label={t('種別')} onChange={(e) => setWorkType(e.target.value as WorkType | '')}>
          <option value="">{t('すべての種別')}</option>
          {(Object.keys(WORK_TYPE_LABELS) as WorkType[]).map((w) => (
            <option key={w} value={w}>
              {t(WORK_TYPE_LABELS[w])}
            </option>
          ))}
        </select>
        <select className="select select--xs" value={sort} aria-label={t('並び')} onChange={(e) => setSort(e.target.value as SortKey)}>
          <option value="purchased">{t('購入日順')}</option>
          <option value="released">{t('発売日順')}</option>
          <option value="used">{t('利用日順')}</option>
          <option value="playtime">{t('利用時間順')}</option>
          <option value="title">{t('タイトル順')}</option>
        </select>
      </div>
      <div className="tier__finderRow">
        <label className="check">
          <input type="checkbox" checked={favorite} onChange={(e) => setFavorite(e.target.checked)} />
          <span>{t('★ お気に入り')}</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={used} onChange={(e) => setUsed(e.target.checked)} />
          <span>{t('♥ 使った')}</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={hidePlaced} onChange={(e) => setHidePlaced(e.target.checked)} />
          <span>{t('段に置いていないものだけ')}</span>
        </label>
      </div>
      <div className="tier__finderRow">
        <select className="select select--xs" value={dateField} aria-label={t('日付の範囲')} onChange={(e) => setDateField(e.target.value as DateField | '')}>
          <option value="">{t('日付の指定なし')}</option>
          <option value="purchased">{t('購入日')}</option>
          <option value="used">{t('利用日')}</option>
          <option value="released">{t('発売日')}</option>
          <option value="downloaded">{t('ダウンロード日')}</option>
        </select>
        {dateField && (
          <>
            <input className="input input--sm tier__finderDate" type="date" value={from} max={to || undefined} aria-label={t('開始日')} onChange={(e) => setFrom(e.target.value)} />
            <span>〜</span>
            <input className="input input--sm tier__finderDate" type="date" value={to} min={from || undefined} aria-label={t('終了日')} onChange={(e) => setTo(e.target.value)} />
          </>
        )}
      </div>
      <div className="tier__finderRow">
        <span className="muted">{page ? t('{0} 件', { 0: page.total.toLocaleString() }) : t('読み込み中…')}</span>
        <button className="btn btn--xs" disabled={busy || !page || page.total === 0} title={t('この条件に合う作品を、すべて未分類に足します')} onClick={() => void addAll()}>
          {t('すべて足す')}
        </button>
      </div>
      <p className="muted tier__hint">{t('押すと未分類に足します。段へドラッグすると、その段に置きます。段の項目をここへドラッグすると、未分類に戻します。')}</p>
      <div className="tier__finderList">
        {items.map((p) => {
          const inList = placement.has(p.id);
          const tier = placement.get(p.id) ?? null;
          const placed = typeof tier === 'string';
          return (
            <button
              key={p.id}
              className={`tier__item tier__finderItem ${placed ? 'tier__finderItem--added' : ''}`}
              title={[p.title, p.maker, placed ? t('段「{0}」に置いています', { 0: tier || '—' }) : inList ? t('未分類に入っています') : '']
                .filter(Boolean)
                .join('\n')}
              aria-label={p.title}
              disabled={busy}
              draggable={!busy}
              onDragStart={(e) => {
                onDrag(p.id);
                e.dataTransfer.setData('text/plain', p.title);
                e.dataTransfer.effectAllowed = 'copyMove';
              }}
              onDragEnd={() => onDrag(null)}
              onClick={() => {
                if (!inList) onAdd([p.id]);
              }}
            >
              <TierCover item={{ title: p.title, kind: 'work', coverPath: p.coverPath, coverUrl: p.coverUrl }} />
              {placed && <span className="tier__finderCheck">{tier || '✓'}</span>}
              {inList && !placed && <span className="tier__finderBadge">{t('未分類')}</span>}
            </button>
          );
        })}
      </div>
      {page && page.items.length < page.total && (
        <button className="btn btn--xs btn--ghost" onClick={() => setLimit((n) => n + PAGE)}>
          {t('もっと見る')}
        </button>
      )}
    </aside>
  );
}
