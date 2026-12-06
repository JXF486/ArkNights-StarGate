# 在桌面创建两个快捷方式：
#   「云终末地-装填」 -> start.cmd       （想玩的时候双击一次）
#   「云终末地-还原」 -> cleanup.ps1     （手动兜底，一般不需要：关游戏会自动还原）
$ErrorActionPreference = 'SilentlyContinue'
$root = $PSScriptRoot
$desk = [Environment]::GetFolderPath('Desktop')
$ws = New-Object -ComObject WScript.Shell
$ico = 'C:\Windows\System32\shell32.dll,167'

$arm = $ws.CreateShortcut((Join-Path $desk '云终末地-装填.lnk'))
$arm.TargetPath = Join-Path $root 'start.cmd'
$arm.WorkingDirectory = $root
$arm.Description = '装填：启动本地服务并设置 PAC。然后打开明日方舟，点开罗德岛动态频道。'
$arm.IconLocation = $ico
$arm.Save()

$clean = $ws.CreateShortcut((Join-Path $desk '云终末地-还原.lnk'))
$clean.TargetPath = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
$clean.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $root 'cleanup.ps1') + '"'
$clean.WorkingDirectory = $root
$clean.Description = '手动回滚：删除 PAC、停止服务、卸载临时证书。（通常关闭游戏会自动完成）'
$clean.IconLocation = $ico
$clean.Save()

Write-Output 'Desktop shortcuts created: 云终末地-装填 / 云终末地-还原'