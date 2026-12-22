/**
 * ブラウザ単体でUIを確認するための開発用モック。
 * Electron 上では window.api が preload から入っているので何もしない。
 * production ビルドには入らない（main.tsx で import.meta.env.DEV ガードしている）。
 */
import { parseDay, timeBounds } from '@shared/dateRange';
import { MAX_TIER_ITEMS, defaultTiers, normalizeLayout, sniffImage, type TierBoard, type TierLayout, type TierUpload } from '@shared/tierList';
import type {
  Category,
  CredentialSummary,
  LibraryPage,
  LibraryQuery,
  MakerFilter,
  Playlist,
  Product,
  TagFilter
} from '@shared/types';
import { shuffleKey } from '@shared/shuffle';
import { summarizePlay } from '@shared/playTime';
import { buildDictionaryView, buildPurchaseStats, buildRaceData, buildUsageStats, type StatsRow } from '@shared/purchaseStats';
import { TAG_GROUPS, applyDictionaryEdit, type DictionaryEdit, type TagRuleOverrides } from '@shared/tagRules';

const FLOORS: Array<{
  key: string;
  siteId: string;
  floorId: string;
  label: string;
  category: Category;
  count: number;
}> = [
  { key: 'dmm:dlsoft', siteId: 'dmm', floorId: 'dlsoft', label: 'PCゲーム', category: 'game', count: 224 },
  { key: 'dmm:doujin', siteId: 'dmm', floorId: 'doujin', label: '同人', category: 'doujin', count: 2481 },
  { key: 'dmm:book', siteId: 'dmm', floorId: 'book', label: '電子書籍', category: 'book', count: 4 },
  { key: 'dmm:video', siteId: 'dmm', floorId: 'video', label: '動画', category: 'video', count: 12 },
  { key: 'dlsite:library', siteId: 'dlsite', floorId: 'library', label: 'DLsite', category: 'doujin', count: 388 }
];

