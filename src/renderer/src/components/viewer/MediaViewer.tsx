import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ContentEntry, Product } from '@shared/types';
import { dirName, extOf, PLAYABLE_VIDEO } from '@shared/contentRules';
import PdfView from './PdfView';
import ViewerPrefsFields from './ViewerPrefsFields';
import ThumbImage from './ThumbImage';
import { IMAGE_FITS, SHARPEN_LEVELS, useViewerPrefs, type ImageFit, type ViewerPrefs } from '../../lib/viewerPrefs';
import { ImagePrefetcher, prefetchOrder } from '../../lib/imagePrefetch';
import { t } from '@shared/i18n';
import { activeCueText, formatBytes } from '../../lib/format';
import { matchesMedia, useSubtitleCues } from '../../lib/useSubtitles';
import { IN_POPUP } from '../../lib/popup';
import { useUsageTimer, useViewingTimer } from '../../lib/usageTimer';

/** 同じ内容を別ウィンドウで開き、ここ（本体の中のビューア）は閉じる */
function popout(kind: 'images' | 'pdf' | 'video', product: Product, entryUrl: string | undefined, onClose: () => void): void {
  void window.api.viewer
    .popup({ kind, productId: product.id, entryUrl: entryUrl ?? null, title: product.title })
    .then(() => onClose());
}

export type ViewerMode = 'images' | 'pdf' | 'video';

interface Props {
  product: Product;
  mode: ViewerMode;
  entries: ContentEntry[];
  startIndex?: number;
  /** 動画に重ねる字幕の候補（作品の中の字幕ファイル） */
  subtitles?: ContentEntry[];
  onClose: () => void;
}

/**
 * 内蔵の簡易ビューア（DESIGN-download.md §6-4）。
 * 漫画・CG集をじっくり読むのは NeeView に任せ、ここは「とりあえず中を確認する」ための
 * ページ送り・見開き・綴じ方向・サムネイル一覧まで。
 */
export default function MediaViewer({ product, mode, entries, startIndex = 0, subtitles, onClose }: Props): JSX.Element {
  if (mode === 'pdf') return <PdfViewer product={product} entries={entries} startIndex={startIndex} onClose={onClose} />;
  if (mode === 'video') return <VideoViewer product={product} entries={entries} startIndex={startIndex} subtitles={subtitles} onClose={onClose} />;
  return <ImageViewer product={product} entries={entries} startIndex={startIndex} onClose={onClose} />;
}

function Shell({
  title,
  children,
  toolbar,
  onClose,
  onPopout
}: {
  title: string;
  children: React.ReactNode;
  toolbar?: React.ReactNode;
  onClose: () => void;
  /** 別ウィンドウで開く（ポップアップの中では出さない） */
  onPopout?: () => void;
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  // 開いたらビューアにフォーカスを移す。詳細パネルの「画像を見る」ボタンにフォーカスが残っていると、
  // Space でそのボタンがもう一度押されてしまい、矢印キーもそちらに取られる
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div className="viewer" role="dialog" aria-modal="true" tabIndex={-1} ref={ref}>
      <header className="viewer__head">
        <div className="viewer__title" title={title}>
          {title}
        </div>
        <div className="viewer__tools">{toolbar}</div>
        {onPopout && !IN_POPUP && (
          <button className="btn btn--xs btn--ghost viewer__popout" onClick={onPopout} title={t('別ウィンドウで開く')} aria-label={t('別ウィンドウで開く')}>
            ⧉
          </button>
        )}
        <button className="detail__close viewer__close" onClick={onClose} aria-label={t('閉じる')}>
          ×
        </button>
      </header>
      {children}
    </div>
  );
}

// ── 画像 ─────────────────────────────────────────────────

/** ページをめくるキー（押し続けたときに間隔を空ける対象） */
const PAGE_KEYS = new Set(['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', ' ', 'PageDown', 'PageUp', 'Enter', 'Backspace']);

/** 表示の合わせ方。original: 原寸（画像の1ピクセルを画面の1ピクセルに） */
/** 合わせ方（種類と並びは viewerPrefs の IMAGE_FITS） */
type Fit = ImageFit;
/** F キーで次の合わせ方へ（最後の次は最初） */
const nextFit = (f: Fit): Fit => IMAGE_FITS[(IMAGE_FITS.findIndex((x) => x.value === f) + 1) % IMAGE_FITS.length].value;
const ZOOM_MIN = 0.1;
const ZOOM_MAX = 8;
const ZOOM_STEP = 1.25;

