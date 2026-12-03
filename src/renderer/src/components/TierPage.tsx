import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import type { Playlist } from '@shared/types';
import {
  DEFAULT_EXPORT,
  MAX_TIERS,
  MAX_TIER_ITEMS,
  MAX_TIER_LABEL,
  MAX_TIER_TEXT,
  TIER_COLORS,
  clearTier,
  moveItem,
  newTierId,
  removeTier,
  type TierAddResult,
  type TierBoard,
  type TierCellSize,
  type TierExportOptions,
  type TierImageFormat,
  type TierItem,
  type TierListSummary,
  type TierRow
} from '@shared/tierList';
import { t } from '@shared/i18n';
import { drawTierImage } from '../lib/tierImage';
import type { ShareSource } from '../lib/share';
import ShareMenu from './ShareMenu';
import TierFinder, { TierCover } from './TierFinder';

const LAST_KEY = 'tier.last';
const SIZE_KEY = 'tier.size';
const EXPORT_KEY = 'tier.export';
const FINDER_KEY = 'tier.finder';

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 覚えられないだけ */
  }
}

function readExport(): TierExportOptions {
  try {
    return { ...DEFAULT_EXPORT, ...(JSON.parse(readPref(EXPORT_KEY) ?? '{}') as Partial<TierExportOptions>) };
  } catch {
    return DEFAULT_EXPORT;
  }
}

/** 画面で読んだファイルのうち、画像らしいもの（中身はメインで確かめる） */
async function readImages(files: File[]): Promise<Array<{ name: string; data: Uint8Array }>> {
  const picked = files.filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(f.name));
  return Promise.all(picked.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })));
}

const SIZES: Array<{ value: TierCellSize; label: string }> = [
  { value: 'large', label: t('大') },
  { value: 'medium', label: t('中') },
  { value: 'small', label: t('小') }
];

interface Props {
  onClose: () => void;
  playlists: Playlist[];
  /** 一覧で選んでいる作品 */
  checkedIds: number[];
  /** 一覧に表示中（絞り込みに合う）の件数と、その ID */
  shownTotal: number;
  getShownIds: () => Promise<number[]>;
}

/**
 * ティア表: 作品や自分の画像・文字を S・A などの段にドラッグして並べる。表はいくつでも作れて、変えるたびに保存する。
 * ドラッグできない操作のために、項目を押して選んでから、行き先のボタンで移すこともできる。
 */
