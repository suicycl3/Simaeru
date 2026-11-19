import { spawn, type ChildProcess } from 'node:child_process';
import readline from 'node:readline';
import {
  matchPlaying,
  PLAY_GAP_MS,
  PLAY_POLL_MS,
  type PlayKind,
  type PlayTarget,
  type RunningProcess
} from '@shared/playTime';
import type { Repo } from '../db/repo';

/** 「▶ 起動」を押してから、ゲームのプロセスが見えるまで待つ長さ（DMM GAMES PLAYER の起動・更新を待つぶん） */
export const PLAY_ARM_MS = 5 * 60_000;

/**
 * ゲームのプレイ時間を記録する。**このアプリの「▶ 起動」で起動したときだけ**数える
 * （アプリの外や DMM GAMES PLAYER の画面から起動したものは数えない）。
 * 起動したら arm で見張る対象に入れ、動いているプロセスの一覧（ProcessWatcher が一定の間隔で届ける）にそのゲームが見えたら
 * 記録を始めて、見えている間は延ばしていく。見えなくなったら終わり、次に「▶ 起動」を押すまでは数えない。
 * 見た間隔が空いた（スリープなど）ときは、そこで終わりにする。
 */
export class PlayTracker {
  /** 起動して、まだプロセスが見えていない作品 → 起動した日時 */
  private armed = new Map<number, number>();
  /** 遊んでいる作品 → 記録の行と、最後に見た日時 */
  private open = new Map<number, { id: number; lastSeen: number }>();

  constructor(private opts: { repo: Repo; onChanged: (productRef: number) => void }) {}

  /** 「▶ 起動」で起動した。プロセスが見えたら、起動した日時から数える */
  arm(productRef: number, at = Date.now()): void {
    if (!this.open.has(productRef)) this.armed.set(productRef, at);
  }

  /** 見張るものがあるか（無ければプロセスを見なくてよい） */
  active(): boolean {
    return this.armed.size > 0 || this.open.size > 0;
  }

  /** 見張っている作品の紐付け（DMM GAMES PLAYER のゲームはインストール先のフォルダで見る） */
  targets(): PlayTarget[] {
    const watched = new Set([...this.armed.keys(), ...this.open.keys()]);
    return this.opts.repo
      .linkHealthTargets()
      .filter((tg) => tg.state === 'installed' && watched.has(tg.productRef))
      .map((tg) => ({ productRef: tg.productRef, executablePath: tg.executablePath, installPath: tg.installPath }));
  }

  observe(processes: RunningProcess[], now: number): void {
    const playing = matchPlaying(processes, this.targets());
    for (const [productRef, s] of this.open) {
      if (playing.has(productRef) && now - s.lastSeen <= PLAY_GAP_MS) continue;
      // 終わった（記録は最後に見た日時まで延ばしてある）。次に起動するまでは数えない
      this.open.delete(productRef);
      // スリープなどで間が空いただけで、同じ起動のゲームがまだ動いているなら、いまから数え直す
      if (playing.has(productRef)) this.armed.set(productRef, now);
      this.opts.onChanged(productRef);
    }
    for (const productRef of playing) {
      const s = this.open.get(productRef);
      if (s) {
        this.opts.repo.play.extend(s.id, now);
        s.lastSeen = now;
        continue;
      }
      const launchedAt = this.armed.get(productRef);
      if (launchedAt === undefined) continue;
      this.armed.delete(productRef);
      const id = this.opts.repo.play.start(productRef, Math.min(launchedAt, now));
      this.opts.repo.play.extend(id, now);
      this.open.set(productRef, { id, lastSeen: now });
      this.opts.onChanged(productRef);
    }
    // 起動してもゲームが見えないまま（起動に失敗した・すぐ閉じたなど）なら、見張るのをやめる
    for (const [productRef, launchedAt] of this.armed) {
      if (now - launchedAt > PLAY_ARM_MS) this.armed.delete(productRef);
    }
  }

  isPlaying(productRef: number): boolean {
    return this.open.has(productRef);
  }


  /** 記録をやめた（遊んでいる途中のものは、最後に見た日時までにする） */
  stopAll(): void {
    const refs = [...this.open.keys()];
    this.armed.clear();
    this.open.clear();
    for (const productRef of refs) this.opts.onChanged(productRef);
  }
}

/**
 * 内部ビューアで見ていた・再生していた時間を記録する。ビューアが使っている間、一定の間隔で beat を送ってくるので、
 * 続いている間は記録を延ばし、end で終わりにする（放置で止めたときは、最後に操作した時刻まで縮める）。
 * 間隔が空いた（スリープ・ビューアが落ちたなど）ときは、そこで区切って新しく数え始める。
 */
