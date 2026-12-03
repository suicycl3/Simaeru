import { APP_NAME } from '@shared/appInfo';
import type { ImageFormat } from '@shared/share';
import { canvasBytes } from './share';

/**
 * 統計の結果を 1 枚の画像（共有用のカード）にする。購入数・利用時間のどちらも、この形に詰めて渡す。
 * 見出し・大きな数字・内訳のチップ・月ごとの棒グラフ・ランキング（2 列）を、上から順に描く
 */
export interface StatsImageSpec {
  title: string;
  /** 期間の文（'2025年1月1日〜2025年12月31日' など） */
  period: string;
  /** 絞り込みの補足（サイトなど） */
  note?: string;
  cards: Array<{ value: string; label: string }>;
  chips?: string[];
  chart?: {
    title: string;
    months: string[];
    series: Array<{ label: string; color: string; values: number[] }>;
  };
  lists: Array<{ title: string; items: Array<{ label: string; value: string; count: number }> }>;
  /** 右下に入れる日付など */
  footer: string;
}

const WIDTH = 1200;
const PAD = 40;
const GAP = 24;
const FONT = '"Segoe UI", "Yu Gothic UI", "Microsoft YaHei", sans-serif';
const COLORS = { bg: '#15171c', panel: '#20242c', bar: '#2c4a63', text: '#f2f4f7', muted: '#8f98a0', accent: '#66c0f4' };
const LIST_ROWS = 10;
const ROW = 28;

/** 幅に入りきらない文字を … で切る */
function fit(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > width) out = out.slice(0, -1);
  return `${out}…`;
}