export default function TierPage({ onClose, playlists, checkedIds, shownTotal, getShownIds }: Props): JSX.Element {
  const [lists, setLists] = useState<TierListSummary[] | null>(null);
  const [board, setBoard] = useState<TierBoard | null>(null);
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  /** 段の「⋯」で開いているメニュー */
  const [rowMenu, setRowMenu] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportOptions, setExportOptions] = useState<TierExportOptions>(readExport);
  const [size, setSize] = useState<TierCellSize>(() => {
    const saved = readPref(SIZE_KEY);
    return saved === 'small' || saved === 'large' ? saved : 'medium';
  });
  const [fileOver, setFileOver] = useState(false);
  const dragged = useRef<number | null>(null);
  /** 「作品を探す」から段へドラッグしている作品 */
  const draggedWork = useRef<number | null>(null);
  const [finderOpen, setFinderOpen] = useState(() => readPref(FINDER_KEY) === '1');
  const fileInput = useRef<HTMLInputElement>(null);
  const boardRef = useRef<TierBoard | null>(null);
  /** 保存は出した順に 1 つずつ（古い並びがあとから上書きしないように） */
  const saving = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => writePref(SIZE_KEY, size), [size]);
  useEffect(() => writePref(FINDER_KEY, finderOpen ? '1' : '0'), [finderOpen]);
  useEffect(() => writePref(EXPORT_KEY, JSON.stringify(exportOptions)), [exportOptions]);
  // 段のメニューは、ほかの所を押したら閉じる
  useEffect(() => {
    if (!rowMenu) return;
    const close = (e: MouseEvent): void => {
      if (!(e.target as HTMLElement).closest('.tier__menuWrap')) setRowMenu(null);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [rowMenu]);

  const fail = useCallback((err: unknown) => setError(err instanceof Error ? err.message : String(err)), []);

  const show = useCallback((next: TierBoard | null) => {
    boardRef.current = next;
    setBoard(next);
    setName(next?.name ?? '');
    if (next) writePref(LAST_KEY, String(next.id));
  }, []);

  const open = useCallback(
    async (id: number | null) => {
      await saving.current;
      const all = await window.api.tiers.list();
      setLists(all);
      const target = all.find((l) => l.id === id) ?? all[0];
      show(target ? await window.api.tiers.get(target.id) : null);
      setSelected(null);
    },
    [show]
  );

  useEffect(() => {
    void open(Number(readPref(LAST_KEY)) || null).catch(fail);
  }, [open, fail]);

  // MCP（AI のアプリ）が表を作った・並べたら、一覧と開いている表を読み直す
  useEffect(
    () =>
      window.api.on.tiersChanged(({ id }) => {
        const current = boardRef.current?.id ?? null;
        void open(current ?? id).catch(fail);
      }),
    [open, fail]
  );

  /** 画面の並びを変えて保存する */
  const change = (update: (b: TierBoard) => Partial<TierBoard>): void => {
    const current = boardRef.current;
    if (!current) return;
    const next = { ...current, ...update(current) };
    boardRef.current = next;
    setBoard(next);
    setMessage('');
    saving.current = saving.current
      .then(() => window.api.tiers.save(next.id, { tiers: next.tiers, items: next.items.map(({ id, tier }) => ({ id, tier })) }))
      .catch(fail);
  };

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await work();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const create = (): Promise<void> =>
    run(async () => {
      const taken = new Set((lists ?? []).map((l) => l.name));
      let n = (lists?.length ?? 0) + 1;
      while (taken.has(t('ティア表 {n}', { n }))) n++;
      const made = await window.api.tiers.create(t('ティア表 {n}', { n }));
      await open(made.id);
    });

  const duplicate = (): Promise<void> =>
    run(async () => {
      const current = boardRef.current;
      if (!current) return;
      await saving.current;
      const copy = await window.api.tiers.duplicate(current.id);
      await open(copy?.id ?? current.id);
    });

  const rename = (): void => {
    const current = boardRef.current;
    if (!current) return;
    const next = name.trim();
    if (!next || next === current.name) {
      setName(current.name);
      return;
    }
    void run(async () => {
      await window.api.tiers.rename(current.id, next);
      await open(current.id);
    });
  };

  const remove = (): void => {
    const current = boardRef.current;
    if (!current || !window.confirm(t('ティア表「{name}」を削除しますか？（作品は残ります）', { name: current.name }))) return;
    void run(async () => {
      await saving.current;
      await window.api.tiers.remove(current.id);
      await open(null);
    });
  };

  const report = (result: TierAddResult): void => {
    const parts = [
      result.added > 0 ? t('{added} 件を未分類に足しました', { added: result.added }) : t('足す項目がありません（すべて入っています）'),
      result.overflow > 0 ? t('上限の {max} 件を超える {overflow} 件は入れていません', { max: MAX_TIER_ITEMS, overflow: result.overflow }) : '',
      result.rejected?.length ? t('画像として読めないか大きすぎるファイル: {names}', { names: result.rejected.join(', ') }) : ''
    ];
    setMessage(parts.filter(Boolean).join(' / '));
  };

  /** 足して、表を読み直す */
  const add = (work: (id: number) => Promise<TierAddResult>): Promise<void> =>
    run(async () => {
      const current = boardRef.current;
      if (!current) return;
      await saving.current;
      const result = await work(current.id);
      await open(current.id);
      report(result);
    });

  const addFiles = (list: FileList): void => {
    const files = [...list];
    void add(async (id) => {
      const images = await readImages(files);
      if (images.length === 0) return { added: 0, overflow: 0, rejected: files.map((f) => f.name) };
      return window.api.tiers.addImages(id, images);
    });
  };

  const addText = (): void => {
    const value = text.trim();
    if (!value) return;
    setText('');
    void add((id) => window.api.tiers.addText(id, value));
  };

  /** 共有（コピー・保存）する画像。形式は行き先が決める。画質・大きさなどは「画像の設定」のもの */
  const shareSource: ShareSource | null = board
    ? {
        name: board.name,
        render: async (format: TierImageFormat) => {
          const current = boardRef.current;
          if (!current) throw new Error('no board');
          await saving.current;
          return drawTierImage(current, await window.api.tiers.covers(current.id), { ...exportOptions, format }, t('未分類'));
        }
      }
    : null;
  const onShareResult = (text: string, isError = false): void => {
    setError(isError ? text : '');
    setMessage(isError ? '' : text);
  };

  const move = (id: number, tier: string | null, before: number | null = null): void =>
    change((b) => ({ items: moveItem(b.items, id, tier, before) }));

  const takeOut = (id: number): void => {
    change((b) => ({ items: b.items.filter((i) => i.id !== id) }));
    setSelected(null);
  };

  const editTier = (id: string, patch: Partial<TierRow>): void =>
    change((b) => ({ tiers: b.tiers.map((r) => (r.id === id ? { ...r, ...patch } : r)) }));

  const shiftTier = (index: number, step: -1 | 1): void =>
    change((b) => {
      const tiers = [...b.tiers];
      const [row] = tiers.splice(index, 1);
      tiers.splice(index + step, 0, row);
      return { tiers };
    });

  /** at の位置に段を入れる */
  const insertTier = (at: number): void =>
    change((b) => {
      const tiers = [...b.tiers];
      tiers.splice(at, 0, { id: newTierId(b.tiers), label: t('新しい段'), color: TIER_COLORS[b.tiers.length % TIER_COLORS.length] });
      return { tiers };
    });

  /** 「作品を探す」から段へ落とした作品を置く。表に無ければ足してから移す */
  const placeWork = (productRef: number, tier: string | null, before: number | null): Promise<void> =>
    run(async () => {
      const current = boardRef.current;
      if (!current) return;
      await saving.current;
      if (!current.items.some((i) => i.productRef === productRef)) {
        const result = await window.api.tiers.add(current.id, [productRef]);
        if (result.added === 0) {
          report(result);
          return;
        }
        await open(current.id);
      }
      const item = boardRef.current?.items.find((i) => i.productRef === productRef);
      if (item) move(item.id, tier, before);
    });

  const reset = (): void => {
    if (!window.confirm(t('すべての項目を未分類に戻しますか？'))) return;
    change((b) => ({ items: clearTier(b.items, null) }));
  };

  /** 外（エクスプローラーなど）からファイルを持ってきているか */
  const isFileDrag = (e: DragEvent): boolean =>
    dragged.current === null && draggedWork.current === null && e.dataTransfer.types.includes('Files');

  /** 段（未分類は null）の、項目を置ける場所 */
  const zone = (tier: string | null, label: string): JSX.Element => {
    const items = board?.items.filter((i) => i.tier === tier) ?? [];
    const drop = (e: DragEvent, before: number | null): void => {
      if (draggedWork.current !== null) {
        e.preventDefault();
        e.stopPropagation();
        const ref = draggedWork.current;
        draggedWork.current = null;
        void placeWork(ref, tier, before);
        return;
      }
      if (dragged.current === null) return; // ファイルは表全体で受ける
      e.preventDefault();
      e.stopPropagation();
      move(dragged.current, tier, before);
      dragged.current = null;
    };
    return (
      <div
        className="tier__zone"
        role="group"
        aria-label={label}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => drop(e, null)}
        onClick={(e) => {
          if (e.target === e.currentTarget && selected !== null) {
            move(selected, tier);
            setSelected(null);
          }
        }}
      >
        {items.map((item, index) => (
          <button
            key={item.id}
            className={`tier__item ${selected === item.id ? 'tier__item--on' : ''}`}
            title={item.maker ? `${item.title}\n${item.maker}` : item.title}
            aria-label={item.title}
            aria-pressed={selected === item.id}
            draggable
            onDragStart={(e) => {
              dragged.current = item.id;
              e.dataTransfer.setData('text/plain', item.title);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragEnd={() => (dragged.current = null)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              // 項目の右半分に落としたら、その後ろに入れる
              const box = e.currentTarget.getBoundingClientRect();
              const after = e.clientX > box.left + box.width / 2;
              drop(e, after ? (items[index + 1]?.id ?? null) : item.id);
            }}
            onClick={() => setSelected((v) => (v === item.id ? null : item.id))}
            onKeyDown={(e) => {
              if (e.key === 'Delete') takeOut(item.id);
            }}
          >
            <TierCover item={item} />
          </button>
        ))}
      </div>
    );
  };

  const picked = board?.items.find((i) => i.id === selected) ?? null;
  /** 作品ごとの、置いてある段の名前（未分類は null） */
  const placement = new Map(
    (board?.items ?? []).flatMap((i) =>
      i.productRef !== null ? [[i.productRef, i.tier === null ? null : (board?.tiers.find((r) => r.id === i.tier)?.label ?? null)] as const] : []
    )
  );
  const unranked = board?.items.filter((i) => i.tier === null).length ?? 0;
  const ranked = (board?.items.length ?? 0) - unranked;
  const setOption = <K extends keyof TierExportOptions>(key: K, value: TierExportOptions[K]): void =>
    setExportOptions((o) => ({ ...o, [key]: value }));
  const sizeSelect = (value: TierCellSize, onChange: (v: TierCellSize) => void, className = 'select'): JSX.Element => (
    <select className={className} value={value} aria-label={t('項目の大きさ')} title={t('項目の大きさ')} onChange={(e) => onChange(e.target.value as TierCellSize)}>
      {SIZES.map((s) => (
        <option key={s.value} value={s.value}>
          {s.label}
        </option>
      ))}
    </select>
  );

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={t('ティア表')}>
      <div
        className={`modal__panel modal__panel--scroll modal__panel--tier tier--${size} ${fileOver ? 'tier--fileOver' : ''}`}
        onDragOver={(e) => {
          if (!board || !isFileDrag(e)) return;
          e.preventDefault();
          setFileOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFileOver(false);
        }}
        onDrop={(e) => {
          setFileOver(false);
          if (!board || !isFileDrag(e)) return;
          e.preventDefault();
          addFiles(e.dataTransfer.files);
        }}
      >
        <div className="modal__head">
          <h3>{t('ティア表')}</h3>
          <button className="detail__close" onClick={onClose} aria-label={t('閉じる')}>
            ×
          </button>
        </div>

        <div className="tier__bar">
          {lists && lists.length > 0 && (
            <select className="select" value={board?.id ?? ''} aria-label={t('開くティア表')} disabled={busy} onChange={(e) => void open(Number(e.target.value)).catch(fail)}>
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          )}
          <button className="btn btn--ghost" disabled={busy || !lists} onClick={() => void create()}>
            {t('＋ 新しい表')}
          </button>
          {board && (
            <>
              <input
                className="input input--sm tier__name"
                value={name}
                aria-label={t('ティア表の名前')}
                onChange={(e) => setName(e.target.value)}
                onBlur={rename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
              <button className="btn btn--ghost" disabled={busy} title={t('段も並びもそのまま写した表を作ります')} onClick={() => void duplicate()}>
                {t('複製')}
              </button>
              <button className="btn btn--ghost" disabled={busy || ranked === 0} title={t('すべての項目を未分類に戻します')} onClick={reset}>
                {t('並びをリセット')}
              </button>
              <button className="btn btn--ghost" disabled={busy} onClick={remove}>
                {t('表を削除')}
              </button>
              {sizeSelect(size, setSize)}
              <ShareMenu
                align="left"
                className="btn btn--primary"
                source={shareSource}
                disabled={busy || board.items.length === 0 || (!exportOptions.unranked && ranked === 0)}
                disabledTitle={board.items.length === 0 ? t('項目がありません') : t('段に置いた項目がありません')}
                extra={[
                  {
                    label: exporting ? t('画像の設定を閉じる') : t('画像の設定…'),
                    hint: t('画質・項目の大きさ・名前や未分類を入れるか'),
                    onSelect: () => setExporting((v) => !v)
                  }
                ]}
                onResult={onShareResult}
              />
            </>
          )}
        </div>

        {board && exporting && (
          <div className="tier__export" role="group" aria-label={t('画像の設定')}>
            <label className="tier__field" title={t('JPEG・WebP で保存するときの画質')}>
              {t('画質（JPEG・WebP）')}
              <input
                type="range"
                min={50}
                max={100}
                value={Math.round(exportOptions.quality * 100)}
                onChange={(e) => setOption('quality', Number(e.target.value) / 100)}
              />
              <span className="tier__quality">{Math.round(exportOptions.quality * 100)}</span>
            </label>
            <label className="tier__field">
              {t('項目の大きさ')}
              {sizeSelect(exportOptions.size, (v) => setOption('size', v), 'select select--xs')}
            </label>
            <label className="toolbar__regex">
              <input type="checkbox" checked={exportOptions.title} onChange={(e) => setOption('title', e.target.checked)} />
              {t('表の名前を入れる')}
            </label>
            <label className="toolbar__regex">
              <input type="checkbox" checked={exportOptions.names} onChange={(e) => setOption('names', e.target.checked)} />
              {t('画像の下に名前を入れる')}
            </label>
            <label className="toolbar__regex">
              <input type="checkbox" checked={exportOptions.unranked} onChange={(e) => setOption('unranked', e.target.checked)} />
              {t('未分類も入れる')}
            </label>
            <button className="btn btn--xs btn--ghost" onClick={() => setExporting(false)}>
              {t('閉じる')}
            </button>
          </div>
        )}

        {board && (
          <div className="tier__bar">
            <span className="muted">{t('足す')}</span>
            <button
              className={`btn btn--xs ${finderOpen ? 'btn--primary' : ''}`}
              aria-expanded={finderOpen}
              title={t('一覧に戻らずに、ここで条件を変えながら作品を探して足します')}
              onClick={() => setFinderOpen((v) => !v)}
            >
              🔍 {t('作品を探す')}
            </button>
            <button className="btn btn--xs" disabled={busy || shownTotal === 0} onClick={() => void add(async (id) => window.api.tiers.add(id, await getShownIds()))}>
              {t('一覧に表示中の {0} 件', { 0: shownTotal.toLocaleString() })}
            </button>
            {checkedIds.length > 0 && (
              <button className="btn btn--xs" disabled={busy} onClick={() => void add((id) => window.api.tiers.add(id, checkedIds))}>
                {t('一覧で選んでいる {0} 件', { 0: checkedIds.length.toLocaleString() })}
              </button>
            )}
            {playlists.length > 0 && (
              <select
                className="select select--xs"
                value=""
                disabled={busy}
                aria-label={t('プレイリストから足す')}
                onChange={(e) => {
                  const playlistId = Number(e.target.value);
                  if (playlistId)
                    void add(async (id) => window.api.tiers.add(id, await window.api.library.queryIds({ playlistId, sortKey: 'playlist', sortDir: 'asc' })));
                }}
              >
                <option value="">{t('プレイリストから足す')}</option>
                {playlists.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
            <button className="btn btn--xs" disabled={busy} title={t('PNG・JPEG・WebP・GIF を足します。表にファイルをドロップしても足せます')} onClick={() => fileInput.current?.click()}>
              {t('画像ファイル…')}
            </button>
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files?.length) addFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <input
              className="input input--sm tier__text"
              value={text}
              maxLength={MAX_TIER_TEXT}
              placeholder={t('文字だけの項目')}
              aria-label={t('文字だけの項目')}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addText();
              }}
            />
            <button className="btn btn--xs" disabled={busy || !text.trim()} onClick={addText}>
              {t('文字を足す')}
            </button>
          </div>
        )}

        {error && <div className="banner banner--error" role="alert">{error}</div>}
        {message && <p className="muted tier__message" role="status">{message}</p>}

        {picked && board && (
          <div className="tier__picked">
            <span className="tier__pickedTitle">{picked.title}</span>
            {board.tiers.map((r) => (
              <button key={r.id} className="btn btn--xs" disabled={picked.tier === r.id} onClick={() => { move(picked.id, r.id); setSelected(null); }}>
                → {r.label || '—'}
              </button>
            ))}
            <button className="btn btn--xs" disabled={picked.tier === null} onClick={() => { move(picked.id, null); setSelected(null); }}>
              → {t('未分類')}
            </button>
            <button className="btn btn--xs btn--ghost" onClick={() => takeOut(picked.id)}>
              {t('表から外す')}
            </button>
          </div>
        )}

        <div className="tier__body">
        <div className="modal__scroll">
          {!lists && !error && <p className="muted">{t('読み込み中…')}</p>}
          {lists && !board && <p className="muted">{t('ティア表はまだありません。「＋ 新しい表」で作れます。')}</p>}
          {board && (
            <>
              {board.tiers.map((row, index) => (
                <div key={row.id} className="tier__row">
                  <div className="tier__label" style={{ background: row.color }}>
                    <input
                      className="tier__labelInput"
                      value={row.label}
                      maxLength={MAX_TIER_LABEL}
                      aria-label={t('段の名前')}
                      onChange={(e) => editTier(row.id, { label: e.target.value })}
                    />
                  </div>
                  {zone(row.id, row.label)}
                  <div className="tier__tools">
                    <input type="color" value={row.color} aria-label={t('段の色')} title={t('段の色')} onChange={(e) => editTier(row.id, { color: e.target.value })} />
                    <button className="link" disabled={index === 0} aria-label={t('段を上へ')} title={t('段を上へ')} onClick={() => shiftTier(index, -1)}>
                      ↑
                    </button>
                    <button className="link" disabled={index === board.tiers.length - 1} aria-label={t('段を下へ')} title={t('段を下へ')} onClick={() => shiftTier(index, 1)}>
                      ↓
                    </button>
                    <div className="tier__menuWrap">
                      <button
                        className="link"
                        aria-label={t('段の操作')}
                        title={t('段の操作')}
                        aria-haspopup="menu"
                        aria-expanded={rowMenu === row.id}
                        onClick={() => setRowMenu((v) => (v === row.id ? null : row.id))}
                      >
                        ⋯
                      </button>
                      {rowMenu === row.id && (
                        <div className="menu tier__menu" role="menu">
                          {[
                            { label: t('上に段を追加'), disabled: board.tiers.length >= MAX_TIERS, run: () => insertTier(index) },
                            { label: t('下に段を追加'), disabled: board.tiers.length >= MAX_TIERS, run: () => insertTier(index + 1) },
                            {
                              label: t('段を空にする（未分類へ戻す）'),
                              disabled: !board.items.some((i) => i.tier === row.id),
                              run: () => change((b) => ({ items: clearTier(b.items, row.id) }))
                            },
                            { label: t('段を削除（項目は未分類へ戻ります）'), disabled: false, run: () => change((b) => removeTier(b, row.id)) }
                          ].map((m) => (
                            <button
                              key={m.label}
                              className="menu__item"
                              role="menuitem"
                              disabled={m.disabled}
                              onClick={() => {
                                setRowMenu(null);
                                m.run();
                              }}
                            >
                              {m.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
              <button className="link tier__addRow" disabled={board.tiers.length >= MAX_TIERS} onClick={() => insertTier(board.tiers.length)}>
                {t('＋ 段を追加')}
              </button>
              <h4 className="tier__poolHead">{t('未分類（{0} 件）', { 0: unranked.toLocaleString() })}</h4>
              <p className="muted tier__hint">
                {t('項目は段へドラッグします。押して選んでから、行き先のボタンか段の空いた所を押しても移せます。画像ファイルは表にドロップすると足せます。')}
              </p>
              <div className="tier__pool">{zone(null, t('未分類'))}</div>
            </>
          )}
        </div>
        {board && finderOpen && (
          <TierFinder
            placement={placement}
            busy={busy}
            onAdd={(refs) => void add((id) => window.api.tiers.add(id, refs))}
            onDrag={(ref) => (draggedWork.current = ref)}
            onDropBack={() => {
              if (dragged.current === null) return false;
              move(dragged.current, null);
              dragged.current = null;
              return true;
            }}
            onClose={() => setFinderOpen(false)}
          />
        )}
        </div>
      </div>
    </div>
  );
}