function makeProducts(): Product[] {
  const out: Product[] = [];
  let id = 1;
  for (const floor of FLOORS) {
    for (let i = 0; i < floor.count; i++) {
      const day = String((i % 28) + 1).padStart(2, '0');
      out.push({
        id: id++,
        siteId: floor.siteId as Product['siteId'],
        floorId: floor.floorId,
        category: floor.category,
        productId: `${floor.floorId}_${i}`,
        contentId: `${floor.floorId}_${i}`,
        title: `${floor.label}のサンプル作品 ${i + 1} — 長いタイトルの折り返しを確認するための文字列`,
        maker: `サークル${i % 40}`,
        makerId: null,
        authors: [`作者${i % 17}`],
        genre: 'CG',
        favoriteAt: i % 17 === 0 ? Date.now() : null,
        viewedAt: null,
        hasLocalFile: i % 11 === 0,
        needsInstall: false,
        isCompilation: false,
        linkCandidate: null,
        workType: (floor.category === 'doujin' ? (i % 3 === 0 ? 'cg' : i % 3 === 1 ? 'manga' : 'voice') : floor.category === 'book' ? 'manga' : floor.category === 'video' ? 'video' : 'game') as Product['workType'],
        productType: floor.floorId === 'dlsoft' && i === 0 ? 'set' : null,
        purchasedAt: `2026-${String((i % 12) + 1).padStart(2, '0')}-${day}`,
        purchasedAtSource: floor.floorId === 'dlsoft' ? ('delivery' as const) : ('order' as const),
        releasedAt: `20${10 + (i % 15)}-0${(i % 9) + 1}-15`,
        description: i % 3 === 0 ? 'サンプルの作品説明文です。'.repeat(6) : null,
        // DLsiteのシリアル配布作品の見え方を確認するためのダミー
        serialKey: floor.siteId === 'dlsite' && i % 10 === 0 ? '8NAN-ZB3B-RJ7U-ZMDW' : null,
        volumes:
          floor.floorId === 'book'
            ? {
                totalCount: 16,
                owned: Array.from({ length: 3 }, (_, n) => ({
                  contentId: `${floor.floorId}_${i}_v${n}`,
                  volumeNumber: n + 1,
                  title: `サンプル作品 第${n + 1}話`,
                  publishedAt: '2024-05-17',
                  coverUrl: null,
                  streamingUrl: 'https://example.invalid/read',
                  downloadUrl: n === 0 ? 'https://example.invalid/dl' : null
                }))
              }
            : null,
        priceText: floor.siteId === 'dlsite' ? `${((i % 9) + 1) * 550}円` : null,
        creators: [
          { role: 'ブランド', name: `サークル${i % 40}`, id: String(i) },
          { role: '作者', name: `作者${i % 17}`, id: null },
          // 声優（タグを出す表示で緑のチップになる）
          ...(i % 3 === 2 ? [{ role: '声優', name: `声優${i % 7}`, id: null }] : [])
        ],
        parentProductId: floor.floorId === 'dlsoft' && i % 11 === 3 ? 'dlsoft_0' : null,
        metaFetchedAt: i % 2 === 0 ? Date.now() : null,
        links:
          i % 2 === 0
            ? [
                { label: 'ダウンロード', url: 'https://example.invalid/dl', kind: 'download' as const },
                { label: 'ビューアで読む', url: 'https://example.invalid/read', kind: 'stream' as const }
              ]
            : [],
        coverUrl: null,
        coverPath: null,
        detailUrl: null,
        fileSizeText: null,
        fileSizeBytes: null,
        isDownloadable: true,
        isStreaming: false,
        isUnavailable: i % 37 === 0,
        hasDrm: false,
        // 件数が作品ごとにばらけるように付ける（サイドバーのタグの並び替えの確認用）
        tags: [
          // 公式ジャンルにある名前を使う（統計は、一覧のそろったフロアでは公式ジャンルだけを数える）
          ...['ASMR', '癒し', 'ラブコメ', 'シリアス'].filter((_, k) => i % (k + 2) === 0),
          // 片方のサイトにだけある、寄せる候補になる組
          ...(i % 5 === 0 ? [floor.siteId === 'dlsite' ? 'けもの/獣化' : 'けもの娘'] : []),
          // 属性でない語（カードには出さない。統計でも数えない）
          ...(i % 4 === 1 ? ['旧作', '30%OFF'] : [])
        ],
        firstSeenAt: Date.now(),
        lastSyncedAt: Date.now(),
        // 紐付け済みの作品も1件だけ用意する（詳細の上部に出る起動ボタンの確認用）
        installation:
          i === 1
            ? {
                id: 1, productRef: i, kind: 'managed', installPath: 'C:/fixture/game', executablePath: 'C:/fixture/game/game.exe',
                uninstallKey: null, displayName: '見本のゲーム', version: null, state: 'installed',
                linkedAt: Date.now(), lastLaunchedAt: null, notes: null
              }
            : null
      });
    }
  }
  return out;
}

