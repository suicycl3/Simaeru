import type { DateField } from '@shared/dateRange';
import { SEARCH_FIELD_LABELS, type SearchField, type SortDir, type SortKey } from '@shared/types';
import ClearableInput from './ClearableInput';
import MenuButton from './MenuButton';
import { t } from '@shared/i18n';

export interface DateRange {
  field: DateField | '';
  /** 'YYYY-MM-DD'。未入力は '' */
  from: string;
  to: string;
}

export const NO_DATE_RANGE: DateRange = { field: '', from: '', to: '' };

const DATE_FIELDS: Array<{ value: DateField; label: string }> = [
  { value: 'purchased', label: t('購入日') },
  { value: 'used', label: t('利用日') },
  { value: 'released', label: t('発売日') },
  { value: 'downloaded', label: t('ダウンロード日') }
];

interface Props {
  search: string;
  onSearch: (v: string) => void;
  /** 検索語を正規表現として扱う */
  useRegex: boolean;
  onUseRegex: (v: boolean) => void;
  /** 正規表現が不正なときの理由 */
  regexError: string | null;
  /** 検索の対象。既定はタイトルとブランド */
  searchFields: SearchField[];
  onSearchFields: (fields: SearchField[]) => void;
  /** 日付の範囲指定。field が '' なら指定しない */
  dateRange: DateRange;
  onDateRange: (v: DateRange) => void;
  sortKey: SortKey;
  onSortKey: (v: SortKey) => void;
  /** シャッフルの並びを作り直す */
  onReshuffle: () => void;
  sortDir: SortDir;
  onSortDir: (v: SortDir) => void;
  view: 'grid' | 'list';
  onView: (v: 'grid' | 'list') => void;
  /** カードにタグ・ブランド・出演者を出す */
  showTags: boolean;
  onShowTags: (v: boolean) => void;
  /** タグ・声優・サークルなどの索引を開く */
  onOpenIndex: () => void;
  /** ティア表を開く */
  onOpenTiers: () => void;
  /** グリッドのカードの大きさ（列の数） */
  cardSize: 'small' | 'medium' | 'large';
  onCardSize: (v: 'small' | 'medium' | 'large') => void;
  total: number;
  /** いま表示している範囲をまとめてダウンロードする */
  onDownloadAll: () => void;
  /** 手元にある作品を表示しているとき（ダウンロード済みなど）だけ、削除のメニューを出す */
  canTrash: boolean;
  /** 表示中の作品すべての手元のファイルを削除する */
  onTrashAll: () => void;
  /** 選んで削除する（選ぶ画面を、削除を主にして開く） */
  onStartDeleting: () => void;
  /** 選んでダウンロードするモード */
  selecting: boolean;
  onStartSelecting: () => void;
  /** 表示中のすべてをプレイリストに入れる */
  onAddShownToPlaylist: () => void;
  /** カードを選んでプレイリストに入れる */
  onStartPlaylisting: () => void;
  syncing: boolean;
  /** full: true で全件取り直す */
  onSync: (opts?: { full?: boolean }) => void;
  onCancel: () => void;
}

const SORT_KEYS: Array<{ value: SortKey; label: string }> = [
  { value: 'purchased', label: t('購入日順') },
  { value: 'released', label: t('発売日順') },
  { value: 'title', label: t('タイトル順') },
  { value: 'maker', label: t('ブランド順') },
  { value: 'used', label: t('利用日順') },
  { value: 'downloaded', label: t('ダウンロード順') },
  { value: 'playtime', label: t('利用時間順') },
  { value: 'playlist', label: t('プレイリスト順') },
  { value: 'shuffle', label: t('シャッフル') }
];

/** 基準ごとに「昇順/降順」の呼び方を変えると意味が伝わりやすい */
const DIR_LABEL: Record<Exclude<SortKey, 'shuffle'>, { asc: string; desc: string }> = {
  purchased: { asc: t('古い順'), desc: t('新しい順') },
  released: { asc: t('古い順'), desc: t('新しい順') },
  title: { asc: 'A→Z', desc: 'Z→A' },
  maker: { asc: 'A→Z', desc: 'Z→A' },
  used: { asc: t('古い順'), desc: t('最近の順') },
  downloaded: { asc: t('古い順'), desc: t('新しい順') },
  playtime: { asc: t('短い順'), desc: t('長い順') },
  playlist: { asc: t('追加した順'), desc: t('新しく追加した順') }
};