/** シャープ化のフィルタ（SVG）。表示する大きさにしてから効くので、縮小表示でぼやけた細い線に効く */
function SharpenFilters(): JSX.Element {
  return (
    <svg className="sharpenDefs" width="0" height="0" aria-hidden="true">
      <defs>
        {SHARPEN_LEVELS.map((k, level) =>
          level === 0 ? null : (
            <filter key={level} id={`viewer-sharpen-${level}`} colorInterpolationFilters="sRGB">
              <feConvolveMatrix
                order="3"
                kernelMatrix={`0 ${-k} 0 ${-k} ${1 + 4 * k} ${-k} 0 ${-k} 0`}
                preserveAlpha="true"
                edgeMode="duplicate"
              />
            </filter>
          )
        )}
      </defs>
    </svg>
  );
}

function ImageViewer({ product, entries, startIndex, onClose }: Omit<Props, 'mode'>): JSX.Element {
  // 見ている時間（窓が見えていて、しばらく操作がある間）
  useViewingTimer(product.id);
  // フォルダ（差分・サイズ違いなど）で分ける
  const folders = useMemo(() => {
    const map = new Map<string, ContentEntry[]>();
    for (const e of entries) {
      const key = `${e.container}\u0000${dirName(e.relPath)}`;
      map.set(key, [...(map.get(key) ?? []), e]);
    }
    return [...map.entries()].map(([key, list]) => ({ key, label: key.split('\u0000')[1] || t('（ルート）'), list }));
  }, [entries]);

  const startFolder = Math.max(0, folders.findIndex((f) => f.list.includes(entries[startIndex ?? 0])));
  const [folderIdx, setFolderIdx] = useState(startFolder);
  const list = folders[folderIdx]?.list ?? [];
  const [page, setPage] = useState(() => Math.max(0, list.indexOf(entries[startIndex ?? 0])));
  const [spread, setSpread] = useState(() => localStorage.getItem('viewer.spread') === '1');
  // 漫画は右綴じが既定
  const [rtl, setRtl] = useState(() => {
    const saved = localStorage.getItem(`viewer.rtl.${product.workType ?? 'other'}`);
    return saved === null ? product.workType === 'manga' : saved === '1';
  });
  const [thumbs, setThumbs] = useState(false);
  /** 合わせ方に対する倍率（1 = そのまま） */
  const [zoom, setZoom] = useState(1);
  const zoomBy = (factor: number): void => setZoom((z) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * factor * 100) / 100)));
  /** いま出ている画像の原寸と、画面に出ている大きさの比（「全体」でも実際の倍率が分かるように） */
  const [measured, setMeasured] = useState<{ w: number; h: number; scale: number } | null>(null);
  const [prefs] = useViewerPrefs();
  // 開いたときは設定の合わせ方。開いているあいだに設定（⚙）で変えたら、それに切り替える
  const [fit, setFit] = useState<Fit>(prefs.imageFit);
  useEffect(() => setFit(prefs.imageFit), [prefs.imageFit]);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const prefsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!prefsOpen) return;
    const onDown = (e: MouseEvent): void => {
      if (prefsRef.current && !prefsRef.current.contains(e.target as Node)) setPrefsOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [prefsOpen]);

  useEffect(() => localStorage.setItem('viewer.spread', spread ? '1' : '0'), [spread]);
  useEffect(() => localStorage.setItem(`viewer.rtl.${product.workType ?? 'other'}`, rtl ? '1' : '0'), [rtl, product.workType]);

  // 続きから。開いたときに一度だけ、最後に見ていたフォルダとページに戻す。
  // 以前はフォルダを切り替えるたびにここが走り、別のフォルダの同じ番号のページから始まっていた（A で 30 ページまで進めて
  // B に切り替えると、B も 30 ページ目から）。位置はフォルダごとに意味が違うので、どのフォルダの位置かも一緒に覚える
  const moved = useRef(false);
  useEffect(() => {
    if ((startIndex ?? 0) > 0) return;
    void window.api.content.getState(product.id).then((s) => {
      if (moved.current || !s?.imageIndex) return; // 読み込むまでに自分でめくった・フォルダを変えたなら、そちらを優先する
      // 覚えていたフォルダが今も同じ名前であれば、そのフォルダに戻る。フォルダを覚えていない古い記録は、開いたフォルダの位置とみなす
      const target = s.imageFolder === undefined ? folderIdx : folders.findIndex((f) => f.key === s.imageFolder);
      const pages = folders[target]?.list.length ?? 0;
      if (target < 0 || s.imageIndex >= pages) return;
      setFolderIdx(target);
      setPage(s.imageIndex);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product.id]);

  useEffect(() => {
    const folder = folders[folderIdx]?.key;
    const tItem = setTimeout(() => void window.api.content.setState(product.id, { imageIndex: page, imageFolder: folder, updatedAt: Date.now() }), 800);
    return () => clearTimeout(tItem);
  }, [page, folderIdx, folders, product.id]);

  const step = spread ? 2 : 1;
  /** 最後にページをめくった時刻。回し続け・押し続けのときに、設定の間隔より速くめくらない */
  const turnedAt = useRef(0);
  const go = (delta: number): void => {
    turnedAt.current = Date.now();
    moved.current = true;
    if (prefs.autoNextFolder) {
      // 端からさらにめくったら、隣のフォルダへ続ける
      if (delta > 0 && page + delta >= list.length && folderIdx + 1 < folders.length) {
        setFolderIdx(folderIdx + 1);
        setPage(0);
        return;
      }
      if (delta < 0 && page === 0 && folderIdx > 0) {
        // 見開きでは、前から順にめくったときと同じ組み合わせになるページへ
        setFolderIdx(folderIdx - 1);
        setPage(Math.floor((folders[folderIdx - 1].list.length - 1) / step) * step);
        return;
      }
    }
    setPage((p) => Math.max(0, Math.min(list.length - 1, p + delta)));
  };
  /** 決まったページへ（Home・End・サムネイル） */
  const jump = (p: number): void => {
    moved.current = true;
    setPage(p);
  };
  const forward = (): void => go(step);
  const back = (): void => go(-step);
  const tooSoon = (): boolean => Date.now() - turnedAt.current < prefs.pageInterval;

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.target instanceof HTMLElement && e.target.closest('input,select,textarea')) return;
      if (prefsOpen) {
        if (e.key === 'Escape') {
          setPrefsOpen(false);
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (thumbs && e.key !== 'Escape' && e.key.toLowerCase() !== 't') return;
      // 押し続けているときは、設定の間隔より速くめくらない
      if (e.repeat && PAGE_KEYS.has(e.key) && tooSoon()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      let handled = true;
      if (e.key === 'Escape') {
        if (thumbs) setThumbs(false);
        else onClose();
      } else if (e.key === 'ArrowRight') (rtl ? back : forward)();
      else if (e.key === 'ArrowLeft') (rtl ? forward : back)();
      else if (e.key === 'ArrowDown' || e.key === ' ' || e.key === 'PageDown' || e.key === 'Enter') {
        // 縦にはみ出しているとき（幅合わせ・拡大）は、下キーはまずスクロールに使う
        if (e.key === 'ArrowDown' && !atEdge(1)) handled = false;
        else forward();
      } else if (e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Backspace') {
        if (e.key === 'ArrowUp' && !atEdge(-1)) handled = false;
        else back();
      } else if (e.key === '+' || e.key === '=' || e.key === ';') zoomBy(ZOOM_STEP);
      else if (e.key === '-') zoomBy(1 / ZOOM_STEP);
      else if (e.key === '0') setZoom(1);
      else if (e.key.toLowerCase() === 'f') setFit(nextFit);
      else if (e.key === 'Home') jump(0);
      else if (e.key === 'End') jump(list.length - 1);
      else if (e.key.toLowerCase() === 't') setThumbs((v) => !v);
      else if (e.key.toLowerCase() === 's') setSpread((v) => !v);
      else handled = false;
      if (handled) {
        // 後ろにある一覧や詳細パネルのスクロール・ボタンに渡さない
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  // ホイールでページ送り（下＝次へ）。トラックパッドの細かいイベントで何ページも飛ばないよう間引く
  const stageRef = useRef<HTMLDivElement>(null);
  const wheelAt = useRef(0);
  const wheelSum = useRef(0);
  /** 縦にスクロールできるとき、端まで来ているか（dir: 1=下, -1=上）。スクロールできなければ端とみなす */
  const atEdge = (dir: 1 | -1): boolean => {
    const el = stageRef.current;
    if (!el || el.scrollHeight <= el.clientHeight + 2) return true;
    return dir > 0 ? el.scrollTop + el.clientHeight >= el.scrollHeight - 2 : el.scrollTop <= 2;
  };

  // 拡大・原寸で大きさを決めるのに、表示できる広さを見ておく
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStageSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [thumbs]);

  // Ctrl+ホイールで拡大・縮小。React のホイールは受け身（preventDefault できない）なので、自前で付ける
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onCtrlWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP);
    };
    el.addEventListener('wheel', onCtrlWheel, { passive: false });
    return () => el.removeEventListener('wheel', onCtrlWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thumbs]);

  // 拡大して はみ出しているときは、ドラッグで動かす（動かしたときはクリックのページ送りをしない）
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);

  const onWheel = (e: React.WheelEvent): void => {
    if (e.ctrlKey) return;
    const dir = e.deltaY > 0 ? 1 : -1;
    const scrolling = !!stageRef.current && stageRef.current.scrollHeight > stageRef.current.clientHeight + 2;
    if (scrolling && !atEdge(dir)) return; // まずは縦にスクロールさせる
    const now = Date.now();
    if (now - wheelAt.current > Math.max(400, prefs.pageInterval + 200)) wheelSum.current = 0;
    wheelAt.current = now;
    wheelSum.current += e.deltaY;
    if (Math.abs(wheelSum.current) < 60 || tooSoon()) return;
    wheelSum.current = 0;
    // 反転は、ページ単位でめくっているときだけ。縦にスクロールしているときは、スクロールの向きに従う
    const pageDir = !scrolling && prefs.wheelInvert ? -dir : dir;
    if (pageDir > 0) forward();
    else back();
  };

  // 前後のページを先読みしておく（進んでいる向きを先に）。閉じたら手放す
  const prefetcher = useMemo(() => new ImagePrefetcher(), []);
  useEffect(() => () => prefetcher.clear(), [prefetcher]);
  // 次のフォルダへ続けてめくる設定なら、フォルダの境目をまたいで先読みする
  const flow = useMemo(() => (prefs.autoNextFolder ? folders.flatMap((f) => f.list) : list), [prefs.autoNextFolder, folders, list]);
  const flowPage = prefs.autoNextFolder ? folders.slice(0, folderIdx).reduce((n, f) => n + f.list.length, 0) + page : page;
  const lastPage = useRef(flowPage);
  const direction = useRef<1 | -1>(1);
  useEffect(() => {
    if (flowPage !== lastPage.current) direction.current = flowPage < lastPage.current ? -1 : 1;
    lastPage.current = flowPage;
    prefetcher.want(prefetchOrder(flowPage, step, flow.length, direction.current, (i) => flow[i].size).map((i) => flow[i].url));
  }, [flowPage, flow, step, prefetcher]);

  /** 大きさを自前で決める表示か（原寸・全体（拡大）・高さ合わせ・拡大縮小）。全体・幅合わせの等倍は CSS に任せる */
  const sized = fit === 'original' || fit === 'fill' || fit === 'height' || zoom !== 1;
  /** めくった先のページ（これから出すもの） */
  const target = spread ? list.slice(page, page + 2) : list.slice(page, page + 1);
  const targetKey = target.map((e) => e.url).join('\n');
  // 画面に出しているページ。めくった先の画像は裏で読み、読み終わって（デコードまで済んで）から差し替える。
  // すぐに差し替えると、読み込むまで画像の無いコマや、読みかけで上の方だけ描かれたコマが挟まり、めくるたびに画面がちらつく。
  // 時間がかかるときは前のページを出したまま、その上に「読み込み中…」を出す（StageImage）
  const [shown, setShown] = useState(target);
  const shownKey = shown.map((e) => e.url).join('\n');
  /** 読み終わった（または諦めて失敗を出す）画像の URL */
  const [ready, setReady] = useState<ReadonlySet<string>>(() => new Set());
  const markReady = useCallback((url: string, isReady: boolean): void => {
    setReady((prev) => {
      if (prev.has(url) === isReady) return prev;
      const next = new Set(prev);
      if (isReady) next.add(url);
      else next.delete(url);
      return next;
    });
  }, []);
  useEffect(() => {
    if (targetKey !== shownKey && target.every((e) => ready.has(e.url))) setShown(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, shownKey, ready]);
  /** めくった先のうち、まだ出していない（裏で読んでいる）もの */
  const waiting = target.filter((e) => !shown.some((s) => s.url === e.url));
  // 出すページを変えたら、前の画像の値を残さない（読み込むまでは大きさを出さない）
  useEffect(() => setMeasured(null), [shownKey]);
  // 出すページを変えたら先頭から見せる（右綴じは右端から）
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    el.scrollTop = 0;
    el.scrollLeft = rtl ? el.scrollWidth : 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey]);
  const ordered = rtl ? [...shown].reverse() : shown;
  const current = shown[0] ?? null;
  // 画素の粗さで割り引いた分を戻して、原寸＝100% になるようにする
  const dpr = window.devicePixelRatio || 1;
  const shownPercent = measured ? Math.round(measured.scale * dpr * 100) : Math.round(zoom * 100);

  const toolbar = (
    <>
      {folders.length > 1 && (
        <select
          className="select select--xs"
          value={folderIdx}
          onChange={(e) => {
            // 別のフォルダは、そのフォルダのはじめから
            moved.current = true;
            setFolderIdx(Number(e.target.value));
            setPage(0);
            // 選んだらフォーカスを外す（残ると、← → などのキーがページ送りに効かない）
            e.currentTarget.blur();
          }}
        >
          {folders.map((f, i) => (
            <option key={f.key} value={i}>
              {t('{label}（{length}）', { label: f.label, length: f.list.length })}
            </option>
          ))}
        </select>
      )}
      <span className="muted">
        {list.length ? `${page + 1}${shown.length > 1 ? `-${page + shown.length}` : ''} / ${list.length}` : '0'}
      </span>
      {/* 画像の情報。画の上には出さず、バーの中に小さく置く */}
      {(measured || current?.size) && (
        <span className="muted viewerMeta" title={current?.relPath}>
          {measured ? `${measured.w}×${measured.h}` : ''}
          {measured && current?.size ? ' ・ ' : ''}
          {current?.size ? formatBytes(current.size) : ''}
        </span>
      )}
      <button className={`btn btn--xs ${spread ? 'btn--on' : ''}`} onClick={() => setSpread((v) => !v)} title={t('見開き (S)')}>
        {t('見開き')}
      </button>
      <button className={`btn btn--xs ${rtl ? 'btn--on' : ''}`} onClick={() => setRtl((v) => !v)} title={t('綴じ方向')}>
        {rtl ? t('右綴じ') : t('左綴じ')}
      </button>
      <select
        className="select select--xs"
        value={fit}
        onChange={(e) => {
          setFit(e.target.value as Fit);
          // 選んだらフォーカスを外す（残ると、← → などのキーがページ送りに効かない）
          e.currentTarget.blur();
        }}
        title={t('合わせ方 (F)')}
        aria-label={t('合わせ方')}
      >
        {IMAGE_FITS.map((f) => (
          <option key={f.value} value={f.value}>
            {f.label}
          </option>
        ))}
      </select>
      <span className="zoomCtl">
        <button className="btn btn--xs" onClick={() => zoomBy(1 / ZOOM_STEP)} title={t('縮小 (-)')} aria-label={t('縮小')}>
          −
        </button>
        <button
          className="btn btn--xs zoomCtl__value"
          onClick={() => setZoom(1)}
          title={t('原寸に対する倍率。押すと合わせ方どおりに戻します (0)。Ctrl+ホイールでも拡大・縮小できます')}
        >
          {shownPercent}%
        </button>
        <button className="btn btn--xs" onClick={() => zoomBy(ZOOM_STEP)} title={t('拡大 (+)')} aria-label={t('拡大')}>
          ＋
        </button>
      </span>
      <button className={`btn btn--xs ${thumbs ? 'btn--on' : ''}`} onClick={() => setThumbs((v) => !v)} title={t('一覧 (T)')}>
        {t('一覧')}
      </button>
      <div className="popoverWrap" ref={prefsRef}>
        <button
          className={`btn btn--xs ${prefsOpen ? 'btn--on' : ''}`}
          onClick={() => setPrefsOpen((v) => !v)}
          title={t('表示とページ送りの設定')}
          aria-expanded={prefsOpen}
        >
          ⚙
        </button>
        {prefsOpen && (
          <div className="menu viewerPrefs settings">
            <ViewerPrefsFields />
          </div>
        )}
      </div>
    </>
  );

  return (
    <Shell
      title={t('{title} ・ {1}', { title: product.title, 1: list[page]?.name ?? '' })}
      toolbar={toolbar}
      onClose={onClose}
      onPopout={() => popout('images', product, list[page]?.url, onClose)}
    >
      {thumbs ? (
        <div className="thumbs">
          {list.map((e, i) => (
            <button
              key={e.url}
              className={`thumb ${i === page ? 'thumb--current' : ''}`}
              onClick={() => {
                jump(i);
                setThumbs(false);
              }}
              title={e.relPath}
            >
              <ThumbImage entry={e} />
              <span>{i + 1}</span>
            </button>
          ))}
        </div>
      ) : (
        <div
          ref={stageRef}
          className={`stage stage--${sized ? 'sized' : fit}`}
          onWheel={onWheel}
          onPointerDown={(ev) => {
            const el = stageRef.current;
            if (!el || ev.button !== 0) return;
            drag.current = { x: ev.clientX, y: ev.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false };
          }}
          onPointerMove={(ev) => {
            const d = drag.current;
            const el = stageRef.current;
            if (!d || !el || (ev.buttons & 1) === 0) return;
            const dx = ev.clientX - d.x;
            const dy = ev.clientY - d.y;
            if (!d.moved && Math.abs(dx) + Math.abs(dy) < 6) return;
            if (el.scrollWidth <= el.clientWidth + 2 && el.scrollHeight <= el.clientHeight + 2) return;
            d.moved = true;
            el.scrollLeft = d.left - dx;
            el.scrollTop = d.top - dy;
          }}
          onClick={(ev) => {
            const moved = drag.current?.moved;
            drag.current = null;
            if (moved) return;
            // 画面の左右をクリックしてページ送り（綴じ方向に合わせる）
            const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
            const left = ev.clientX - rect.left < rect.width / 2;
            if (left === rtl) forward();
            else back();
          }}
        >
          <SharpenFilters />
          {/* 出しているページのあとに、裏で読んでいるページを並べる（同じ key のまま移るので、差し替えで読み直さない） */}
          {[...ordered.map((e, i) => ({ e, edge: { first: i === 0, last: i === ordered.length - 1 }, behind: false })), ...waiting.map((e) => ({ e, edge: null, behind: true }))].map(
            ({ e, edge, behind }) => (
              <StageImage
                key={e.url}
                url={e.url}
                name={e.name}
                half={spread}
                sizing={{ fit, zoom, w: stageSize.w, h: stageSize.h, sized }}
                prefs={prefs}
                behind={behind}
                first={edge?.first ?? false}
                last={edge?.last ?? false}
                onReady={markReady}
                onMeasure={e.url === current?.url ? setMeasured : undefined}
              />
            )
          )}
          {list.length === 0 && <p className="muted">{t('画像がありません。')}</p>}
        </div>
      )}
    </Shell>
  );
}