export function installDevMock(): void {
  if (typeof window === 'undefined' || window.api) return;
  const all = makeProducts();
  const noop = (): (() => void) => () => undefined;
  const mcpListeners = new Set<(status: unknown) => void>();

  const query = (q: LibraryQuery): LibraryPage => {
    let rows = all;
    if (q.floors?.length) {
      rows = rows.filter((p) => q.floors!.includes(`${p.siteId}:${p.floorId}`));
    }
    let regexError: string | null = null;
    if (q.search && q.useRegex) {
      // 本物と同じく、タイトル/ブランド/作者/タグを対象に正規表現で絞る
      try {
        const re = new RegExp(q.search, 'i');
        rows = rows.filter(
          (p) =>
            re.test(p.title) ||
            re.test(p.maker ?? '') ||
            p.authors.some((a) => re.test(a)) ||
            p.tags.some((t) => re.test(t))
        );
      } catch (err) {
        regexError = err instanceof Error ? err.message : String(err);
        rows = [];
      }
    } else if (q.search) {
      const s = q.search.toLowerCase();
      rows = rows.filter(
        (p) => p.title.toLowerCase().includes(s) || (p.maker ?? '').toLowerCase().includes(s)
      );
    }
    if (q.categories?.length) rows = rows.filter((p) => q.categories!.includes(p.category));
    if (q.siteIds?.length) rows = rows.filter((p) => q.siteIds!.includes(p.siteId));
    // 本物と同じく、ブランドは複数指定でOR
    if (q.makers?.length) rows = rows.filter((p) => q.makers!.includes(p.maker ?? ''));
    if (q.favoriteOnly) rows = rows.filter((p) => p.favoriteAt);
    const from = parseDay(q.dateFrom);
    const to = parseDay(q.dateTo);
    if (q.dateField && (from || to)) {
      const bounds = timeBounds(from, to);
      rows = rows.filter((p) => {
        // 見本はダウンロード日を持たないので、ダウンロード日で絞ると 0 件になる
        if (q.dateField === 'used') return !!p.viewedAt && p.viewedAt >= bounds.from && p.viewedAt < bounds.to;
        const day = (q.dateField === 'purchased' ? p.purchasedAt : q.dateField === 'released' ? p.releasedAt : null)?.slice(0, 10);
        return !!day && (!from || day >= from) && (!to || day <= to);
      });
    }
    if (q.usedOnly) rows = rows.filter((p) => p.viewedAt);
    if (q.localState === 'have') rows = rows.filter((p) => p.hasLocalFile);
    if (q.localState === 'none') rows = rows.filter((p) => !p.hasLocalFile);
    if (q.workTypes?.length) rows = rows.filter((p) => q.workTypes!.includes(p.workType!));
    // 人・シリーズは AND（全員が関わっている作品）
    if (q.creators?.length) {
      rows = rows.filter((p) => q.creators!.every((n) => p.creators.some((c) => c.name === n)));
    }
    // 本物と同じく、指定タグをすべて持つ作品だけに絞る
    if (q.tags?.length) rows = rows.filter((p) => q.tags!.every((t) => p.tags.includes(t)));

    // 本体（SQL側）と同じ規則で並べる。値が無い行は向きによらず最後。
    const field: Record<string, (p: Product) => string | null> = {
      purchased: (p) => p.purchasedAt,
      released: (p) => p.releasedAt,
      title: (p) => p.title,
      maker: (p) => p.maker,
      // 本物は手元のファイルを足した日時。見本では手元にある作品だけ、ID の順にしておく
      downloaded: (p) => (p.hasLocalFile ? String(p.id).padStart(8, '0') : null)
    };
    const pick = field[q.sortKey ?? 'purchased'] ?? field.purchased;
    const sign = q.sortDir === 'asc' ? 1 : -1;
    rows = [...rows].sort((a, b) => {
      const x = pick(a);
      const y = pick(b);
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      return sign * x.localeCompare(y, 'ja');
    });
    if (q.sortKey === 'shuffle') {
      const seed = q.shuffleSeed ?? 0;
      rows = [...rows].sort((a, b) => shuffleKey(a.id, seed) - shuffleKey(b.id, seed) || a.id - b.id);
    }

    const offset = q.offset ?? 0;
    return { items: rows.slice(offset, offset + (q.limit ?? 120)), total: rows.length, regexError };
  };

  // 本物と同じく、区分・購入サイトの絞り込みの中だけで数える
  const makers = (filter?: MakerFilter): Array<{ maker: string; count: number }> => {
    const rows = all.filter(
      (p) =>
        (!filter?.categories?.length || filter.categories.includes(p.category)) &&
        (!filter?.siteIds?.length || filter.siteIds.includes(p.siteId)) &&
        // 選択中のタグに連動（本物と同じ）
        (filter?.tags ?? []).every((t) => p.tags.includes(t))
    );
    return Array.from(new Set(rows.map((p) => p.maker!))).map((maker) => ({
      maker,
      count: rows.filter((p) => p.maker === maker).length
    }));
  };

  const mockMeta = {
    enabled: true,
    intervalMs: 1000,
    concurrency: 2,
    pending: 1234,
    blocked: 0,
    lastTitle: 'サンプル作品',
    running: true,
    pausedReason: null as string | null,
    etaSeconds: 617
  };
  const mockCredentials = new Map<string, CredentialSummary>();

  // 閲覧で自動的に「使った」にするか（本物と同じく既定はオン）
  let mockAutoUsed = true;

  // プレイリストの見本（中身は画面の操作で増える）
  const mockPlaylists: Array<{ id: number; name: string; items: number[]; createdAt: number; updatedAt: number }> = [];
  const toPlaylist = (p: { id: number; name: string; items: number[]; createdAt: number; updatedAt: number }): Playlist => ({
    id: p.id, name: p.name, count: p.items.length, createdAt: p.createdAt, updatedAt: p.updatedAt
  });

  const mockTiers: TierBoard[] = [];
  let mockTierItem = 0;

  let closeAction: 'ask' | 'tray' | 'quit' = 'ask';
  const startup = { openAtLogin: false, startInTray: true, disabledByWindows: false };
  window.api = {
    closeAction: async () => closeAction,
    setCloseAction: async (action: 'ask' | 'tray' | 'quit') => (closeAction = action),
    startup: async () => ({ ...startup }),
    setStartup: async (next: { openAtLogin?: boolean; startInTray?: boolean }) => ({ ...Object.assign(startup, next) }),
    quit: async () => false,
    takeOpenSettings: async () => null,
    appInfo: async () => ({
      appName: 'Simaeru (mock)',
      sites: [
        { siteId: 'dmm', label: 'DMM / FANZA' },
        { siteId: 'dlsite', label: 'DLsite' }
      ]
    }),
    auth: {
      status: async () => [
        {
          siteId: 'dmm',
          loggedIn: true,
          services: { video: true },
          message: null,
          uncertain: false,
          checkedAt: Date.now()
        },
        { siteId: 'dlsite', loggedIn: true, message: null, uncertain: false, checkedAt: Date.now() }
      ],
      login: async () => true,
      logout: async () => true
    },
    library: {
      facets: async () => ({
        categories: [...new Set(FLOORS.map((f) => f.category))].map((category) => ({
          category,
          count: all.filter((p) => p.category === category).length
        })),
        sites: [...new Set(FLOORS.map((f) => f.siteId))].map((siteId) => ({
          siteId,
          count: all.filter((p) => p.siteId === siteId).length
        })),
        favorites: all.filter((p) => p.favoriteAt).length,
        used: all.filter((p) => p.viewedAt).length,
        local: {
          have: all.filter((p) => p.hasLocalFile).length,
          none: all.filter((p) => !p.hasLocalFile).length,
          notInstalled: 0,
          linkable: 0,
          broken: 0,
          installed: 0
        }
      }),
      floors: async () => ({
        floors: FLOORS.map((f) => ({
          key: f.key,
          siteId: f.siteId as Product['siteId'],
          floorId: f.floorId,
          label: f.label,
          enabled: true
        })),
        counts: Object.fromEntries(FLOORS.map((f) => [f.key, f.count]))
      }),
      query: async (q: LibraryQuery) => query(q),
      makers: async (filter?: MakerFilter) => makers(filter),
      workTypes: async (filter?: TagFilter) => {
        const rows = all.filter(
          (p) =>
            (!filter?.categories?.length || filter.categories.includes(p.category)) &&
            (!filter?.siteIds?.length || filter.siteIds.includes(p.siteId))
        );
        const counts = new Map<string, number>();
        for (const p of rows) {
          if (p.workType) counts.set(p.workType, (counts.get(p.workType) ?? 0) + 1);
        }
        return [...counts.entries()]
          .map(([workType, count]) => ({ workType, count }))
          .sort((a, b) => b.count - a.count);
      },
      creators: async (filter?: { categories?: string[] }) => {
        const counts = new Map<string, { role: string; name: string; count: number }>();
        for (const p of all) {
          if (filter?.categories?.length && !filter.categories.includes(p.category)) continue;
          for (const c of new Map(p.creators.map((c) => [`${c.role}\u0000${c.name}`, c])).values()) {
            const key = `${c.role}\u0000${c.name}`;
            const row = counts.get(key) ?? { role: c.role, name: c.name, count: 0 };
            row.count++;
            counts.set(key, row);
          }
        }
        return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
      },
      tags: async (filter?: TagFilter) => {
        const rows = all.filter(
          (p) =>
            (!filter?.categories?.length || filter.categories.includes(p.category)) &&
            (!filter?.siteIds?.length || filter.siteIds.includes(p.siteId)) &&
            (filter?.tags ?? []).every((t) => p.tags.includes(t)) &&
            // 選択中のブランドに連動（本物と同じ）
            (!filter?.makers?.length || filter.makers.includes(p.maker ?? ''))
        );
        const counts = new Map<string, number>();
        for (const p of rows) for (const t of p.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
        return [...counts.entries()]
          .map(([tag, count]) => ({ tag, count }))
          .sort((a, b) => b.count - a.count);
      },
      product: async (id: number) => all.find((p) => p.id === id) ?? null,
      setFavorite: async (id: number, favorite: boolean) => {
        const p = all.find((x) => x.id === id);
        if (p) p.favoriteAt = favorite ? Date.now() : null;
        return p ?? null;
      },
      autoUsed: async () => mockAutoUsed,
      setAutoUsed: async (on: boolean) => (mockAutoUsed = on),
      setUsed: async (id: number, used: boolean) => {
        const p = all.find((x) => x.id === id);
        if (p) p.viewedAt = used ? Date.now() : null;
        return p ?? null;
      },
      detail: async () => ({ supported: false }),
      files: async () => null
    },
    tiers: {
      list: async () => mockTiers.map((b) => ({ id: b.id, name: b.name, count: b.items.length, updatedAt: Date.now() })),
      get: async (id: number) => structuredClone(mockTiers.find((b) => b.id === id) ?? null),
      create: async (name: string) => {
        const board: TierBoard = { id: Math.max(0, ...mockTiers.map((b) => b.id)) + 1, name, tiers: defaultTiers(), items: [] };
        mockTiers.push(board);
        return structuredClone(board);
      },
      rename: async (id: number, name: string) => {
        const board = mockTiers.find((b) => b.id === id);
        if (board) board.name = name;
      },
      remove: async (id: number) => {
        const at = mockTiers.findIndex((b) => b.id === id);
        if (at >= 0) mockTiers.splice(at, 1);
      },
      duplicate: async (id: number) => {
        const source = mockTiers.find((b) => b.id === id);
        if (!source) return null;
        const copy: TierBoard = {
          ...structuredClone(source),
          id: Math.max(0, ...mockTiers.map((b) => b.id)) + 1,
          name: `${source.name} のコピー`,
          items: source.items.map((i) => ({ ...i, id: ++mockTierItem }))
        };
        mockTiers.push(copy);
        return structuredClone(copy);
      },
      add: async (id: number, productRefs: number[]) => {
        const board = mockTiers.find((b) => b.id === id);
        let added = 0;
        let overflow = 0;
        for (const p of all.filter((x) => productRefs.includes(x.id))) {
          if (!board || board.items.some((i) => i.productRef === p.id)) continue;
          if (board.items.length >= MAX_TIER_ITEMS) overflow++;
          else {
            board.items.push({ id: ++mockTierItem, kind: 'work', productRef: p.id, tier: null, title: p.title, maker: p.maker, coverPath: p.coverPath, coverUrl: p.coverUrl });
            added++;
          }
        }
        return { added, overflow };
      },
      // 見本は libcover:// が無いので、足した画像は data: URL で持つ
      addImages: async (id: number, files: TierUpload[]) => {
        const board = mockTiers.find((b) => b.id === id);
        const rejected: string[] = [];
        let added = 0;
        for (const f of files) {
          const kind = sniffImage(f.data);
          if (!board || !kind) {
            rejected.push(f.name);
            continue;
          }
          const url = await new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.readAsDataURL(new Blob([new Uint8Array(f.data)], { type: `image/${kind === 'jpg' ? 'jpeg' : kind}` }));
          });
          board.items.push({ id: ++mockTierItem, kind: 'image', productRef: null, tier: null, title: f.name.replace(/\.[^.]+$/, ''), maker: null, coverPath: null, coverUrl: url });
          added++;
        }
        return { added, overflow: 0, rejected };
      },
      addText: async (id: number, text: string) => {
        const board = mockTiers.find((b) => b.id === id);
        board?.items.push({ id: ++mockTierItem, kind: 'text', productRef: null, tier: null, title: text, maker: null, coverPath: null, coverUrl: null });
        return { added: board ? 1 : 0, overflow: 0 };
      },
      save: async (id: number, layout: TierLayout) => {
        const board = mockTiers.find((b) => b.id === id);
        if (!board) return;
        const next = normalizeLayout(layout);
        board.tiers = next.tiers;
        board.items = next.items.flatMap((p) => {
          const item = board.items.find((i) => i.id === p.id);
          return item ? [{ ...item, tier: p.tier }] : [];
        });
      },
      covers: async (id: number) =>
        Object.fromEntries(
          (mockTiers.find((b) => b.id === id)?.items ?? []).filter((i) => i.coverUrl?.startsWith('data:')).map((i) => [i.id, i.coverUrl as string])
        ),
    },
    share: {
      saveImage: async (image: Uint8Array, name: string, format: string) => {
        (window as unknown as { __shared?: unknown[] }).__shared = [...((window as unknown as { __shared?: unknown[] }).__shared ?? []), { kind: 'save', name, format, bytes: image.length, head: [...image.slice(0, 12)] }];
        return `C:/Users/you/Downloads/${name}.${format}`;
      },
      copyImage: async (image: Uint8Array) => {
        (window as unknown as { __shared?: unknown[] }).__shared = [...((window as unknown as { __shared?: unknown[] }).__shared ?? []), { kind: 'copy', bytes: image.length, head: [...image.slice(0, 8)] }];
        return true;
      }
    },
    playlists: {
      list: async () => mockPlaylists.map(toPlaylist),
      create: async (name: string, productRefs: number[] = []) => {
        const found = mockPlaylists.find((p) => p.name === name);
        const list = found ?? { id: mockPlaylists.length + 1, name, items: [] as number[], createdAt: Date.now(), updatedAt: Date.now() };
        if (!found) mockPlaylists.push(list);
        for (const ref of productRefs) if (!list.items.includes(ref)) list.items.push(ref);
        return toPlaylist(list);
      },
      rename: async (id: number, name: string) => {
        const list = mockPlaylists.find((p) => p.id === id);
        if (list) list.name = name;
        return list ? toPlaylist(list) : null;
      },
      remove: async (id: number) => {
        const at = mockPlaylists.findIndex((p) => p.id === id);
        if (at >= 0) mockPlaylists.splice(at, 1);
        return at >= 0;
      },
      add: async (id: number, productRefs: number[]) => {
        const list = mockPlaylists.find((p) => p.id === id);
        if (!list) return 0;
        const before = list.items.length;
        for (const ref of productRefs) if (!list.items.includes(ref)) list.items.push(ref);
        return list.items.length - before;
      },
      removeItems: async (id: number, productRefs: number[]) => {
        const list = mockPlaylists.find((p) => p.id === id);
        if (!list) return 0;
        const before = list.items.length;
        list.items = list.items.filter((ref) => !productRefs.includes(ref));
        return before - list.items.length;
      },
      of: async (productRef: number) => mockPlaylists.filter((p) => p.items.includes(productRef)).map(toPlaylist)
    },
    sync: {
      start: async () => ({ runId: 1, floors: [] }),
      cancel: async () => true,
      lastAt: async () => Date.now()
    },
    meta: {
      status: async () => mockMeta,
      setEnabled: async (enabled: boolean) => ((mockMeta.enabled = enabled), mockMeta),
      setSpeed: async (intervalMs: number, concurrency: number) => {
        mockMeta.intervalMs = intervalMs;
        mockMeta.concurrency = concurrency;
        mockMeta.etaSeconds = Math.round((mockMeta.pending * intervalMs) / concurrency / 1000);
        return mockMeta;
      },
      runNow: async () => ((mockMeta.pausedReason = null), mockMeta),
      refetchAll: async () => {
        mockMeta.pending = all.length;
        mockMeta.pausedReason = null;
        return { count: all.length, status: mockMeta };
      }
    },
    // 新しい版の確認は通信せず、見本の新しい版を返す。削除して終了は呼ばれたことだけを残す
    checkUpdate: async () => ({ current: '0.3.0', latest: '0.4.0', newer: true, url: 'https://github.com/suicycl3/Simaeru/releases/tag/v0.4.0', publishedAt: '2026-10-08T00:00:00Z' }),
    deleteUserDataAndQuit: async () => {
      (window as unknown as { __deletedUserData?: boolean }).__deletedUserData = true;
      return 'C:/fixture';
    },
    credentials: {
      list: async () => ({ available: true, items: [...mockCredentials.values()] }),
      get: async (siteId: string) =>
        mockCredentials.get(siteId) ?? { siteId, loginId: null, hasPassword: false, updatedAt: null },
      reveal: async () => ({ loginId: 'mock@example.com', password: 'mock-password' }),
      save: async (siteId: string, loginId: string) => {
        const item = { siteId, loginId, hasPassword: true, updatedAt: Date.now() };
        mockCredentials.set(siteId, item);
        return item;
      },
      clear: async (siteId: string) => {
        mockCredentials.delete(siteId);
        return { siteId, loginId: null, hasPassword: false, updatedAt: null };
      }
    },
    download: {
      enqueue: async () => 0,
      estimate: async (ids: number[]) => ({
        products: ids.length,
        files: ids.length,
        bytes: ids.length * 500 * 1024 * 1024,
        unknown: 0,
        freeBytes: 400 * 1024 ** 3,
        short: false
      }),
      list: async () => [],
      pause: async () => undefined,
      resume: async () => undefined,
      cancel: async () => undefined,
      retry: async () => undefined,
      remove: async () => undefined,
      settings: async () => ({ root: 'D:\Simaeru', template: '{site}/{category}/{maker}/[{maker}] {title}', concurrency: 1 }),
      saveSettings: async () => ({ root: 'D:\Simaeru', template: '{site}/{category}/{maker}/[{maker}] {title}', concurrency: 1 }),
      pickRoot: async () => ({ root: 'D:\Simaeru', template: '{site}/{category}/{maker}/[{maker}] {title}', concurrency: 1 })
    },
    importFiles: {
      folders: async () => ['D:\\MyLibrary'],
      addFolder: async () => ['D:\\MyLibrary'],
      removeFolder: async () => [],
      scan: async () => ({ scanned: 0, linked: 0, skipped: 0, pending: [] }),
      link: async () => true
    },
    viewer: {
      neeview: async () => null,
      setNeeView: async () => null,
      open: async () => undefined
    },
    jobs: {
      list: async () => [],
      settings: async () => ({
        settings: { autoExtract: false, deleteArchiveAfterExtract: false, autoFlac: false, lossyOnly: false,
          stripPdfTypes: [], pdfToImageTypes: [], archiveHandling: { manga: 'archive', cg: 'archive', voice: 'archive', music: 'archive', video: 'archive', novel: 'archive', other: 'archive' },
          flacMinBytes: 200 * 1024 * 1024, flacOriginal: 'trash', sevenZipPath: '', ffmpegPath: '' },
        tools: { sevenZip: 'C:\\Program Files\\7-Zip\\7z.exe', ffmpeg: null, ffprobe: null }
      }),
      saveSettings: async () => undefined,
      forProduct: async () => []
    },
    content: {
      index: async (productRef: number) => ({
        productRef, sources: [], audioGroups: [], documents: [], subtitles: [], images: [], videos: [], books: [],
        wavBytes: 0, wavCount: 0, audioOnlyInArchive: false
      }),
      getState: async () => null,
      setState: async () => undefined
    },
    thumbs: {
      get: async () => null,
      put: async () => false
    },
    install: {
      analyze: async () => [],
      dgpSummary: async () => ({ installed: true, exe: null, dgpOnly: 0, linked: 0 }),
      // 紐付けの確認と起動。見本では何も起動しない
      checkLink: async () => null,
      launch: async (id: number) => ((window as unknown as { __launched?: number[] }).__launched ??= []).push(id) && null,
      // 見本ではアンインストーラを起動しない（確かめる画面で取りやめた扱い）
      uninstall: async () => ({ product: null, result: 'canceled' as const })
    },
    // 見本ではプレイ時間の記録が無い（プロセスも見ない）
    play: {
      summary: async () => summarizePlay([], Date.now()),
      settings: async () => ({ enabled: true }),
      setEnabled: async (on: boolean) => ({ enabled: on })
    },
    // 見本ではビューアの利用時間を記録しない
    usage: { beat: async () => undefined, end: async () => undefined },
    // 見本の作品には追加パッチが無い
    patch: {
      status: async () => ({ looksLikePatch: false, link: null, patches: [] }),
      candidates: async () => []
    },
    tools: {
      status: async () => ({
        status: { sevenZip: null, ffmpeg: null, ffprobe: null, neeview: null, innounp: null, sources: { sevenZip: null, ffmpeg: null, neeview: null, innounp: null }, toolsDir: 'C:/tools' },
        installed: { sevenZip: null, ffmpeg: null, neeview: null, innounp: null }
      })
    },
    // 統計は本物と同じ集計を見本の作品に当てる。書き出しは ffmpeg が無い扱い（保存先の選択を取り消したのと同じ）
    stats: (() => {
      let rules: TagRuleOverrides = { exclude: [], include: [], groups: null };
      const rows = (): StatsRow[] =>
        all.map((p) => ({
          siteId: p.siteId, floorId: p.floorId, workType: p.workType, purchasedAt: p.purchasedAt, maker: p.maker, creators: p.creators, tags: p.tags,
          metaFetched: p.metaFetchedAt !== null
        }));
      return {
        summary: async (filter: Parameters<typeof buildPurchaseStats>[1]) => buildPurchaseStats(rows(), filter, rules),
        race: async (options: Parameters<typeof buildRaceData>[1]) => buildRaceData(rows(), options, rules),
        // 見本には利用時間の記録が無い
        usage: async (filter: Parameters<typeof buildUsageStats>[2]) => buildUsageStats(rows(), [], filter, rules),
        tagRules: async () => rules,
        attributeRules: async () => rules,
        setTagRule: async (key: string, action: 'exclude' | 'include' | 'reset') => {
          rules = { ...rules, exclude: rules.exclude.filter((k) => k !== key), include: rules.include.filter((k) => k !== key) };
          if (action === 'exclude') rules.exclude.push(key);
          if (action === 'include') rules.include.push(key);
          return rules;
        },
        clearExcluded: async () => (rules = { ...rules, exclude: [] }),
        dictionary: async () => buildDictionaryView(rows(), rules),
        editDictionary: async (edit: DictionaryEdit | { type: 'reset' }) => {
          rules = { ...rules, groups: edit.type === 'reset' ? null : applyDictionaryEdit(rules.groups ?? TAG_GROUPS, edit) };
          return buildDictionaryView(rows(), rules);
        },
        dismissSuggestion: async (id: string) => {
          rules = { ...rules, dismissed: [...(rules.dismissed ?? []), id] };
          return buildDictionaryView(rows(), rules);
        },
        exportBegin: async () => null,
        exportFrame: async () => undefined,
        exportEnd: async () => '',
        exportCancel: async () => undefined
      };
    })(),
    files: async () => ({ files: [], downloadable: 1 }),
    showInFolder: async () => undefined,
    openPath: async () => '',
    openExternal: async () => undefined,
    // MCP サーバー。見本では待ち受けず、状態だけ持つ
    mcp: (() => {
      const status = { enabled: false, running: false, port: 47615, url: 'http://127.0.0.1:47615/mcp', token: 'sample-token-0123456789abcdef', error: null as string | null };
      // 本物と同じく、変わったら知らせる（ステータスバーが追いかける）
      const changed = (): typeof status => {
        for (const cb of mcpListeners) cb({ ...status });
        return { ...status };
      };
      return {
        status: async () => ({ ...status }),
        setEnabled: async (enabled: boolean) => (Object.assign(status, { enabled, running: enabled, error: null }), changed()),
        restart: async () => (Object.assign(status, { running: status.enabled, error: null }), changed()),
        setPort: async (port: number) => ({ ...Object.assign(status, { port, url: `http://127.0.0.1:${port}/mcp` }) }),
        regenerateToken: async () => ({ ...Object.assign(status, { token: `sample-token-${Date.now().toString(36)}` }) })
      };
    })(),
    on: {
      syncProgress: noop,
      authChanged: noop,
      coversProgress: noop,
      metaProgress: noop,
      downloadProgress: noop,
      importProgress: noop,
      jobsProgress: noop,
      toolsProgress: noop,
      filesChanged: noop,
      playChanged: noop,
      mcpShowWork: noop,
      tiersChanged: noop,
      mcpStartSync: noop,
      mcpChanged: (cb: (status: unknown) => void) => {
        mcpListeners.add(cb);
        return () => mcpListeners.delete(cb);
      },
      openSettings: noop
    }
  } as unknown as Window['api'];
}
