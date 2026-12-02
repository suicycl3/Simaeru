/**
 * 検索の日付の範囲指定。画面（見本の API）とメイン（SQL）で同じ読み方をする。
 * 日付は 'YYYY-MM-DD'（その PC の暦）で受け、開始日・終了日はどちらもその日を含む。片方だけでもよい。
 */

/** purchased: 購入日 / used: 利用日（起動・閲覧・再生） / released: 発売日 / downloaded: ダウンロード日 */
export type DateField = 'purchased' | 'used' | 'released' | 'downloaded';

/** 'YYYY-MM-DD' として実在する日付ならそのまま返す。そうでなければ null（入力の途中の値で絞らない） */
export function parseDay(value: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (year < 1900) return null; // 年を打っている途中（0002 など）
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? (value as string) : null;
}

/** その日の 0 時（ミリ秒）。offsetDays を足すと翌日の 0 時などになる */
export function dayStart(day: string, offsetDays = 0): number {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date + offsetDays).getTime();
}

/** 時刻（ミリ秒）で持つ日付の範囲。from 以上 to 未満 */
export function timeBounds(from: string | null, to: string | null): { from: number; to: number } {
  return { from: from ? dayStart(from) : 0, to: to ? dayStart(to, 1) : Number.MAX_SAFE_INTEGER };
}