/** 描く（draw=false のときは高さだけ測る） */
function layout(ctx: CanvasRenderingContext2D, spec: StatsImageSpec, draw: boolean): number {
  const inner = WIDTH - PAD * 2;
  let y = PAD;
  ctx.textBaseline = 'alphabetic';

  // 見出し
  ctx.font = `bold 34px ${FONT}`;
  if (draw) {
    ctx.fillStyle = COLORS.text;
    ctx.fillText(fit(ctx, spec.title, inner), PAD, y + 34);
  }
  y += 48;
  ctx.font = `18px ${FONT}`;
  if (draw) {
    ctx.fillStyle = COLORS.muted;
    ctx.fillText(fit(ctx, [spec.period, spec.note].filter(Boolean).join('  ・  '), inner), PAD, y + 18);
  }
  y += 40;

  // 大きな数字
  if (spec.cards.length > 0) {
    const n = Math.min(spec.cards.length, 5);
    const w = (inner - GAP * (n - 1)) / n;
    spec.cards.slice(0, n).forEach((card, i) => {
      const x = PAD + i * (w + GAP);
      if (!draw) return;
      ctx.fillStyle = COLORS.panel;
      ctx.fillRect(x, y, w, 96);
      ctx.fillStyle = i === 0 ? COLORS.accent : COLORS.text;
      ctx.font = `bold 34px ${FONT}`;
      ctx.fillText(fit(ctx, card.value, w - 32), x + 16, y + 50);
      ctx.fillStyle = COLORS.muted;
      ctx.font = `15px ${FONT}`;
      ctx.fillText(fit(ctx, card.label, w - 32), x + 16, y + 80);
    });
    y += 96 + GAP;
  }

  // 内訳のチップ（折り返す）
  if (spec.chips?.length) {
    ctx.font = `15px ${FONT}`;
    let x = PAD;
    for (const chip of spec.chips) {
      const w = ctx.measureText(chip).width + 24;
      if (x + w > PAD + inner && x > PAD) {
        x = PAD;
        y += 36;
      }
      if (draw) {
        ctx.fillStyle = COLORS.panel;
        ctx.fillRect(x, y, w, 28);
        ctx.fillStyle = COLORS.text;
        ctx.fillText(chip, x + 12, y + 19);
      }
      x += w + 8;
    }
    y += 28 + GAP;
  }

  // 月ごとの棒グラフ（積み上げ）
  if (spec.chart && spec.chart.months.length > 0) {
    const { title, months, series } = spec.chart;
    ctx.font = `bold 18px ${FONT}`;
    if (draw) {
      ctx.fillStyle = COLORS.text;
      ctx.fillText(title, PAD, y + 18);
      // 凡例
      ctx.font = `14px ${FONT}`;
      let lx = PAD + inner;
      for (const s of [...series].reverse()) {
        const w = ctx.measureText(s.label).width;
        lx -= w;
        ctx.fillStyle = COLORS.muted;
        ctx.fillText(s.label, lx, y + 17);
        lx -= 18;
        ctx.fillStyle = s.color;
        ctx.fillRect(lx, y + 5, 12, 12);
        lx -= 16;
      }
    }
    y += 30;
    const h = 170;
    if (draw) {
      const totals = months.map((_, i) => series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
      const max = Math.max(1, ...totals);
      const bw = inner / months.length;
      months.forEach((month, i) => {
        let top = y + h - 22;
        for (const s of series) {
          const bh = ((s.values[i] ?? 0) / max) * (h - 30);
          if (bh <= 0) continue;
          ctx.fillStyle = s.color;
          ctx.fillRect(PAD + i * bw, top - bh, Math.max(1, bw - (bw > 4 ? 2 : 0)), bh);
          top -= bh;
        }
        // 目盛り: 年の始め（月が少なければ毎月）
        const label = months.length <= 14 ? `${Number(month.slice(5, 7))}` : month.endsWith('-01') ? month.slice(0, 4) : '';
        const every = Math.max(1, Math.ceil(44 / (bw * (months.length <= 14 ? 1 : 12))));
        if (label && (months.length <= 14 ? i % every === 0 : Number(month.slice(0, 4)) % every === 0)) {
          ctx.fillStyle = COLORS.muted;
          ctx.font = `13px ${FONT}`;
          ctx.fillText(label, PAD + i * bw + 2, y + h - 4);
        }
      });
    }
    y += h + GAP;
  }

  // ランキング（2 列）
  const lists = spec.lists.filter((l) => l.items.length > 0);
  const colW = (inner - GAP) / 2;
  for (let i = 0; i < lists.length; i += 2) {
    const pair = lists.slice(i, i + 2);
    const rows = Math.max(...pair.map((l) => Math.min(LIST_ROWS, l.items.length)));
    pair.forEach((list, k) => {
      if (!draw) return;
      const x = PAD + k * (colW + GAP);
      ctx.fillStyle = COLORS.text;
      ctx.font = `bold 18px ${FONT}`;
      ctx.fillText(fit(ctx, list.title, colW), x, y + 18);
      const items = list.items.slice(0, LIST_ROWS);
      const max = Math.max(1, ...items.map((it) => it.count));
      items.forEach((item, r) => {
        const ry = y + 30 + r * ROW;
        ctx.fillStyle = COLORS.panel;
        ctx.fillRect(x, ry, colW, ROW - 4);
        ctx.fillStyle = COLORS.bar;
        ctx.fillRect(x, ry, (colW * item.count) / max, ROW - 4);
        ctx.font = `15px ${FONT}`;
        const value = item.value;
        const vw = ctx.measureText(value).width;
        ctx.fillStyle = COLORS.muted;
        ctx.fillText(`${r + 1}`, x + 8, ry + 18);
        ctx.fillStyle = COLORS.text;
        ctx.fillText(fit(ctx, item.label, colW - vw - 56), x + 34, ry + 18);
        ctx.fillText(value, x + colW - vw - 10, ry + 18);
      });
    });
    y += 30 + rows * ROW + GAP;
  }

  // 下の行
  ctx.font = `14px ${FONT}`;
  if (draw) {
    ctx.fillStyle = COLORS.muted;
    ctx.fillText(APP_NAME, PAD, y + 14);
    const w = ctx.measureText(spec.footer).width;
    ctx.fillText(spec.footer, PAD + inner - w, y + 14);
  }
  return y + 14 + PAD;
}

/** 統計のカードを描いた canvas */
export function drawStatsCanvas(spec: StatsImageSpec): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = 10;
  const measure = canvas.getContext('2d');
  if (!measure) throw new Error('canvas');
  const height = Math.ceil(layout(measure, spec, false));
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas');
  // JPEG は透明を持てないので、地は必ず塗る
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, WIDTH, height);
  layout(ctx, spec, true);
  return canvas;
}

export function drawStatsImage(spec: StatsImageSpec, format: ImageFormat, quality = 0.92): Promise<Uint8Array> {
  return canvasBytes(drawStatsCanvas(spec), format, quality);
}
