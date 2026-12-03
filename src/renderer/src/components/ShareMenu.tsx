import { useEffect, useRef, useState } from 'react';
import { t } from '@shared/i18n';
import { SHARE_ACTIONS, type ShareAction, type ShareSource } from '../lib/share';

interface Extra {
  label: string;
  hint?: string;
  onSelect: () => void;
}

interface Props {
  /** 画像にする元。null なら押せない */
  source: ShareSource | null;
  disabled?: boolean;
  /** 押せないときの説明 */
  disabledTitle?: string;
  className?: string;
  /** 行き先。既定はコピーと各形式での保存 */
  actions?: ShareAction[];
  /** 行き先の下に足す項目（画像の設定を開く など） */
  extra?: Extra[];
  /** 結果の知らせ。error は失敗のとき */
  onResult: (message: string, error?: boolean) => void;
  /** 一覧をボタンのどちら端にそろえるか（画面の左寄りに置くときは left） */
  align?: 'left' | 'right';
}

/**
 * 「共有」ボタン。押すと行き先（画像をコピー・PNG で保存… など）を出す。
 * 行き先は lib/share.ts の SHARE_ACTIONS に足せば、どの画面の共有にも出る
 */
export default function ShareMenu({
  source,
  disabled,
  disabledTitle,
  className = 'btn',
  actions = SHARE_ACTIONS,
  extra = [],
  onResult,
  align = 'right'
}: Props): JSX.Element {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const run = async (action: ShareAction): Promise<void> => {
    if (!source) return;
    setOpen(false);
    setBusy(true);
    try {
      const message = await action.run(source);
      if (message) onResult(message);
    } catch (err) {
      onResult(t('共有できませんでした: {0}', { 0: err instanceof Error ? err.message : String(err) }), true);
    } finally {
      setBusy(false);
    }
  };

  const off = disabled || !source;
  return (
    <div className="splitBtn share" ref={ref}>
      <button
        className={className}
        disabled={off || busy}
        title={off ? disabledTitle : t('画像にして、コピー・保存します')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {busy ? t('画像を作っています…') : `⤴ ${t('共有')} ▾`}
      </button>
      {open && (
        <div className={`menu ${align === 'left' ? 'share__menu--left' : ''}`} role="menu" aria-label={t('共有')}>
          {actions.map((action) => (
            <button key={action.id} className="menu__item" role="menuitem" onClick={() => void run(action)}>
              <span>{action.label()}</span>
              {action.hint && <span className="menu__hint">{action.hint()}</span>}
            </button>
          ))}
          {extra.length > 0 && <div className="menu__sep" role="separator" />}
          {extra.map((item) => (
            <button
              key={item.label}
              className="menu__item"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
            >
              <span>{item.label}</span>
              {item.hint && <span className="menu__hint">{item.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
