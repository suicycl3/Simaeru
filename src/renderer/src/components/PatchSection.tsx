import { useCallback, useEffect, useState } from 'react';
import type { PatchBaseCandidate, PatchStatus, Product } from '@shared/types';
import { formatBytes } from '../lib/format';
import { locale, t } from '@shared/i18n';

interface Props {
  product: Product;
  /** 本体・パッチの詳細へ移る */
  onOpenProduct: (id: number) => void;
}

/**
 * 追加パッチ・DLC（本体に当てて使う作品）。
 * パッチの作品では、当てる本体を選んで当てる。本体の作品では、当てるパッチの一覧を出す。
 * **どの本体に当てるかはユーザーが選ぶ**（同じサークルの近い名前の作品を上に並べるだけ）。
 */
export default function PatchSection({ product, onOpenProduct }: Props): JSX.Element | null {
  const [status, setStatus] = useState<PatchStatus | null>(null);
  const [candidates, setCandidates] = useState<PatchBaseCandidate[] | null>(null);
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const id = product.id;
    const next = await window.api.patch.status(id);
    if (id !== product.id) return;
    setStatus(next);
  }, [product.id]);

  useEffect(() => {
    setStatus(null);
    setCandidates(null);
    setChoice('');
    setError(null);
    setNotice(null);
    void load();
  }, [load]);

  // 本体・パッチのファイルが変わったら（展開し直して当て直したなど）見直す
  const related = new Set([product.id, status?.link?.base.id, ...(status?.patches.map((p) => p.productRef) ?? [])]);
  useEffect(() => {
    const off = window.api.on.filesChanged((p) => {
      if (p.productRef === null || related.has(p.productRef)) void load();
    });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, status]);

  // 本体を選ぶときだけ、候補を探す
  const wantsCandidates = !!status && status.looksLikePatch && !status.link;
  useEffect(() => {
    if (!wantsCandidates || candidates) return;
    void window.api.patch.candidates(product.id).then((list) => {
      setCandidates(list);
      setChoice(list[0] ? String(list[0].id) : '');
    });
  }, [wantsCandidates, candidates, product.id]);

  const run = async (fn: () => Promise<PatchStatus | { status: PatchStatus; message: string | null }>): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await fn();
      if ('status' in result && 'message' in result) {
        setStatus(result.status);
        setNotice(result.message);
      } else {
        setStatus(result);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!status || (!status.looksLikePatch && !status.link && status.patches.length === 0)) return null;
  const link = status.link;
  const plan = link?.plan ?? null;
  const date = (at: number): string => new Date(at).toLocaleString(locale());

  return (
    <div className="detail__section">
      <div className="detail__heading">{t('追加パッチ')}</div>
      {error && <div className="banner banner--error">{error}</div>}
      {notice && <p className="muted detail__note">{notice}</p>}

      {/* 本体の作品: 当てるパッチ */}
      {status.patches.length > 0 && (
        <ul className="patch__list">
          {status.patches.map((p) => (
            <li key={p.productRef}>
              <button className="link" onClick={() => onOpenProduct(p.productRef)}>
                {p.title}
              </button>
              <span className="muted">{p.appliedAt ? t(' ・ 当ててあります') : t(' ・ まだ当てていません')}</span>
            </li>
          ))}
        </ul>
      )}

      {/* パッチの作品: 本体を選ぶ */}
      {status.looksLikePatch && !link && (
        <div className="install__block">
          <p className="muted detail__note">
            {t('本体に当てて使う追加パッチ・DLC のようです。当てる本体を選んでください（同じサークルの近い名前の作品を上に並べています。サイトが違っても選べます）。')}
          </p>
          {candidates && candidates.length === 0 && <p className="muted detail__note">{t('本体らしい作品が見つかりませんでした。')}</p>}
          {candidates && candidates.length > 0 && (
            <div className="confirm__row">
              <select className="select select--xs install__select" value={choice} onChange={(e) => setChoice(e.target.value)} aria-label={t('当てる本体')}>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {t('{title}（{productId}）{2}', { title: c.title, productId: c.productId, 2: c.score >= 0.8 ? t(' ★近い') : '' })}
                  </option>
                ))}
              </select>
              <button className="btn btn--xs btn--primary" disabled={busy || !choice} onClick={() => void run(() => window.api.patch.link(product.id, Number(choice)))}>
                {t('本体にする')}
              </button>
            </div>
          )}
        </div>
      )}

      {link && (
        <div className="install">
          <div>
            {t('本体: ')}
            <button className="link" onClick={() => onOpenProduct(link.base.id)}>
              {link.base.title}
            </button>
            <span className="muted">{t('（{productId}）', { productId: link.base.productId })}</span>
          </div>
          {link.baseRoot && <div className="muted install__path" title={link.baseRoot}>{link.baseRoot}</div>}
          {link.problem && <p className="muted detail__note">{link.problem}</p>}

          {plan?.kind === 'overlay' && (
            <p className="muted detail__note">
              {t('ファイルを重ねる型: 置き換え {replaces} 件・追加 {adds} 件（{size}）', { replaces: plan.replaces, adds: plan.adds, size: formatBytes(plan.bytes) })}
              {plan.skipped > 0 ? t('。説明書・セーブなど {0} 件は重ねません', { 0: plan.skipped }) : ''}
            </p>
          )}
          {plan?.kind === 'exe' && (
            <p className="muted detail__note">
              {t('パッチ作者のアップデータ（{name}）で当てる型です。押すと本体のセーブを写しておき、本体のフォルダの場所をコピーしてからアップデータを起動します。当てる先を選ぶ画面で貼り付けて OK してください。', { name: plan.exe.split(/[\\/]/).pop() ?? '' })}
            </p>
          )}
          {plan?.kind === 'unknown' && <p className="muted detail__note">{t('当て方が分かりませんでした。同梱の説明書に従って当ててください。')}</p>}

          {link.appliedAt && (
            <p className="muted detail__note">
              {link.kind === 'overlay' && !link.inPlace
                ? t('{0} に当てましたが、いまは外れています（本体を入れ直したなど）。', { 0: date(link.appliedAt) })
                : t('{0} に当てました。', { 0: date(link.appliedAt) })}
              {link.kind === 'overlay' ? t('本体やパッチを展開し直して外れたときは、自動で当て直します。') : ''}
            </p>
          )}
          {!link.appliedAt && link.inPlace && <p className="muted detail__note">{t('本体にはもう当たっています。')}</p>}

          <div className="install__actions">
            {plan?.kind === 'overlay' && !link.inPlace && (
              <button className="btn btn--primary btn--sm" disabled={busy} onClick={() => void run(() => window.api.patch.apply(product.id))}>
                {t('当てる')}
              </button>
            )}
            {plan?.kind === 'overlay' && link.inPlace && link.kind === 'overlay' && (
              <button className="btn btn--sm" disabled={busy} onClick={() => void run(() => window.api.patch.undo(product.id))}>
                {t('元に戻す')}
              </button>
            )}
            {plan?.kind === 'exe' && (
              <button className="btn btn--primary btn--sm" disabled={busy} onClick={() => void run(() => window.api.patch.apply(product.id))}>
                {link.appliedAt ? t('もう一度当てる…') : t('パッチを当てる…')}
              </button>
            )}
            {link.appliedAt && link.baseLaunchable && (
              <button className="btn btn--sm" disabled={busy} onClick={() => void window.api.install.launch(link.base.id)}>
                {t('▶ 本体を起動')}
              </button>
            )}
            <button className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void run(() => window.api.patch.unlink(product.id))}>
              {t('本体を選び直す')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