/**
 * 読み直しの間隔。はじめは短く、だんだん広げる（ミリ秒）。最後の値のあとは同じ間隔で続ける
 */
const RETRY_DELAYS = [400, 800, 1200, 3000, 5000, 10_000, 15_000];
/** このページを出してから、これだけ読めなければ諦めて「読み込めませんでした」にする */
const RETRY_GIVE_UP_MS = 2 * 60_000;
/** 返事が無いまま、これだけ待ったら読み直す（画像を返す側は、検査中の zip を最大 45 秒ほど待つ） */
const STALL_MS = 75_000;

/**
 * 1ページぶんの画像。読み込みに失敗したら、間隔を広げながら読み直す。
 * アーカイブを初めて開くときは Windows の検査が終わるまで読めないことがあり、大きな zip では 30 秒以上続く。
 * 以前は 3 回（数秒）で諦めたため、検査が終わってもそのページは「読み込めませんでした」のままだった。
 * このページを出しているあいだは 2 分まで読み直し続け、それでも読めなければ失敗を出す（「もう一度読み込む」で数え直す）。
 */
function StageImage({
  url,
  name,
  half,
  sizing,
  prefs,
  behind,
  first,
  last,
  onReady,
  onMeasure
}: {
  url: string;
  name: string;
  half: boolean;
  /** 合わせ方・倍率と表示できる広さ。sized: 大きさを自前で決める（原寸・拡大縮小） */
  sizing: { fit: Fit; zoom: number; w: number; h: number; sized: boolean };
  prefs: ViewerPrefs;
  /** めくった先のページとして裏で読んでいる（まだ出さない。並びにも入れない） */
  behind: boolean;
  /** 並びの端か（拡大して はみ出したとき、端の余白で中央に寄せる） */
  first: boolean;
  last: boolean;
  /** 出してよくなった（読み終わった・諦めて失敗を出す）かを親に伝える */
  onReady: (url: string, ready: boolean) => void;
  /** 原寸と、いま出ている大きさの比を親に伝える（ツールバーの倍率・情報の表示用） */
  onMeasure?: (info: { w: number; h: number; scale: number } | null) => void;
}): JSX.Element {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<'loading' | 'slow' | 'ok' | 'error'>('loading');
  /** 読み直しを数え始めた時刻（「もう一度読み込む」で数え直す） */
  const since = useRef(Date.now());
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (retryTimer.current) clearTimeout(retryTimer.current);
  }, []);
  const isReady = state === 'ok' || state === 'error';
  useEffect(() => {
    onReady(url, isReady);
  }, [onReady, url, isReady]);
  // 外したら「読み終わった」を取り消す（また出すときは読み込みから数える）
  useEffect(() => () => onReady(url, false), [onReady, url]);
  /** 次の読み直しを予約する。諦める時間を過ぎていれば失敗にする */
  const scheduleRetry = (): void => {
    if (retryTimer.current) return;
    if (Date.now() - since.current >= RETRY_GIVE_UP_MS) {
      setState('error');
      return;
    }
    retryTimer.current = setTimeout(() => {
      retryTimer.current = null;
      setAttempt((a) => a + 1);
      setState((s) => (s === 'ok' ? s : 'loading'));
    }, RETRY_DELAYS[Math.min(attempt, RETRY_DELAYS.length - 1)]);
  };
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const style: React.CSSProperties = {
    filter: prefs.sharpen > 0 ? `url(#viewer-sharpen-${prefs.sharpen})` : undefined
  };
  let scale: number | null = null;
  if (natural && sizing.w > 0 && sizing.h > 0) {
    const dpr = window.devicePixelRatio || 1;
    const boxW = half ? sizing.w / 2 : sizing.w;
    const fitScale = Math.min(boxW / natural.w, sizing.h / natural.h);
    const base =
      sizing.fit === 'contain'
        ? // 等倍の「全体」は小さい画像を引き伸ばさない（CSS の max-width と同じ）
          sizing.sized
          ? fitScale
          : Math.min(1, fitScale)
        : sizing.fit === 'fill'
          ? fitScale
          : sizing.fit === 'width'
            ? boxW / natural.w
            : sizing.fit === 'height'
              ? sizing.h / natural.h
              : 1 / dpr;
    scale = base * (sizing.sized ? sizing.zoom : 1);
    if (sizing.sized) {
      // 切り捨てる（四捨五入で 1px はみ出すと、画面に収めたのにスクロールバーが出る）
      style.width = Math.max(1, Math.floor(natural.w * scale));
      style.height = Math.max(1, Math.floor(natural.h * scale));
    }
    // ドットの補間は拡大して表示しているときだけ（縮小に使うとギザギザになる）
    if (prefs.smoothing === 'pixelated' && scale * dpr > 1.01) style.imageRendering = 'pixelated';
  }
  // 出ている大きさが変わるたびに親へ知らせる（合わせ方・窓の大きさ・倍率のどれで変わっても）
  useEffect(() => {
    if (!onMeasure) return;
    onMeasure(natural && scale ? { w: natural.w, h: natural.h, scale } : null);
  }, [onMeasure, natural, scale]);
  useEffect(() => {
    if (state !== 'loading') return;
    const timer = setTimeout(() => setState((s) => (s === 'loading' ? 'slow' : s)), 1500);
    return () => clearTimeout(timer);
  }, [state, attempt]);
  // 返事が無いまま止まった読み込みは、読み直す（失敗の知らせが来ないので、待っているだけでは進まない）
  useEffect(() => {
    if (state !== 'loading' && state !== 'slow') return;
    const timer = setTimeout(scheduleRetry, STALL_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, state === 'ok' || state === 'error']);
  // 読み直しのたびに URL を変える（同じ URL だと、失敗した結果を使い回されることがある）
  const src = attempt === 0 ? url : `${url}${url.includes('?') ? '&' : '?'}retry=${attempt}`;
  return (
    <>
      <img
        className={[
          'stage__img',
          half && 'stage__img--half',
          state !== 'ok' && 'stage__img--pending',
          behind && 'stage__img--behind',
          first && 'stage__img--first',
          last && 'stage__img--last'
        ]
          .filter(Boolean)
          .join(' ')}
        src={src}
        alt={name}
        style={style}
        draggable={false}
        // 大きな画像は、ブラウザが絵を後回しにして「画像の無いコマ」を先に出すことがある。デコードを待ってから描かせる
        decoding="sync"
        onLoad={(ev) => {
          const img = ev.currentTarget;
          const size = { w: img.naturalWidth, h: img.naturalHeight };
          // デコードまで済ませてから出す（済む前に出すと、描けたところ＝上の方だけが見えるコマが挟まる）
          void img
            .decode()
            .catch(() => undefined)
            .then(() => {
              setNatural(size);
              setState('ok');
            });
        }}
        onError={() => {
          // 読み直しのあいだは「読み込み中…」のまま（失敗は、諦めるまで出さない）
          setState((s) => (s === 'loading' ? 'slow' : s));
          scheduleRetry();
        }}
      />
      {state === 'slow' && <span className="stage__status muted">{t('読み込み中…（初めて開くファイルは Windows の検査で時間がかかることがあります）')}</span>}
      {state === 'error' && (
        <span className="stage__status">
          {t('この画像を読み込めませんでした。')}
          <button
            className="btn btn--xs"
            onClick={(ev) => {
              ev.stopPropagation();
              since.current = Date.now();
              setAttempt((a) => a + 1);
              setState('loading');
            }}
          >
            {t('もう一度読み込む')}
          </button>
        </span>
      )}
    </>
  );
}

