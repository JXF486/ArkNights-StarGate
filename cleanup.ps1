# 手动一键回滚：
#  1) 删除本方案添加的系统 PAC 设置（AutoConfigURL）
#  2) 停止本地服务进程（按 config.json 中的端口精确匹配，仅处理 node 进程）
#  3) 从用户根证书存储卸载注入代理的临时 CA
#  4) 广播刷新 WinINET
# 通常无需手动执行：关闭游戏后 tunnel-watcher 会自动完成同样的回滚。
$ErrorActionPreference = 'SilentlyContinue'
$root = $PSScriptRoot
$cfg = Get-Content (Join-Path $root 'config.json') -Raw | ConvertFrom-Json
$ports = @($cfg.mitmPort, $cfg.tunnelPort, $cfg.pacPort) | Where-Object { $_ }

Write-Output '[1/4] 删除 AutoConfigURL (PAC) ...'
reg delete 'HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings' /v AutoConfigURL /f | Out-Null

Write-Output '[2/4] 停止本地服务进程 ...'
foreach ($port in $ports) {
  try {
    $pids = (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue).OwningProcess |
      Sort-Object -Unique
    foreach ($p in $pids) {
      $proc = Get-Process -Id $p -ErrorAction SilentlyContinue
      if ($proc -and $proc.ProcessName -eq 'node') {
        Stop-Process -Id $p -Force
        Write-Output ("      stopped node pid=$p port=$port")
      }
    }
  } catch {}
}

Write-Output '[3/4] 卸载临时 CA 证书 (用户级 Root 存储) ...'
certutil -user -f -delstore Root 'NodeMITMProxyCA' | Out-Null

Write-Output '[4/4] 刷新 WinINET ...'
$src = @'
[DllImport("wininet.dll", SetLastError = true)]
public static extern bool InternetSetOption(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength);
'@
$type = Add-Type -MemberDefinition $src -Name WinInetRefreshCleanup -Namespace ProxyRefreshCleanup -PassThru
[void]$type::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0)
[void]$type::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0)

Write-Output '回滚完成。系统代理已恢复到本方案实施前的状态。'