export class UsageRecorder {
  /** 作品と種類 → 記録の行と、最後に届いた日時 */
  private open = new Map<string, { id: number; productRef: number; kind: PlayKind; last: number }>();

  constructor(private opts: { repo: Repo; onChanged: (productRef: number) => void }) {}

  beat(productRef: number, kind: PlayKind, now: number): void {
    const key = `${productRef}:${kind}`;
    const s = this.open.get(key);
    if (s && now - s.last <= PLAY_GAP_MS) {
      this.opts.repo.play.extend(s.id, now);
      s.last = now;
      return;
    }
    this.open.set(key, { id: this.opts.repo.play.start(productRef, now, kind), productRef, kind, last: now });
    this.opts.onChanged(productRef);
  }

  /** @param at 終わった時刻（放置で止めたときは最後に操作した時刻）。今より後にはしない */
  end(productRef: number, kind: PlayKind, at: number, now: number): void {
    const key = `${productRef}:${kind}`;
    const s = this.open.get(key);
    if (!s) return;
    this.open.delete(key);
    this.opts.repo.play.finish(s.id, Math.min(at, now));
    this.opts.onChanged(productRef);
  }

  /** いま見ている・再生しているもの（届かなくなったものは数えない） */
  activeKind(productRef: number, now: number): PlayKind | null {
    for (const s of this.open.values()) {
      if (s.productRef === productRef && now - s.last <= PLAY_GAP_MS) return s.kind;
    }
    return null;
  }

  stopAll(): void {
    const refs = [...new Set([...this.open.values()].map((s) => s.productRef))];
    this.open.clear();
    for (const productRef of refs) this.opts.onChanged(productRef);
  }
}

/**
 * 動いているプロセスの一覧を、一定の間隔で届ける。PowerShell を1つ起動しっぱなしにして、間隔ごとに一覧を1行で出させる
 * （毎回 PowerShell を起動し直さない）。アプリが終わったら PowerShell も自分で終わる。
 * Windows のフォルダの中の exe は出さない（ゲームではないので）。
 */
const WATCH_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$parent = [int]$env:SIMAERU_PARENT_PID
$interval = [int]$env:SIMAERU_INTERVAL_MS
$win = $env:windir
while ($true) {
  if (-not (Get-Process -Id $parent -ErrorAction SilentlyContinue)) { exit 0 }
  $list = @(Get-CimInstance Win32_Process -Property Name, ExecutablePath |
    Where-Object { -not $_.ExecutablePath -or -not $_.ExecutablePath.StartsWith($win, [StringComparison]::OrdinalIgnoreCase) } |
    ForEach-Object { @{ n = [string]$_.Name; p = [string]$_.ExecutablePath } })
  [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject $list))
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds $interval
}
`;

export class ProcessWatcher {
  private child: ChildProcess | null = null;
  private stopped = true;
  private restart: NodeJS.Timeout | null = null;

  constructor(private onList: (processes: RunningProcess[], now: number) => void, private intervalMs = PLAY_POLL_MS) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.spawn();
  }

  stop(): void {
    this.stopped = true;
    if (this.restart) clearTimeout(this.restart);
    this.restart = null;
    this.child?.kill();
    this.child = null;
  }

  private spawn(): void {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WATCH_SCRIPT], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, SIMAERU_PARENT_PID: String(process.pid), SIMAERU_INTERVAL_MS: String(this.intervalMs) }
    });
    this.child = child;
    child.stdout?.setEncoding('utf8');
    const lines = readline.createInterface({ input: child.stdout! });
    lines.on('line', (line) => {
      try {
        const raw = JSON.parse(line) as Array<{ n: string; p: string }>;
        this.onList(raw.map((r) => ({ name: r.n, path: r.p || null })), Date.now());
      } catch (err) {
        console.warn('[play] プロセスの一覧を読めませんでした:', err);
      }
    });
    const again = (): void => {
      if (this.child !== child) return;
      this.child = null;
      // 落ちたら少し置いて起動し直す（止めたときはそのまま）
      if (!this.stopped) {
        this.restart = setTimeout(() => this.spawn(), 30_000);
        this.restart.unref?.();
      }
    };
    child.on('exit', again);
    child.on('error', (err) => {
      console.warn('[play] プロセスの一覧を取れませんでした:', err);
      again();
    });
  }
}
