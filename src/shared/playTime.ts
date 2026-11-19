import { t } from './i18n';

/**
 * ゲームのプレイ時間。このアプリの「▶ 起動」で起動したゲームについて、動いているプロセスを一定の間隔で見て、
 * 紐付けた起動ファイル（とインストール先のフォルダの中の exe）が動いていた間を「1回のプレイ」として記録する。
 */

/** 動いているかを見る間隔 */
export const PLAY_POLL_MS = 20_000;
/** 見た間隔がこれより空いたら（スリープなど）、そこで1回のプレイを区切る */
export const PLAY_GAP_MS = PLAY_POLL_MS * 3;
/** 週間の一覧に出す週の数 */
export const PLAY_WEEKS = 8;
/** 内部ビューアが「使っている」と知らせる間隔 */
export const USAGE_BEAT_MS = 20_000;
/** 画像・PDF・テキストで、操作がこれだけ無ければ放置とみなして止める */
export const USAGE_IDLE_MS = 5 * 60_000;

/**
 * 何をしていた時間か。game: ゲーム（「▶ 起動」で起動したもの） / view: 内部ビューアで画像・マンガ・PDF・テキストを見ていた /
 * listen: ボイス・音声を再生していた / watch: 動画を再生していた
 */
export type PlayKind = 'game' | 'view' | 'listen' | 'watch';
export const PLAY_KINDS: PlayKind[] = ['game', 'view', 'listen', 'watch'];

export interface PlaySession {
  startedAt: number;
  endedAt: number;
  /** 無ければゲーム（記録し始めたときはゲームだけだった） */
  kind?: PlayKind;
}

export interface PlayTimeSummary {
  totalMs: number;
  thisWeekMs: number;
  lastWeekMs: number;
  /** 古い順。先頭の週の始まり（月曜 0 時）と、その週のプレイ時間 */
  weeks: Array<{ start: number; ms: number }>;
  sessions: number;
  lastPlayedAt: number | null;
  /** いま動いている・見ている */
  playing: boolean;
  /** いましていること（ゲーム・閲覧・再生）。していなければ null */
  activeKind: PlayKind | null;
  /** 何をしていた時間か、ごとの累計（記録のあるものだけ） */
  byKind: Partial<Record<PlayKind, number>>;
}

