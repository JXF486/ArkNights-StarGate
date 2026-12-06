@echo off
rem ArkNights StarGate - one-shot arming.
rem Starts 3 local services (hidden), ensures the local CA is trusted, sets the
rem system PAC, and refreshes WinINET. Safe to re-run: duplicate node instances
rem exit on EADDRINUSE by themselves.
set ROOT=%~dp0

for /f %%p in ('powershell -NoProfile -Command "(Get-Content '%ROOT%config.json' -Raw | ConvertFrom-Json).pacPort"') do set PACPORT=%%p
if "%PACPORT%"=="" set PACPORT=8081

echo [1/4] starting local services (inject-proxy / pac-server / tunnel-watcher)...
powershell -NoProfile -Command "Start-Process node -ArgumentList 'inject-proxy.js' -WorkingDirectory '%ROOT%' -WindowStyle Hidden"
powershell -NoProfile -Command "Start-Process node -ArgumentList 'pac-server.js' -WorkingDirectory '%ROOT%' -WindowStyle Hidden"
powershell -NoProfile -Command "Start-Process node -ArgumentList 'tunnel-watcher.js' -WorkingDirectory '%ROOT%' -WindowStyle Hidden"

echo [2/4] waiting for the local CA and trusting it (user Root store)...
powershell -NoProfile -Command "for($i=0;$i -lt 40;$i++){ if(Test-Path '%ROOT%.http-mitm-proxy\certs\ca.pem'){break}; Start-Sleep -Milliseconds 250 }"
certutil -user -addstore Root "%ROOT%.http-mitm-proxy\certs\ca.pem" >nul 2>&1

echo [3/4] setting system PAC and refreshing WinINET...
del "%ROOT%injected.flag" >nul 2>&1
powershell -NoProfile -Command "New-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -Name 'AutoConfigURL' -Value 'http://127.0.0.1:%PACPORT%/proxy.pac' -PropertyType String -Force | Out-Null"
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%refresh-proxy.ps1" >nul 2>&1

echo [4/4] armed. Open Arknights, click the channel, wait for the switch.
echo Closing in 3s (services keep running in the background)...
powershell -NoProfile -Command "Start-Sleep -Seconds 3" >nul 2>&1