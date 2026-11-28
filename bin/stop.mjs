// 停止网关、宿主和 Electron 窗口。
import { spawnSync } from 'node:child_process';

const ps = `
$killed = 0
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'bin[\\\\/](start|host)\\.mjs' } | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  $killed++
}
Get-Process electron -ErrorAction SilentlyContinue | ForEach-Object {
  Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
  $killed++
}
Write-Output ("已停止 " + $killed + " 个进程")
`;

const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
process.stdout.write(r.stdout || '');
if (r.stderr) process.stderr.write(r.stderr);