/** その日時を含む週の始まり（この PC の時刻で月曜 0 時） */
export function weekStart(at: number): number {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

/** n 週前の週の始まり（夏時間などで日の長さが変わっても、日付で数える） */
function weeksBefore(start: number, n: number): number {
  const d = new Date(start);
  d.setDate(d.getDate() - 7 * n);
  return d.getTime();
}

/** 期間 [from, to) に重なるぶんの長さ */
const overlap = (s: PlaySession, from: number, to: number): number => Math.max(0, Math.min(s.endedAt, to) - Math.max(s.startedAt, from));

export function summarizePlay(sessions: PlaySession[], now: number, activeKind: PlayKind | null = null): PlayTimeSummary {
  const thisWeek = weekStart(now);
  const starts = Array.from({ length: PLAY_WEEKS }, (_, i) => weeksBefore(thisWeek, PLAY_WEEKS - 1 - i));
  const weeks = starts.map((start, i) => {
    const end = i + 1 < starts.length ? starts[i + 1] : Number.POSITIVE_INFINITY;
    return { start, ms: sessions.reduce((sum, s) => sum + overlap(s, start, end), 0) };
  });
  return {
    totalMs: sessions.reduce((sum, s) => sum + Math.max(0, s.endedAt - s.startedAt), 0),
    thisWeekMs: weeks[weeks.length - 1].ms,
    lastWeekMs: weeks[weeks.length - 2].ms,
    weeks,
    sessions: sessions.length,
    lastPlayedAt: sessions.reduce<number | null>((max, s) => (max === null || s.endedAt > max ? s.endedAt : max), null),
    playing: activeKind !== null,
    activeKind,
    byKind: sessions.reduce<Partial<Record<PlayKind, number>>>((acc, s) => {
      const kind = s.kind ?? 'game';
      acc[kind] = (acc[kind] ?? 0) + Math.max(0, s.endedAt - s.startedAt);
      return acc;
    }, {})
  };
}

/** 「12時間34分」「45分」「1分未満」 */
export function formatPlayTime(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return ms > 0 ? t('1分未満') : t('0分');
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return t('{0}分', { 0: minutes });
  return t('{0}時間{1}分', { 0: hours, 1: minutes % 60 });
}

// ── 動いているプロセスと、紐付けたゲームの突き合わせ ─────────────────

export interface RunningProcess {
  /** exe の場所。管理者として動いているものなどは分からない（null） */
  path: string | null;
  /** exe の名前（Game.exe など） */
  name: string;
}

export interface PlayTarget {
  productRef: number;
  /** 紐付けた起動ファイル */
  executablePath: string | null;
  /** インストール先・展開したフォルダ（この中の exe も数える。ランチャーから本体を起動するゲームのため） */
  installPath: string | null;
}

/** ゲームを遊んでいるとは言えない exe（アンインストーラ・設定ツール・クラッシュの報告など） */
const NOT_PLAYING = /^(?:unins\d*|uninst(?:all)?|setup|install(?:er)?|config|設定|UnityCrashHandler(?:32|64)?|crashpad_handler|CrashReport\w*|notification_helper|dxsetup|vc_?redist\S*)\.exe$/i;

const norm = (p: string): string => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const baseName = (p: string): string => p.slice(p.replace(/\//g, '\\').lastIndexOf('\\') + 1);
/**
 * 中の exe をそのゲームとして数えてよいフォルダか。ドライブの直下・その1段下（D:\Game など）や、
 * Program Files・Windows・ユーザーのフォルダそのものは、ほかのソフトも入っているので数えない
 */
function specificFolder(dir: string): boolean {
  const parts = dir.split('\\').filter(Boolean);
  if (parts.length < 3) return false;
  if (parts[1] === 'windows') return false;
  if (parts[1] !== 'users') return true;
  // C:\Users\名前 の下。AppData・AppData\Local・AppData\Local\Programs などは、いろいろなソフトの置き場
  const rest = parts.slice(3);
  if (rest.length === 0) return false;
  if (rest[0] !== 'appdata') return true;
  if (rest.length <= 2) return false;
  return !(rest.length === 3 && rest[1] === 'local' && rest[2] === 'programs');
}

/**
 * いま遊んでいるゲーム。起動ファイルと同じ exe か、インストール先のフォルダの中の exe が動いていれば遊んでいる。
 * フォルダが入れ子のときは、深い（長い）ほうの作品に数える。場所の分からない exe は、名前が同じ起動ファイルが
 * 1作品だけのときに限って数える（Game.exe のようにどのゲームにもある名前では決めない）。
 */
export function matchPlaying(processes: RunningProcess[], targets: PlayTarget[]): Set<number> {
  const playing = new Set<number>();
  const byExe = new Map<string, number>();
  const folders: Array<{ dir: string; productRef: number }> = [];
  const byName = new Map<string, number[]>();
  for (const tg of targets) {
    if (tg.executablePath) {
      byExe.set(norm(tg.executablePath), tg.productRef);
      const name = baseName(tg.executablePath).toLowerCase();
      byName.set(name, [...(byName.get(name) ?? []), tg.productRef]);
    }
    const dir = tg.installPath ?? (tg.executablePath ? tg.executablePath.replace(/[\\/][^\\/]+$/, '') : null);
    if (dir && specificFolder(norm(dir))) folders.push({ dir: norm(dir), productRef: tg.productRef });
  }
  folders.sort((a, b) => b.dir.length - a.dir.length);
  for (const p of processes) {
    if (NOT_PLAYING.test(p.name)) continue;
    if (!p.path) {
      const refs = byName.get(p.name.toLowerCase());
      if (refs && refs.length === 1) playing.add(refs[0]);
      continue;
    }
    const exe = norm(p.path);
    const direct = byExe.get(exe);
    if (direct !== undefined) {
      playing.add(direct);
      continue;
    }
    const folder = folders.find((f) => exe.startsWith(`${f.dir}\\`));
    if (folder) playing.add(folder.productRef);
  }
  return playing;
}