// ── PDF ──────────────────────────────────────────────────

function PdfViewer({ product, entries, startIndex, onClose }: Omit<Props, 'mode'>): JSX.Element {
  useViewingTimer(product.id);
  const [idx, setIdx] = useState(startIndex ?? 0);
  const entry = entries[idx];
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <Shell
      title={t('{title} ・ {1}', { title: product.title, 1: entry?.name ?? '' })}
      onClose={onClose}
      onPopout={() => popout('pdf', product, entry?.url, onClose)}
      toolbar={
        entries.length > 1 && (
          <select className="select select--xs" value={idx} onChange={(e) => setIdx(Number(e.target.value))}>
            {entries.map((e, i) => (
              <option key={e.url} value={i}>
                {e.relPath}
              </option>
            ))}
          </select>
        )
      }
    >
      <div className="viewer__scroll">{entry && <PdfView url={entry.url} inArchive={entry.inArchive} keyboard />}</div>
    </Shell>
  );
}

// ── 動画 ─────────────────────────────────────────────────

function VideoViewer({ product, entries, startIndex, subtitles = [], onClose }: Omit<Props, 'mode'>): JSX.Element {
  const [idx, setIdx] = useState(startIndex ?? 0);
  // 再生している時間（一時停止中は数えない）
  const [playing, setPlaying] = useState(false);
  useUsageTimer(product.id, 'watch', playing);
  const entry = entries[idx];
  const ref = useRef<HTMLVideoElement>(null);

  // ── 字幕。同じ名前の字幕があれば自動で重ね、ほかの字幕にも切り替えられる ──
  const matching = useMemo(
    () => (entry ? subtitles.filter((s) => matchesMedia(entry.name, s.name)) : []),
    [entry, subtitles]
  );
  /** 選んだ字幕（URL）。'' は字幕なし、null はまだ選んでいない（同じ名前のものを使う） */
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => setChosen(null), [entry?.url]);
  const subtitle = chosen === '' ? null : subtitles.find((s) => s.url === chosen) ?? matching[0] ?? null;
  const cues = useSubtitleCues(subtitle);
  const [time, setTime] = useState(0);
  // timeupdate は 1 秒に数回しか来ないので、再生中は描画のたびに位置を読む（字幕の出だしがずれないように）
  useEffect(() => {
    if (!subtitle) return;
    let frame = 0;
    const tick = (): void => {
      const v = ref.current;
      if (v) setTime(v.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [subtitle]);
  const caption = cues ? activeCueText(cues, time) : '';

  // 字幕は動画の下の方に重ねる。動画が枠より小さい（上下や左右が余る）と、枠の下に置くと動画の外に出るので、
  // 動画の実際の位置を測って、操作バーの少し上に来るようにする
  const [captionBottom, setCaptionBottom] = useState(64);
  useEffect(() => {
    const v = ref.current;
    const stage = v?.parentElement;
    if (!v || !stage) return;
    const measure = (): void => {
      const vr = v.getBoundingClientRect();
      const sr = stage.getBoundingClientRect();
      // 52px は再生の操作バーの高さぶん
      setCaptionBottom(Math.max(8, sr.bottom - vr.bottom + 52));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(v);
    ro.observe(stage);
    v.addEventListener('loadedmetadata', measure);
    measure();
    return () => {
      ro.disconnect();
      v.removeEventListener('loadedmetadata', measure);
    };
  }, [entry?.url]);
  // アーカイブの中の動画も再生できる（無圧縮ならそのまま、圧縮されていれば初回だけ一時フォルダへ書き出す）
  const playable = entry ? PLAYABLE_VIDEO.includes(extOf(entry.name)) : false;
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <Shell
      title={t('{title} ・ {1}', { title: product.title, 1: entry?.name ?? '' })}
      onClose={onClose}
      onPopout={() => popout('video', product, entry?.url, onClose)}
      toolbar={
        <>
          {entries.length > 1 && (
            <select className="select select--xs" value={idx} onChange={(e) => setIdx(Number(e.target.value))}>
              {entries.map((e, i) => (
                <option key={e.url} value={i}>
                  {e.relPath}
                </option>
              ))}
            </select>
          )}
          {subtitles.length > 0 && (
            <select
              className="select select--xs"
              value={chosen === '' ? '' : subtitle?.url ?? ''}
              onChange={(e) => setChosen(e.target.value)}
              title={t('字幕')}
              aria-label={t('字幕')}
            >
              <option value="">{t('字幕なし')}</option>
              {/* この動画と同じ名前のものを先に */}
              {[...matching, ...subtitles.filter((s) => !matching.includes(s))].map((s) => (
                <option key={s.url} value={s.url}>
                  {s.relPath}
                </option>
              ))}
            </select>
          )}
        </>
      }
    >
      <div className="stage">
        {playable ? (
          <>
            <video
              ref={ref}
              className="stage__video"
              src={entry.url}
              controls
              autoPlay
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => {
                setPlaying(false);
                if (idx + 1 < entries.length) setIdx(idx + 1);
              }}
            />
            {caption && (
              <div className="stage__caption" style={{ bottom: captionBottom }} aria-live="polite">
                {caption}
              </div>
            )}
          </>
        ) : (
          <div className="viewer__fallback">
            <p className="muted">
              {entry?.inArchive
                ? t('この形式はアプリ内で再生できません（アーカイブの中にあるため、既定のアプリでも直接は開けません）。')
                : t('この形式はアプリ内で再生できません。')}
            </p>
            {entry && !entry.inArchive && (
              <button className="btn" onClick={() => void window.api.openPath(`${entry.container}\\${entry.relPath.replace(/\//g, '\\')}`)}>
                {t('既定のアプリで開く')}
              </button>
            )}
          </div>
        )}
      </div>
    </Shell>
  );
}
