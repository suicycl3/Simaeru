import { spawn } from 'node:child_process';

/** PowerShell を走らせる。値は環境変数で渡す（引用符・日本語で崩れないように） */
export function powershell(script: string, env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env }
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c: string) => (stdout += c));
    child.stderr.on('data', (c: string) => (stderr += c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
}

/**
 * exe を起動して、終わるまで見張る（UAC が要るものも起動できるよう Start-Process で起動する）。
 * アンインストーラ・パッチャーは自分を一時フォルダに写して起動し直すもの（Inno Setup など）が多いので、
 * 起動したプロセスから生まれたプロセスも含めて、全部終わるまで待つ。
 * 見張るレジストリのキー（SIMAERU_WATCH_KEY）があれば、それが消えた時点で終わりにする。
 */
const RUN_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$key = if ($env:SIMAERU_WATCH_KEY) { 'Registry::' + $env:SIMAERU_WATCH_KEY } else { $null }
$a = @{ FilePath = $env:SIMAERU_RUN_FILE; PassThru = $true }
if ($env:SIMAERU_RUN_ARGS) { $a.ArgumentList = $env:SIMAERU_RUN_ARGS }
if ($env:SIMAERU_RUN_CWD) { $a.WorkingDirectory = $env:SIMAERU_RUN_CWD }
try { $p = Start-Process @a } catch {
  $e = $_.Exception
  while ($e) { if ($e.NativeErrorCode -eq 1223) { 'canceled'; exit 0 }; $e = $e.InnerException }
  [Console]::Error.WriteLine($_.Exception.Message); exit 2
}
$ids = New-Object 'System.Collections.Generic.HashSet[int]'
[void]$ids.Add($p.Id)
$until = (Get-Date).AddHours(6)
while ((Get-Date) -lt $until) {
  if ($key -and -not (Test-Path -LiteralPath $key)) { 'removed'; exit 0 }
  foreach ($c in Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId) {
    if ($ids.Contains([int]$c.ParentProcessId)) { [void]$ids.Add([int]$c.ProcessId) }
  }
  if (-not (Get-Process -Id @($ids) -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 500
}
if (-not $key) { 'exited' } elseif (Test-Path -LiteralPath $key) { 'kept' } else { 'removed' }
`;

export type WatchResult = 'exited' | 'removed' | 'kept' | 'canceled';

/**
 * @returns exited: 全部終わった（キーを見張らないとき） / removed: 見張るキーが消えた / kept: 終わってもキーが残っている /
 *   canceled: UAC で取りやめた
 */
export async function runAndWatch(command: { file: string; args: string; cwd?: string }, watchKey?: string): Promise<WatchResult> {
  const { code, stdout, stderr } = await powershell(RUN_SCRIPT, {
    SIMAERU_WATCH_KEY: watchKey ?? '',
    SIMAERU_RUN_FILE: command.file,
    SIMAERU_RUN_ARGS: command.args,
    SIMAERU_RUN_CWD: command.cwd ?? ''
  });
  const result = stdout.split(/\r?\n/).pop();
  const expected: WatchResult[] = watchKey ? ['removed', 'kept', 'canceled'] : ['exited', 'canceled'];
  // 文言は呼ぶ側で付ける（「アンインストーラを起動できませんでした: …」など）
  if (code !== 0 || !expected.includes(result as WatchResult)) throw new Error((stderr || stdout).slice(0, 200) || `exit ${code}`);
  return result as WatchResult;
}
