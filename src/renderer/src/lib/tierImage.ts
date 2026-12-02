import { IMAGE_FORMATS, type TierBoard, type TierCellSize, type TierExportOptions, type TierItem, type TierRow } from '@shared/tierList';

const WIDTH = 1280;
const PAD = 16;
const LABEL = 140;
const GAP = 2;
const CELLS: Record<TierCellSize, number> = { small: 90, medium: 126, large: 170 };
const FONT = '"Segoe UI", "Yu Gothic UI", "Microsoft YaHei", sans-serif';

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

/** 幅に収まるように 1 文字ずつ折り返す（日本語は語の区切りが無い）。入りきらないぶんは … */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const ch of text) {
    if (line && ctx.measureText(line + ch).width > width) {
      lines.push(line);
      line = ch;
    } else line += ch;
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, Math.max(1, maxLines));
  kept[kept.length - 1] = `${kept[kept.length - 1].slice(0, -1)}…`;
  return kept;
}

function centered(ctx: CanvasRenderingContext2D, lines: string[], x: number, y: number, lineHeight: number): void {
  lines.forEach((line, i) => ctx.fillText(line, x, y + (i - (lines.length - 1) / 2) * lineHeight));
}

/**
 * ティア表を画像（PNG・JPEG・WebP）にする。既定では段に置いた項目だけを描く（未分類は入れない）。
 * covers は項目の id ごとの data: URL。画像の無い項目は名前を描く。
 */
export async function drawTierImage(
  board: TierBoard,
  covers: Record<number, string>,
  options: TierExportOptions,
  unrankedLabel: string
): Promise<Uint8Array> {
  const cell = CELLS[options.size] ?? CELLS.medium;
  const head = options.title ? 56 : PAD;
  const perRow = Math.floor((WIDTH - PAD * 2 - LABEL) / cell);
  const tiers: Array<{ row: TierRow; id: string | null }> = board.tiers.map((row) => ({ row, id: row.id }));
  if (options.unranked) tiers.push({ row: { id: '', label: unrankedLabel, color: '#9aa0a6' }, id: null });
  const rows = tiers.map(({ row, id }) => {
    const items = board.items.filter((i) => i.tier === id);
    return { row, items, height: Math.max(1, Math.ceil(items.length / perRow)) * cell };
  });
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = head + rows.reduce((sum, r) => sum + r.height + GAP, 0) + PAD;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas');

  // JPEG は透明を持てないので、地は必ず塗る
  ctx.fillStyle = '#15171c';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textBaseline = 'middle';
  if (options.title) {
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold 24px ${FONT}`;
    ctx.fillText(wrap(ctx, board.name, WIDTH - PAD * 2, 1)[0] ?? '', PAD, head / 2);
  }

  const drawItem = async (item: TierItem, x: number, y: number): Promise<void> => {
    const size = cell - GAP * 2;
    const image = covers[item.id] ? await loadImage(covers[item.id]) : null;
    ctx.fillStyle = '#2b303b';
    ctx.fillRect(x + GAP, y + GAP, size, size);
    if (image) {
      const scale = Math.min(size / image.width, size / image.height);
      const w = image.width * scale;
      const h = image.height * scale;
      ctx.drawImage(image, x + GAP + (size - w) / 2, y + GAP + (size - h) / 2, w, h);
      if (options.names && item.title) {
        // 名前は画像の下の帯に 1 行で
        const band = Math.max(16, Math.round(cell / 7));
        ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
        ctx.fillRect(x + GAP, y + GAP + size - band, size, band);
        ctx.fillStyle = '#ffffff';
        ctx.font = `${Math.round(band * 0.65)}px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.fillText(wrap(ctx, item.title, size - 6, 1)[0] ?? '', x + cell / 2, y + GAP + size - band / 2);
        ctx.textAlign = 'left';
      }
      return;
    }
    // 画像が無い項目（文字だけ・表紙の無い作品）は名前を描く
    const fontSize = Math.max(11, Math.round(cell / 9));
    const lineHeight = fontSize * 1.3;
    ctx.fillStyle = item.kind === 'text' ? '#ffffff' : '#e6e8ec';
    ctx.font = `${item.kind === 'text' ? 'bold ' : ''}${fontSize}px ${FONT}`;
    ctx.textAlign = 'center';
    centered(ctx, wrap(ctx, item.title, size - 12, Math.floor((size - 8) / lineHeight)), x + cell / 2, y + cell / 2, lineHeight);
    ctx.textAlign = 'left';
  };

  let y = head;
  for (const { row, items, height } of rows) {
    ctx.fillStyle = '#20242c';
    ctx.fillRect(PAD, y, WIDTH - PAD * 2, height);
    ctx.fillStyle = row.color;
    ctx.fillRect(PAD, y, LABEL, height);
    ctx.fillStyle = '#111111';
    ctx.font = `bold 28px ${FONT}`;
    ctx.textAlign = 'center';
    centered(ctx, wrap(ctx, row.label, LABEL - 12, 3), PAD + LABEL / 2, y + height / 2, 32);
    ctx.textAlign = 'left';
    for (const [i, item] of items.entries()) {
      await drawItem(item, PAD + LABEL + (i % perRow) * cell, y + Math.floor(i / perRow) * cell);
    }
    y += height + GAP;
  }

  const { mime } = IMAGE_FORMATS[options.format] ?? IMAGE_FORMATS.png;
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, options.format === 'png' ? undefined : options.quality));
  if (!blob) throw new Error('canvas');
  return new Uint8Array(await blob.arrayBuffer());
}