export default function Toolbar({
  search,
  onSearch,
  useRegex,
  onUseRegex,
  regexError,
  searchFields,
  onSearchFields,
  dateRange,
  onDateRange,
  sortKey,
  onSortKey,
  onReshuffle,
  sortDir,
  onSortDir,
  view,
  onView,
  showTags,
  onShowTags,
  onOpenIndex,
  onOpenTiers,
  cardSize,
  onCardSize,
  total,
  onDownloadAll,
  canTrash,
  onTrashAll,
  onStartDeleting,
  selecting,
  onStartSelecting,
  onAddShownToPlaylist,
  onStartPlaylisting,
  syncing,
  onSync,
  onCancel
}: Props): JSX.Element {

  return (
    <header className="toolbar">
      <div className="toolbar__search">
        <ClearableInput
          value={search}
          onChange={onSearch}
          placeholder={useRegex ? t('正規表現で検索（例: ^魔法.*少女$）') : t('タイトル・ブランドで検索')}
        />
      </div>

      {/* 検索の設定（検索欄の下の行） */}
      <div className="toolbar__options">
        {/* 正規表現モードはタイトル/ブランド/作者/タグを対象に総当たりする（索引は使えない） */}
        <label className="toolbar__regex" title={t('正規表現で検索します（大文字小文字は区別しません）')}>
          <input type="checkbox" checked={useRegex} onChange={(e) => onUseRegex(e.target.checked)} />
          {t('正規表現')}
        </label>
        {/* 検索の対象。説明文や作品IDを足すと全文検索の索引が使えないので総当たりになる */}
        <div className="toolbar__fields">
          {(['title', 'maker', 'description', 'productId', 'creators'] as SearchField[]).map((f) => (
            <label key={f} className="toolbar__regex" title={t('{0}を検索対象にする', { 0: t(SEARCH_FIELD_LABELS[f]) })}>
              <input
                type="checkbox"
                checked={searchFields.includes(f)}
                onChange={(e) =>
                  onSearchFields(
                    e.target.checked
                      ? [...searchFields, f]
                      : searchFields.filter((v) => v !== f).length
                        ? searchFields.filter((v) => v !== f)
                        : ['title']
                  )
                }
              />
              {t(SEARCH_FIELD_LABELS[f])}
            </label>
          ))}
        </div>
        <div className="toolbar__dates">
          <select
            className="select select--xs"
            value={dateRange.field}
            aria-label={t('日付で絞り込む')}
            title={t('日付の範囲で絞り込みます')}
            onChange={(e) => {
              const field = e.target.value as DateField | '';
              onDateRange(field ? { ...dateRange, field } : NO_DATE_RANGE);
            }}
          >
            <option value="">{t('日付の指定なし')}</option>
            {DATE_FIELDS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
          {dateRange.field && (
            <>
              <input
                type="date"
                className="input input--date"
                value={dateRange.from}
                max={dateRange.to || undefined}
                aria-label={t('開始日')}
                onChange={(e) => onDateRange({ ...dateRange, from: e.target.value })}
              />
              <span className="muted">〜</span>
              <input
                type="date"
                className="input input--date"
                value={dateRange.to}
                min={dateRange.from || undefined}
                aria-label={t('終了日')}
                onChange={(e) => onDateRange({ ...dateRange, to: e.target.value })}
              />
              <button className="link" onClick={() => onDateRange(NO_DATE_RANGE)}>
                {t('解除')}
              </button>
              {dateRange.from && dateRange.to && dateRange.from > dateRange.to && (
                <span className="toolbar__regexError">{t('開始日が終了日より後です')}</span>
              )}
            </>
          )}
        </div>
        {regexError && <span className="toolbar__regexError">{t('式が不正です: {regexError}', { regexError })}</span>}
      </div>

      {/* 表示の操作（件数・並べ替え・グリッド/リスト・タグ）。設定の行の右 */}
      <div className="toolbar__view">
      <span className="toolbar__count">{t('{0} 件', { 0: total.toLocaleString() })}</span>

      <select
        className="select"
        value={sortKey}
        aria-label={t('並べ替えの基準')}
        onChange={(e) => onSortKey(e.target.value as SortKey)}
      >
        {SORT_KEYS.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>

      {sortKey === 'shuffle' ? (
        // シャッフルに向きは無い。代わりに並びを作り直すボタンを置く
        <button className="btn btn--ghost btn--dir" title={t('別の並びにシャッフルし直します')} onClick={onReshuffle}>
          🔀 {t('もう一度')}
        </button>
      ) : (
        <button
          className="btn btn--ghost btn--dir"
          title={sortDir === 'asc' ? t('昇順') : t('降順')}
          onClick={() => onSortDir(sortDir === 'asc' ? 'desc' : 'asc')}
        >
          {sortDir === 'asc' ? '↑' : '↓'} {DIR_LABEL[sortKey][sortDir]}
        </button>
      )}

      <div className="segmented">
        <button className={view === 'grid' ? 'on' : ''} onClick={() => onView('grid')}>
          {t('グリッド')}
        </button>
        <button className={view === 'list' ? 'on' : ''} onClick={() => onView('list')}>
          {t('リスト')}
        </button>
      </div>
      {/* グリッドのカードの大きさ（列の数）。幅を取らないよう選ぶ欄にする。
          リストでは使わないが、並びが動かないよう置いたまま選べなくする */}
      <select
        className="select"
        value={cardSize}
        disabled={view !== 'grid'}
        aria-label={t('カードの大きさ')}
        title={t('カードの大きさ')}
        onChange={(e) => onCardSize(e.target.value as 'small' | 'medium' | 'large')}
      >
        <option value="large">{t('大')}</option>
        <option value="medium">{t('中')}</option>
        <option value="small">{t('小')}</option>
      </select>
      <button
        className={`btn btn--ghost btn--toggle ${showTags ? 'btn--on' : ''}`}
        aria-pressed={showTags}
        title={t('カードにタグ・ブランド・出演者を出します（押すとそれで絞り込みます）')}
        onClick={() => onShowTags(!showTags)}
      >
        🏷 {t('タグ')}
      </button>
      <button
        className="btn btn--ghost"
        title={t('タグ・声優・サークルなどを一覧で見て、押したもので絞り込みます')}
        onClick={onOpenIndex}
      >
        📇 {t('索引')}
      </button>
      <button className="btn btn--ghost" title={t('作品を段に並べて順位を付けます')} onClick={onOpenTiers}>
        🏆 {t('ティア表')}
      </button>
      </div>

      {/* 作品への操作（ダウンロード・プレイリスト・削除・同期）。検索欄の行の右 */}
      <div className="toolbar__actions">

      <MenuButton
        label={t('ダウンロード')}
        title={t('いま表示している作品をダウンロードのキューに入れます')}
        onClick={onDownloadAll}
        menuTitle={t('ダウンロードのしかた')}
        items={[
          { label: t('表示中の {0} 件をダウンロード', { 0: total.toLocaleString() }), hint: t('絞り込んだ結果をまとめてキューに入れます'), onSelect: onDownloadAll },
          {
            label: t('選んでダウンロード…'),
            hint: t('カードを押して選びます（Ctrl+クリックでいつでも選べます）'),
            disabled: selecting,
            onSelect: onStartSelecting
          }
        ]}
      />

      <MenuButton
        label={t('プレイリスト')}
        title={t('いま表示している作品をプレイリストに入れます')}
        onClick={onAddShownToPlaylist}
        menuTitle={t('プレイリストへの入れかた')}
        items={[
          {
            label: t('表示中の {0} 件をプレイリストに追加', { 0: total.toLocaleString() }),
            hint: t('絞り込んだ結果をまとめて、選んだプレイリストの末尾に入れます'),
            disabled: total === 0,
            onSelect: onAddShownToPlaylist
          },
          {
            label: t('選んでプレイリストに追加…'),
            hint: t('カードを押して選び、選んだ作品をプレイリストに入れます'),
            disabled: selecting,
            onSelect: onStartPlaylisting
          }
        ]}
      />

      {canTrash && (
        <MenuButton
          label={t('削除')}
          title={t('いま表示している作品の、手元のファイルをごみ箱へ入れます')}
          onClick={onTrashAll}
          menuTitle={t('削除のしかた')}
          items={[
            {
              label: t('表示中の {0} 件のファイルを削除', { 0: total.toLocaleString() }),
              hint: t('絞り込んだ結果すべての手元のファイルを、確かめてからごみ箱へ入れます'),
              disabled: total === 0,
              onSelect: onTrashAll
            },
            {
              label: t('選んで削除…'),
              hint: t('カードを押して選び、選んだ作品のファイルをごみ箱へ入れます'),
              disabled: selecting,
              onSelect: onStartDeleting
            }
          ]}
        />
      )}

      {syncing ? (
        <button className="btn btn--ghost" onClick={onCancel}>
          {t('同期を中断')}
        </button>
      ) : (
        /* 既定は差分。購入履歴は新しい順に並ぶので、既知のぶんに当たった時点で打ち切る */
        <MenuButton
          label={t('購入履歴を同期')}
          className="btn btn--primary"
          title={t('新しく買った分を取り込みます')}
          onClick={() => onSync()}
          menuTitle={t('同期のしかた')}
          items={[
            { label: t('新しく買った分だけ（通常）'), hint: t('既知の作品に当たったところで打ち切ります'), onSelect: () => onSync() },
            { label: t('全件を取り直す'), hint: t('既知の分も含めて取り直します（時間がかかります）'), onSelect: () => onSync({ full: true }) }
          ]}
        />
      )}
      </div>
    </header>
  );
}
